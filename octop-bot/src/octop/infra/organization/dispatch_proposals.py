"""Immutable private dispatch drafts. Consumption shares the personal action transaction."""

from __future__ import annotations

import asyncio
import json
import time
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from octop.infra.agents.bot_dispatch import ProposedQuestion
from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.thread_messages import ThreadMessageRepo
from octop.infra.errors import OctopError
from octop.infra.run_control import ControlError
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspaces.delegation import (
    WorkspaceBinding,
    WorkspaceGrant,
    WorkspaceMode,
    authorized_root,
    workspace_grant,
)

from .goals import Goal, IntakeTransaction, module_allowed
from .manual_dispatch import declines_dispatch, requests_reassignment
from .personal_actions import action_key, fingerprint, parent_material, reserve_proposal
from .personal_experts import (
    ExpertRef,
    chief_runner,
    personal_experts,
    private_task_thread,
    resolve_experts,
)
from .personal_materials import check_budget, check_material_scope, has_task_material, verify_source
from .personal_routing import MAX_PRIVATE_TEXT, TaskOptions
from .research_context import authorize_sources

if TYPE_CHECKING:
    from .message_links import LinkedTaskMessage, MessageLinks


class _ProposalRef(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    source_id: str = Field(min_length=1, max_length=256)
    proposal_id: str = Field(min_length=1, max_length=128)
    version: int = Field(gt=0)


class DispatchConfirmation(_ProposalRef):
    answers: dict[str, str] = Field(default_factory=dict, max_length=5)
    workspace_modes: dict[str, WorkspaceMode] = Field(default_factory=dict, max_length=8)
    task_workspace_ids: list[str] = Field(default_factory=list, max_length=8)


class DispatchReview(_ProposalRef):
    action: Literal["inspect", "revise", "stop"]
    instruction: str | None = Field(default=None, min_length=1, max_length=MAX_PRIVATE_TEXT)
    assistant: str = Field(default="", max_length=256)
    answers: dict[str, str] = Field(default_factory=dict, max_length=5)


class DispatchReviewResult(BaseModel):
    state: Literal["pending", "accepted", "stopped"]
    proposal_id: str
    version: int
    instruction: str
    experts: list[ExpertRef]
    questions: list[ProposedQuestion]


class _Draft(BaseModel):
    initial_id: str = ""
    initial_version: int = 0
    last_revision: str = ""
    revised_text: str = ""
    named_by_owner: str = ""
    owner: int
    chief: str
    thread: str
    message: str
    projected: bool
    options: TaskOptions
    grants: list[WorkspaceGrant]
    engine_digest: str
    card: dict[str, Any]

    @property
    def instruction(self) -> str:
        return self.revised_text or str(self.card["original_text"])


def _key(owner: int, proposal_id: str) -> str:
    return f"dispatch:proposal:{owner}:{proposal_id.partition('.')[0]}"


def _unpack(raw: str) -> _Draft:
    try:
        return _Draft.model_validate_json(raw.partition("\n")[2])
    except ValidationError as exc:
        raise ControlError("proposal_stale") from exc


def prior_acceptance(
    db: DatabasePool, goal: Goal, chief: str, tid: str, mid: str, memory: str, accepted: str
) -> bool:
    """Check an existing receipt, never accept a proposal after its click window."""
    owner, plan = goal.owner_id, goal.plan
    text = plan.original_text or plan.intent.goal
    if not plan.execution:
        return False
    repo = SettingsRepo(db)
    raw = repo.get(_key(owner, "prop_" + fingerprint(owner, chief, tid, mid)))
    if not raw:
        if plan.external_runners or plan.parent_task_id:
            return False
        proposal_id, materials, parent = "", memory, ""
    else:
        saved = _unpack(raw)
        card = saved.card
        if (
            (saved.owner, saved.chief, saved.thread, saved.message) != (owner, chief, tid, mid)
            or saved.grants
            or saved.options != plan.execution
            or saved.engine_digest != fingerprint(get_execution_engine(repo).to_dict())
            or card.get("action") != ("reopen" if plan.parent_task_id else "create")
            or card.get("parent_task_id") != plan.parent_task_id
            or saved.instruction != text
            or card.get("workspaces")
            or card.get("experts") != [ref.model_dump() for ref in plan.experts]
        ):
            return False
        proposal_id = card["proposal_id"]
        materials, parent = card["materials"], card["parent_result"]
        if not proposal_id or materials + parent != memory:
            return False
    digest = fingerprint("create", text, (text,), plan.execution.model_dump(), materials, parent)
    return accepted == "accepted:" + fingerprint(proposal_id, digest)


def _grants(db: DatabasePool, owner: int, card: dict[str, Any]) -> list[WorkspaceGrant]:
    try:
        grants = []
        for item in card["workspaces"]:
            task_only = item["status"] == "needs_grant" and item.get("task_access") is True
            if item["status"] != "authorized" and not task_only:
                continue
            grant = workspace_grant(db, owner, item["workspace_id"], task_only=task_only)
            if (
                grant.name != item["name"]
                or str(authorized_root(db, owner, grant)) != item["location"]
            ):
                raise ControlError("workspace_revoked")
            grants.append(grant)
        return grants
    except (OSError, OctopError) as exc:
        raise ControlError("workspace_revoked") from exc


def _experts(
    db: DatabasePool,
    owner: int,
    tid: str,
    options: TaskOptions,
    workspace: bool,
    *,
    allow_name: bool = False,
) -> list[dict[str, Any]]:
    targets = [options.assistant] if options.assistant else options.assistant_ids
    if not targets:
        raise ControlError("expert_unavailable")
    bound = options.mode == "auto" and not workspace
    roster = personal_experts(
        db,
        owner,
        bound=bound,
        default_runner=chief_runner(db) if bound else None,
        source_thread=tid,
    )
    refs = resolve_experts(options, roster)
    if not allow_name and [ref.agent_id for ref in refs] != targets:
        raise ControlError("expert_unavailable")
    return [ref.model_dump() for ref in refs]


def propose(
    db: DatabasePool,
    owner: int,
    tid: str,
    mid: str,
    text: str,
    materials: str,
    options: TaskOptions,
    card: dict[str, Any],
    *,
    action: str = "create",
    task_id: str = "",
    question_id: str = "",
) -> dict[str, Any]:
    """Reserve the turn and save its server-derived facts without changing permissions."""
    if card.get("type") != "dispatch_proposal":
        return card
    if not mid or not text.strip() or len(text) > MAX_PRIVATE_TEXT:
        raise ControlError("requires_private_text_turn")
    if action not in {"create", "append", "reply", "reopen"} or (
        bool(task_id) != (action != "create") or bool(question_id) != (action == "reply")
    ):
        raise ControlError("invalid")
    workspace = bool(card["workspaces"])
    if has_task_material(materials) and (
        workspace
        or not options.assistant
        or options.collaboration != "single"
        or options.public_sources
    ):
        raise ControlError("single_expert_required")
    if (
        options.external
        or (options.has_workspace and not workspace)
        or (workspace and action != "create")
    ):
        raise ControlError("invalid")
    parent = (
        parent_material(db, owner, tid, task_id, options.assistant) if action == "reopen" else ""
    )
    check_budget(text, materials, parent)
    chief = private_task_thread(db, owner, tid).agent_id
    verify_source(db, owner, tid, mid, text, materials, options.images, options.text_file)
    engine = get_execution_engine(SettingsRepo(db))
    experts = (
        _experts(db, owner, tid, options, workspace)
        if action in {"create", "reopen"} or options.assistant or options.assistant_ids
        else []
    )
    payload = {
        **card,
        "source_message_id": mid,
        "original_text": text,
        **({"text_filename": options.text_file.filename} if options.text_file else {}),
        **({"image_count": len(options.images)} if options.images else {}),
        **({"public_sources": options.public_sources} if options.public_sources else {}),
        "materials": materials,
        "parent_result": parent,
        "experts": experts,
        "action": action,
        "accepted": False,
        "creates_new_task": action in {"create", "reopen"},
        "updates_original": action in {"append", "reply"},
        "parent_task_id": task_id if action == "reopen" else "",
        "task_id": task_id,
        "question_id": question_id,
        "runner": engine.runner or engine.model if workspace else chief_runner(db) or "",
    }
    draft = _Draft(
        owner=owner,
        chief=chief,
        thread=tid,
        message=mid,
        options=options,
        projected=ThreadMessageRepo(db).anchored_message(tid, None, mid) is not None,
        grants=_grants(db, owner, payload),
        engine_digest=fingerprint(engine.to_dict()),
        card=payload,
    )
    # One slot per turn. The random suffix prevents a stale card from confirming a
    # replacement after expiry. A concurrent retry sees the first, immutable card.
    digest = fingerprint(owner, chief, tid, mid)
    proposal_id = f"prop_{digest}.{new_ulid()}"
    now = int(time.time())
    expires = now + 1800
    draft.card.update(proposal_id=proposal_id, version=now, expires_at=expires)
    with db.transaction() as conn:
        tx = IntakeTransaction(db.dialect, conn)
        # A fixed-width expiry prefix keeps cleanup portable on SQLite and PostgreSQL.
        conn.execute(
            "DELETE FROM settings WHERE key LIKE ? AND value < ?",
            ("dispatch:proposal:%", f"{now + 1:012d}"),
        )
        raw = SettingsRepo(tx).get_or_insert(
            _key(owner, proposal_id), f"{expires:012d}\n{draft.model_dump_json()}"
        )
        frozen = _unpack(raw)
        if frozen.card["proposal_id"] != proposal_id:
            ignore: dict[str, Any] = {
                "card": {"proposal_id", "version", "expires_at"},
                "projected": True,
            }
            if frozen.model_dump(exclude=ignore) != draft.model_dump(exclude=ignore):
                raise ControlError("proposal_conflict")
        reserve_proposal(tx, owner, tid, mid, frozen.card["proposal_id"])
    return frozen.card


def _read_slot(db: DatabasePool, owner: int, tid: str, proposal_id: str) -> _Draft:
    raw = SettingsRepo(db).get(_key(owner, proposal_id))
    if not raw:
        raise ControlError("proposal_stale")
    draft = _unpack(raw)
    if (
        draft.owner != owner
        or draft.thread != tid
        or not module_allowed(db, owner)
        or draft.chief != private_task_thread(db, owner, tid).agent_id
        or draft.card["expires_at"] <= time.time()
    ):
        raise ControlError("proposal_stale")
    return draft


def _load(db: DatabasePool, owner: int, tid: str, proposal_id: str) -> _Draft:
    draft = _read_slot(db, owner, tid, proposal_id)
    if (
        draft.card["proposal_id"] != proposal_id
        or SettingsRepo(db).get(action_key(owner, tid, draft.message)) == "stopped:" + proposal_id
    ):
        raise ControlError("proposal_stale")
    return draft


def reviewed_recipient(
    db: DatabasePool, owner: int, tid: str, mid: str, proposal_id: str
) -> tuple[str, str]:
    """Preserve the user's words and an explicit picker change, never a model's nomination."""
    draft = _load(db, owner, tid, proposal_id)
    if draft.message != mid or draft.card["action"] != "create":
        raise ControlError("proposal_stale")
    return draft.named_by_owner, draft.card["original_text"] if draft.revised_text else ""


def check_proposal(db: DatabasePool, owner: int, tid: str, mid: str, proposal_id: str) -> None:
    """Recheck mutable bindings in the accepting transaction, after any external probe."""
    draft = _load(db, owner, tid, proposal_id)
    card = draft.card
    if draft.message != mid or (
        draft.projected and ThreadMessageRepo(db).anchored_message(tid, None, mid) is None
    ):
        raise ControlError("proposal_stale")
    verify_source(
        db,
        owner,
        tid,
        mid,
        card["original_text"],
        card["materials"],
        draft.options.images,
        draft.options.text_file,
    )
    if card["action"] == "reopen" and card["parent_result"] != parent_material(
        db, owner, tid, card["task_id"], draft.options.assistant
    ):
        raise ControlError("proposal_stale")
    if len(draft.grants) != len(card["workspaces"]) or draft.grants != _grants(db, owner, card):
        raise ControlError("workspace_revoked")
    if fingerprint(get_execution_engine(SettingsRepo(db)).to_dict()) != draft.engine_digest:
        raise ControlError("workspace_engine_changed")
    if (
        card["experts"]
        and _experts(db, owner, tid, draft.options, bool(draft.grants)) != card["experts"]
    ):
        raise ControlError("expert_unavailable")


def _selection(draft: _Draft, body: DispatchConfirmation) -> tuple[TaskOptions, str]:
    card = draft.card
    if body.version != card["version"]:
        raise ControlError("proposal_stale")
    if set(body.answers) != {q["id"] for q in card["questions"]} or set(body.workspace_modes) != {
        ws["workspace_id"] for ws in card["workspaces"]
    }:
        raise ControlError("invalid")
    # Only an explicit human confirmation of the server-frozen folders can
    # authorize task copies. Old clients and old drafts fail closed.
    task_ids = [g.workspace_id for g in draft.grants if g.task_only]
    if sorted(task_ids) != sorted(body.task_workspace_ids):
        raise ControlError("workspace_forbidden")
    choices = []
    for q in card["questions"]:
        answer = body.answers[q["id"]]
        if answer not in q["options"]:
            raise ControlError("invalid")
        if declines_dispatch(answer, creating=card["creates_new_task"]):
            raise ControlError("dispatch_declined")
        if requests_reassignment(answer):
            raise ControlError("assistant_required")
        choices.append({"question": q["label"], "answer": answer})
    materials = str(card["materials"])
    if choices:
        materials += "\n" + json.dumps({"confirmed_choices": choices}, ensure_ascii=False)
        check_budget(draft.instruction, materials)
    bindings = []
    try:
        for ws in card["workspaces"]:
            wid = ws["workspace_id"]
            mode = body.workspace_modes[wid]
            if (ws["status"] != "authorized" and wid not in task_ids) or (
                mode == "write" and ws["mode"] != mode
            ):
                raise ControlError("workspace_forbidden")
            bindings.append(WorkspaceBinding(workspace_id=wid, alias=ws["alias"], mode=mode))
        options = TaskOptions.model_validate(
            {**draft.options.model_dump(), "workspace_id": "", "workspace_bindings": bindings}
        )
    except ValueError as exc:
        raise ControlError("invalid") from exc
    return options, materials


async def confirm(links: MessageLinks, owner: int, body: DispatchConfirmation) -> LinkedTaskMessage:
    draft = await asyncio.to_thread(_load, links.db, owner, body.source_id, body.proposal_id)
    options, materials = _selection(draft, body)
    if declines_dispatch(draft.instruction, creating=draft.card["creates_new_task"]):
        raise ControlError("dispatch_declined")
    card = draft.card
    if options.has_workspace:
        # Do not probe an external engine for a stale or re-authorized directory.
        await asyncio.to_thread(
            check_proposal, links.db, owner, draft.thread, draft.message, body.proposal_id
        )
    if card["action"] in {"append", "reply"}:
        return await links.guide_turn(
            owner,
            draft.thread,
            draft.instruction,
            draft.message,
            task_id=card["task_id"],
            question_id=card["question_id"],
            expected=card.get("expected"),
            interrupt=card.get("interrupt", False),
            materials=materials,
            proposal_id=body.proposal_id,
        )
    return await links.coordinate(
        owner,
        draft.thread,
        draft.instruction,
        body.proposal_id,
        options,
        require_experts=True,
        source_message_id=draft.message,
        materials=materials,
        proposal_id=body.proposal_id,
        parent_task_id=card["task_id"],
        task_workspace_ids=frozenset(g.workspace_id for g in draft.grants if g.task_only),
    )


def _revise(db: DatabasePool, draft: _Draft, body: DispatchReview) -> None:
    """Issue a distinct immutable draft. Keep source, expiry and all permission caps."""
    card = draft.card
    if body.instruction is not None:
        if has_task_material(card["materials"]):
            check_material_scope(
                body.instruction, list(json.loads(card["materials"].partition("\n")[0]))
            )
        authorize_sources(draft.options.public_sources, body.instruction, card["materials"])
        check_budget(body.instruction, card["materials"], card["parent_result"])
        draft.revised_text = body.instruction
    if body.assistant:
        if card["action"] != "create":
            raise ControlError("invalid")
        options = TaskOptions.model_validate(
            {
                **draft.options.model_dump(),
                "assistant": body.assistant.strip(),
                "assistant_ids": [],
                "collaboration": "single",
            }
        )
        experts = _experts(
            db, draft.owner, draft.thread, options, bool(card["workspaces"]), allow_name=True
        )
        draft.options = options.model_copy(update={"assistant": experts[0]["agent_id"]})
        draft.named_by_owner = draft.options.assistant
        card.update(experts=experts, collaboration="single")
    questions = {q["id"]: q for q in card["questions"]}
    for key, value in body.answers.items():
        answer = value.strip()
        q = questions[key]
        q["default"] = answer
        if answer not in q["options"]:
            q["options"] = [answer, *q["options"][:5]]
    if not draft.initial_id:
        draft.initial_id, draft.initial_version = body.proposal_id, body.version
    draft.last_revision = fingerprint(body.model_dump())
    card["proposal_id"] = body.proposal_id.partition(".")[0] + "." + new_ulid()
    card["version"] += 1


def _withdrawal(card: dict[str, Any], body: DispatchReview) -> bool:
    if body.action != "revise":
        if body.instruction is not None or body.assistant or body.answers:
            raise ControlError("invalid")
        return body.action == "stop"
    if (
        not (body.instruction is not None or body.assistant or body.answers)
        or (body.instruction is not None and not body.instruction.strip())
        or (body.assistant and not body.assistant.strip())
        or not body.answers.keys() <= {q["id"] for q in card["questions"]}
        or any(not value.strip() or len(value) > 200 for value in body.answers.values())
    ):
        raise ControlError("invalid")
    if any(
        declines_dispatch(value, creating=card["creates_new_task"])
        for value in (body.instruction or "", *body.answers.values())
    ):
        return True
    if (not body.assistant and requests_reassignment(body.instruction or "")) or any(
        requests_reassignment(value) for value in body.answers.values()
    ):
        raise ControlError("assistant_required")
    return False


def review(db: DatabasePool, owner: int, body: DispatchReview) -> DispatchReviewResult:
    """Edit or withdraw the pending turn, never accept work on this endpoint."""
    tid = body.source_id
    with db.transaction() as conn:
        tx = IntakeTransaction(db.dialect, conn)
        repo = SettingsRepo(tx)
        draft = _read_slot(tx, owner, tid, body.proposal_id)
        card = draft.card
        current = (card["proposal_id"], card["version"])
        requested = (body.proposal_id, body.version)
        # History retains the first card. It can recover the latest revision for
        # display, but only the exact current pair can authorize a new mutation.
        replay = body.action == "revise" and draft.last_revision == fingerprint(body.model_dump())
        original = requested == (draft.initial_id, draft.initial_version)
        if requested != current and not (replay or (original and body.action == "inspect")):
            raise ControlError("proposal_stale")
        key = action_key(owner, tid, draft.message)
        pending = "proposed:" + current[0]
        stopped = "stopped:" + current[0]
        receipt = repo.get(key)
        cancel = _withdrawal(card, body)
        if receipt == stopped and (cancel or body.action == "inspect"):
            state: Literal["pending", "accepted", "stopped"] = "stopped"
        elif receipt and receipt.startswith("accepted:") and body.action == "inspect":
            state = "accepted"
        elif receipt != pending:
            raise ControlError("proposal_stale")
        elif cancel:
            if not repo.replace_if_current(key, pending, stopped):
                raise ControlError("proposal_stale")
            state = "stopped"
        else:
            state = "pending"
            if body.action == "revise" and not replay:
                _revise(tx, draft, body)
                if not repo.replace_if_current(key, pending, "proposed:" + card["proposal_id"]):
                    raise ControlError("proposal_stale")
                repo.set(
                    _key(owner, card["proposal_id"]),
                    f"{card['expires_at']:012d}\n{draft.model_dump_json()}",
                )
                check_proposal(tx, owner, tid, draft.message, card["proposal_id"])
        return DispatchReviewResult(
            state=state,
            proposal_id=card["proposal_id"],
            version=card["version"],
            instruction=draft.instruction,
            experts=card["experts"],
            questions=card["questions"],
        )
