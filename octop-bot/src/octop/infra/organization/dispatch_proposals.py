"""Immutable private dispatch drafts. Consumption shares the personal action transaction."""

from __future__ import annotations

import asyncio
import json
import time
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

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

from .goals import Goal, IntakeTransaction
from .personal_actions import fingerprint, parent_material, reserve_proposal
from .personal_experts import chief_runner, personal_experts, private_chief_thread, resolve_experts
from .personal_materials import check_budget, verify_source
from .personal_routing import TaskOptions

if TYPE_CHECKING:
    from .message_links import LinkedTaskMessage, MessageLinks


class DispatchConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    source_id: str = Field(min_length=1, max_length=256)
    proposal_id: str = Field(min_length=1, max_length=128)
    version: int = Field(gt=0)
    answers: dict[str, str] = Field(default_factory=dict, max_length=5)
    workspace_modes: dict[str, WorkspaceMode] = Field(default_factory=dict, max_length=8)


class _Draft(BaseModel):
    owner: int
    chief: str
    thread: str
    message: str
    projected: bool
    options: TaskOptions
    grants: list[WorkspaceGrant]
    engine_digest: str
    card: dict[str, Any]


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
            or card.get("original_text") != text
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
            if item["status"] != "authorized":
                continue
            grant = workspace_grant(db, owner, item["workspace_id"])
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
    db: DatabasePool, owner: int, options: TaskOptions, workspace: bool
) -> list[dict[str, Any]]:
    targets = [options.assistant] if options.assistant else options.assistant_ids
    if not targets:
        raise ControlError("expert_unavailable")
    bound = options.mode == "auto" and not workspace
    roster = personal_experts(
        db, owner, bound=bound, default_runner=chief_runner(db) if bound else None
    )
    refs = resolve_experts(options, roster)
    if [ref.agent_id for ref in refs] != targets:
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
    if not mid or not text.strip() or len(text) > 4000:
        raise ControlError("requires_private_text_turn")
    if action not in {"create", "append", "reply", "reopen"} or (
        bool(task_id) != (action != "create") or bool(question_id) != (action == "reply")
    ):
        raise ControlError("invalid")
    workspace = bool(card["workspaces"])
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
    chief = private_chief_thread(db, owner, tid).agent_id
    verify_source(db, owner, tid, mid, text, materials, options.images, options.text_file)
    engine = get_execution_engine(SettingsRepo(db))
    experts = (
        _experts(db, owner, options, workspace)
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
            "DELETE FROM settings WHERE key LIKE 'dispatch:proposal:%' AND value < ?",
            (f"{now + 1:012d}",),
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


def _load(db: DatabasePool, owner: int, tid: str, proposal_id: str) -> _Draft:
    raw = SettingsRepo(db).get(_key(owner, proposal_id))
    if not raw:
        raise ControlError("proposal_stale")
    draft = _unpack(raw)
    if (
        draft.owner != owner
        or draft.thread != tid
        or draft.card["proposal_id"] != proposal_id
        or draft.chief != private_chief_thread(db, owner, tid).agent_id
        or draft.card["expires_at"] <= time.time()
    ):
        raise ControlError("proposal_stale")
    return draft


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
        and _experts(db, owner, draft.options, bool(draft.grants)) != card["experts"]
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
    choices = []
    for q in card["questions"]:
        answer = body.answers[q["id"]]
        if answer not in q["options"]:
            raise ControlError("invalid")
        choices.append({"question": q["label"], "answer": answer})
    materials = str(card["materials"])
    if choices:
        materials += "\n" + json.dumps({"confirmed_choices": choices}, ensure_ascii=False)
        check_budget(card["original_text"], materials)
    bindings = []
    try:
        for ws in card["workspaces"]:
            wid = ws["workspace_id"]
            mode = body.workspace_modes[wid]
            if ws["status"] != "authorized" or (mode == "write" and ws["mode"] != mode):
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
            card["original_text"],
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
        card["original_text"],
        body.proposal_id,
        options,
        require_experts=True,
        source_message_id=draft.message,
        materials=materials,
        proposal_id=body.proposal_id,
        parent_task_id=card["task_id"],
    )
