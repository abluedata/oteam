"""One accepted action per private turn, shared by tools, confirmations and recovery."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.thread_messages import ThreadMessageRepo
from octop.infra.gateway.media.private_text import TextUpload
from octop.infra.run_control import Command, ControlError, Snapshot

from .goals import Goal, Goals
from .personal_addressees import check_recipients
from .personal_experts import assigned_expert, private_task_thread
from .personal_images import PersonalImage, matches_upload_turn
from .personal_materials import check_budget, has_task_material, verify_source

if TYPE_CHECKING:
    from .personal_continuation import Continuation
    from .personal_routing import TaskOptions


def fingerprint(*parts: Any) -> str:
    return hashlib.sha256(
        json.dumps(parts, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def action_key(owner: int, tid: str, mid: str) -> str:
    return f"private-action:{owner}:{fingerprint(tid, mid)}"


def reserve_proposal(db: DatabasePool, owner: int, tid: str, mid: str, proposal_id: str) -> None:
    value = "proposed:" + proposal_id
    if SettingsRepo(db).get_or_insert(action_key(owner, tid, mid), value) != value:
        raise ControlError("conflict")


def reject_target(db: DatabasePool, owner: int, tid: str, mid: str) -> None:
    SettingsRepo(db).get_or_insert(action_key(owner, tid, mid), "expert_unavailable")


def unstarted_reference(
    db: DatabasePool, owner: int, tid: str, mid: str, materials: str, *, claim: bool = False
) -> str:
    """Bind one unstarted batch to its correcting turn when its first job is accepted."""
    header, _, payload = materials.partition("\n")
    try:
        refs = json.loads(header)
    except ValueError as exc:
        raise ControlError("clarify_missing_material") from exc
    if not isinstance(refs, dict) or len(refs) != 1:
        raise ControlError("clarify_missing_material")
    ref = next(iter(refs))
    repo = SettingsRepo(db)
    key = action_key(owner, tid, ref)
    value = "corrected:" + fingerprint(tid, mid)
    if claim:
        # Share the receipt transaction. Retries of this turn can still resume
        # remaining jobs, but a second correction must not start them again.
        current = repo.get_or_insert(key, value)
        if current == "expert_unavailable":
            repo.replace_if_current(key, current, value)
            current = repo.get(key) or ""
        if current != value:
            raise ControlError("conflict")
    elif repo.get(key) not in (None, "expert_unavailable", value):
        raise ControlError("conflict")
    return payload.partition("\n")[2]


@dataclass(frozen=True)
class AssignmentBatch:
    """Each receipt covers the ordered batch. Each worker sees only its own slice."""

    requests: tuple[str, ...] = ()
    recipients: tuple[str, ...] = ()
    excerpts: tuple[str, ...] = ()

    def digest(self, original: str) -> str:
        if self.excerpts:
            return fingerprint(original, self.requests, self.recipients, self.excerpts)
        if self.recipients:
            return fingerprint(original, self.requests, self.recipients)
        return fingerprint(original, self.requests) if len(self.requests) > 1 else ""

    def memory(self, instruction: str, materials: str, parent: str) -> str:
        if not self.excerpts:
            return materials + parent
        if (
            parent
            or not materials
            or not self.recipients
            or len(self.excerpts) != len(self.requests)
            or self.requests.count(instruction) != 1
        ):
            raise ControlError("invalid")
        return self.excerpts[self.requests.index(instruction)]


@dataclass(frozen=True)
class PersonalAction:
    owner: int
    tid: str
    mid: str
    text: str
    materials: str = ""
    proposal_id: str = ""
    expected: dict[str, Any] | None = None
    interrupt: bool = False
    require_confirmation: Callable[[DatabasePool], bool] | None = None
    check_expert_runtime: Callable[[str], None] | None = None
    continuation: Continuation | None = None

    def accept(
        self,
        db: DatabasePool,
        digest: str,
        *,
        creating: bool = False,
        images: list[PersonalImage] | None = None,
        text_file: TextUpload | None = None,
    ) -> bool:
        """Called within the same transaction as the new goal or control receipt."""
        private_task_thread(db, self.owner, self.tid)
        repo = SettingsRepo(db)
        key = action_key(self.owner, self.tid, self.mid)
        pending = "proposed:" + self.proposal_id if self.proposal_id else "direct"
        value = "accepted:" + fingerprint(self.proposal_id, digest)
        current = repo.get_or_insert(key, pending)
        # A new job in a split request must recheck its sources and permissions,
        # even though an earlier member of the batch already reserved the turn.
        if current == value and not creating:
            return False
        if current not in (pending, value):
            raise ControlError(
                "expert_unavailable" if current == "expert_unavailable" else "conflict"
            )
        if self.proposal_id:
            from .dispatch_proposals import check_proposal

            check_proposal(db, self.owner, self.tid, self.mid, self.proposal_id)
        else:
            if has_task_material(self.materials) or (
                self.require_confirmation and self.require_confirmation(db)
            ):
                raise ControlError("confirmation_required")
            verify_source(
                db, self.owner, self.tid, self.mid, self.text, self.materials, images, text_file
            )
        if current == value:
            return False
        if not repo.replace_if_current(key, pending, value) and repo.get(key) != value:
            raise ControlError("conflict")
        return True

    def bind_creation(
        self,
        db: DatabasePool,
        goal: Goal,
        execution: TaskOptions,
        batch: AssignmentBatch,
        instruction: str,
        parent: str,
    ) -> None:
        from .personal_continuation import remember_scope

        ids = [execution.assistant] if execution.assistant else execution.assistant_ids
        if not ids or [ref.agent_id for ref in goal.plan.experts] != ids:
            raise ControlError("expert_unavailable")
        if parent_id := goal.plan.parent_task_id:
            check_latest(db, self.owner, self.tid, parent_id, goal.group_id)
            if parent != parent_material(db, self.owner, self.tid, parent_id, execution.assistant):
                raise ControlError("stale")
        else:
            words = instruction if batch.requests and not batch.excerpts else self.text
            named = original_request = ""
            if self.proposal_id:
                from .dispatch_proposals import reviewed_recipient

                named, original_request = reviewed_recipient(
                    db, self.owner, self.tid, self.mid, self.proposal_id
                )
            check_recipients(
                db,
                self.owner,
                self.tid,
                ((words, target) for target in ids),
                named_by_owner=named,
                original_request=original_request,
            )
        if self.continuation:
            if batch.requests or self.text != instruction:
                raise ControlError("invalid")
            self.continuation.check(db, self, child=goal)
        binding = execution.model_dump()
        if batch.recipients:
            if (
                len(batch.recipients) != len(batch.requests)
                or batch.requests.count(instruction) != 1
                or batch.recipients[batch.requests.index(instruction)] != execution.assistant
                or execution.collaboration != "single"
            ):
                raise ControlError("assignment_target_mismatch")
            binding["assistant"] = batch.recipients
        if batch.excerpts:
            # Recheck the entire source under the same transaction as the receipt.
            # The current message is the only turn allowed to authorize new work.
            unstarted_reference(db, self.owner, self.tid, self.mid, self.materials, claim=True)
            binding["excerpts"] = batch.excerpts
        self.accept(
            db,
            fingerprint(
                "create",
                self.text,
                batch.requests or (instruction,),
                binding,
                self.materials,
                parent,
            ),
            creating=True,
            images=execution.images,
            text_file=execution.text_file,
        )
        remember_scope(db, goal, self, batch.memory(instruction, self.materials, parent))

    def validate_change(self, db: DatabasePool, snap: Snapshot, cmd: Command) -> None:
        chief = private_task_thread(db, self.owner, self.tid)
        goal = Goals(db).read(self.owner, cmd.target_id)
        with db.connect() as conn:
            link = conn.execute(
                """SELECT source_kind,source_id,agent_id,created_by FROM organization_message_links
                   WHERE group_id=? ORDER BY id LIMIT 1""",
                (cmd.target_id,),
            ).fetchone()
        if (
            not link
            or link["source_kind"] != "chat_thread"
            or link["source_id"] != self.tid
            or link["agent_id"] != chief.agent_id
            or link["created_by"] != self.owner
            or not goal.plan.personal_chat
            or goal.revoked
            or goal.owner_id != self.owner
            or goal.plan.active_workspace_grants
        ):
            raise ControlError("forbidden")
        if not self.accept(
            db,
            fingerprint(
                cmd.target_id, cmd.run_id, cmd.text, cmd.question_id, self.interrupt, self.materials
            ),
        ):
            return
        if self.continuation:
            self.continuation.check(db, self, snap=snap)
        elif not self.proposal_id and goal.plan.external_runners:
            raise ControlError("confirmation_required")
        if snap.status in {"completed", "failed"}:
            raise ControlError("task_" + snap.status)
        if self.expected and (
            self.expected["run_id"] != snap.run_id
            or self.expected["generation"] != snap.generation
            or self.expected["requirements_version"] != snap.requirements_version
        ):
            raise ControlError("stale")
        if cmd.question_id:
            if not snap.question or snap.status != "waiting" or snap.question.id != cmd.question_id:
                raise ControlError("stale")
        elif snap.status not in {"accepted", "running"} or snap.pending or snap.question:
            raise ControlError("blocked")
        for ref in goal.plan.experts:
            assigned_expert(db, self.owner, ref)
            if self.check_expert_runtime:
                self.check_expert_runtime(ref.agent_id)
        with db.connect() as conn:
            memory = conn.execute(
                "SELECT memory FROM bot_groups WHERE group_id=?", (goal.group_id,)
            ).fetchone()
        check_budget(
            goal.plan.intent.goal,
            memory["memory"],
            *(a.text + a.materials + a.question for a in snap.appends),
            cmd.text,
            self.materials,
        )


@dataclass(frozen=True)
class _CompletedRound:
    version: dict[str, Any]
    source_message_id: str
    text_file: TextUpload | None
    parent_id: str
    memory: str
    header: str
    request: str
    updates: str
    result: str


def _completed_round(
    db: DatabasePool, owner: int, tid: str, chief_id: str, gid: str, assistant: str
) -> _CompletedRound:
    from octop.infra.db.repos.run_control import ControlRepo
    from octop.infra.run_control.journal import State

    from .execution import draft

    goal = Goals(db).read(owner, gid)
    with db.connect() as conn:
        row = conn.execute(
            """SELECT l.source_id, l.agent_id, l.created_by, l.source_kind, l.source_message_id, g.memory
               FROM organization_message_links l JOIN bot_groups g ON g.group_id=l.group_id
               WHERE l.group_id=? ORDER BY l.id LIMIT 1""",
            (gid,),
        ).fetchone()
        if (
            not row
            or row["source_kind"] != "chat_thread"
            or row["source_id"] != tid
            or row["agent_id"] != chief_id
            or row["created_by"] != owner
            or goal.revoked
            or goal.owner_id != owner
            or not goal.plan.personal_chat
            or goal.plan.strategy != "single"
            or goal.plan.active_workspace_grants
            or [ref.agent_id for ref in goal.plan.experts] != [assistant]
        ):
            raise ControlError("forbidden")
        assigned_expert(db, owner, goal.plan.experts[0])
        repo = ControlRepo(conn, db.dialect)
        raw = repo.current("local", "team_task", gid)
        if not raw:
            raise ControlError("stale")
        snap = State.model_validate_json(raw).output(repo)
        if (snap.target_type, snap.target_id) != ("team_task", gid):
            raise ControlError("stale")
        result = draft(snap)
        if snap.status != "completed" or not result:
            raise ControlError("blocked")
        updates = []
        for change in snap.appends:
            if change.question:
                updates.append(f"[role=assistant kind=question]\n{change.question}\n")
            updates.append(f"[role=user version={change.requirements_version}]\n{change.text}\n")
            if change.materials:
                updates.append(f"[references]\n{change.materials}\n")
        return _CompletedRound(
            version={
                "run_id": snap.run_id,
                "generation": snap.generation,
                "requirements_version": snap.requirements_version,
            },
            source_message_id=row["source_message_id"] or "",
            text_file=goal.plan.execution.text_file if goal.plan.execution else None,
            parent_id=goal.plan.parent_task_id,
            memory=row["memory"],
            header=f"\n[parent_task_id={gid} run={snap.run_id} version={snap.requirements_version}]\n",
            request=goal.plan.original_text or goal.plan.intent.goal,
            updates="".join(updates),
            result=result,
        )


def check_latest(
    db: DatabasePool, owner: int, source_id: str, task_id: str, child: str = ""
) -> None:
    # The original run stays completed even after a continuation. Reject two
    # clients replying to that same old result, including after a chief turn.
    parent = (
        "o.plan_json::jsonb ->> 'parent_task_id'"
        if db.dialect == "postgresql"
        else "json_extract(o.plan_json, '$.parent_task_id')"
    )
    with db.connect() as conn:
        prior = conn.execute(
            f"""SELECT 1 FROM organization_message_links l
                JOIN organization_goals o ON o.group_id=l.group_id
                WHERE l.source_kind='chat_thread' AND l.source_id=? AND o.owner_id=?
                AND o.group_id<>? AND {parent}=? LIMIT 1""",
            (source_id, owner, child, task_id),
        ).fetchone()
    if prior:
        raise ControlError("stale")


def task_material(
    db: DatabasePool, owner: int, tid: str, ref: str, expected: dict[str, Any] | None
) -> tuple[str, str]:
    """Read only one reviewed artifact. Never export prior prompts, memory or workspace paths."""
    from .personal_continuation import single_text_task

    kind, _, gid = ref.partition(":")
    chief = private_task_thread(db, owner, tid)
    goal = Goals(db).read(owner, gid)
    if kind not in ("result", "file") or not single_text_task(goal):
        raise ControlError("clarify_missing_material")
    check_latest(db, owner, tid, gid)
    item = _completed_round(db, owner, tid, chief.agent_id, gid, goal.plan.experts[0].agent_id)
    if expected is not None and item.version != expected:
        raise ControlError("stale")
    body = item.result
    if kind == "file":
        upload = item.text_file
        if not upload or upload.message_id != item.source_message_id:
            raise ControlError("clarify_missing_material")
        row = ThreadMessageRepo(db).anchored_message(tid, None, upload.message_id)
        if not row or not matches_upload_turn(row, owner, item.request, [upload.model_dump()]):
            raise ControlError("clarify_missing_material")
        # matches_upload_turn checked the canonical TXT envelope and original SHA-256.
        content = json.loads(row.message_json)["data"]["content"]
        raw = json.loads(content[len(item.request) + 2 :])["txt_material"]
        body = upload.filename + "\n" + raw
    return body, fingerprint(ref, item.version, body)


def parent_material(db: DatabasePool, owner: int, tid: str, gid: str, assistant: str) -> str:
    """Revalidate the lineage and carry each confirmed turn exactly once, oldest first."""
    chief = private_task_thread(db, owner, tid)
    rounds = []
    seen = set()
    while gid:
        if gid in seen:
            raise ControlError("stale")
        seen.add(gid)
        turn = _completed_round(db, owner, tid, chief.agent_id, gid, assistant)
        rounds.append(turn)
        gid = turn.parent_id

    history = legacy = ""
    for turn in reversed(rounds):
        # coordinate() stores this turn's references followed by the frozen parent.
        # Older rounds carried only its result. Match exact suffixes, never parse
        # user text as a conversation or repeat the full history on each round.
        refs = turn.memory
        if history:
            if refs.endswith(history):
                refs = refs.removesuffix(history)
            elif refs.endswith(legacy):
                refs = refs.removesuffix(legacy)
            else:
                raise ControlError("stale")
        history += turn.header + f"[role=user version=1]\n{turn.request}\n"
        if refs:
            history += f"[references]\n{refs}\n"
        history += turn.updates + "[role=assistant kind=result]\n" + turn.result
        check_budget(history)
        legacy = turn.header + turn.result
    return history
