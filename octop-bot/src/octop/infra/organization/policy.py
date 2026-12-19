"""Membership limits visibility. Resource access additionally needs an unbroken grant chain."""

from __future__ import annotations

import hashlib
import time
from collections import defaultdict
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict

from octop.infra.run_control import ControlError, Snapshot

if TYPE_CHECKING:
    from .goals import Goal


class Authorization(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    actions: frozenset[str]
    resources: frozenset[str]
    expires_at: int | None = None
    revoked: bool = False


def repo_authorization(source_id: str, allowed_action: str, revoked: bool) -> Authorization:
    return Authorization(
        resources=frozenset({source_id}),
        actions=frozenset({"read", "write"} if allowed_action == "write" else {"read"}),
        revoked=revoked,
    )


def can_act(action: str, resource: str, chain: Sequence[Authorization], now: int) -> bool:
    return bool(chain) and all(
        not grant.revoked
        and (grant.expires_at is None or grant.expires_at > now)
        and action in grant.actions
        and resource in grant.resources
        for grant in chain
    )


def visible(
    scope: str, *, owner: bool, participant: bool, member: bool, same_workspace: bool
) -> bool:
    if not member:
        return False
    if scope == "organization":
        return True
    if not same_workspace:
        return False
    if scope == "workspace":
        return True
    if scope == "task":
        return owner or participant
    return scope == "private" and owner


def resource_refs(c: Any, goal: Goal) -> list[dict[str, Any]]:
    """Revalidate the complete source chain before dispatch, confirmation or publication."""
    if goal.revoked:
        raise ControlError("forbidden")
    sources = c.execute(
        """SELECT b.source_id,b.revoked_at,b.allowed_action,s.user_group_id,s.name,
                        s.created_by,s.updated_at FROM organization_resources b
                        LEFT JOIN ai_team_code_sources s ON s.source_id=b.source_id
                        WHERE b.group_id=? ORDER BY b.source_id""",
        (goal.group_id,),
    ).fetchall()
    if {s["source_id"] for s in sources} != set(goal.plan.intent.source_ids):
        raise ControlError("forbidden")
    refs = []
    chain = Authorization(
        resources=frozenset(goal.plan.intent.source_ids), actions=frozenset({"read"})
    )
    for source in sources:
        key = source["source_id"]
        resource = repo_authorization(
            key, source["allowed_action"], source["revoked_at"] is not None
        )
        if (
            not source["name"]
            or source["user_group_id"] != goal.team_id
            or (not goal.team_id and source["created_by"] != goal.owner_id)
            or not can_act("read", key, [chain, resource], int(time.time()))
        ):
            raise ControlError("forbidden")
        # Metadata only. No credentials, local paths, or repository contents enter model requests.
        refs.append(
            {
                "source_id": key,
                "name": source["name"],
                "updated_at": source["updated_at"],
                "allowed_action": source["allowed_action"],
            }
        )
    return refs


class Rule(BaseModel):
    req_id: str
    version: int
    title: str
    statement: str
    confirmed_by: int
    source_thread_id: str
    source_msg_pk: int
    updated_at: int

    def citation(self) -> dict[str, Any]:
        return {
            "req_id": self.req_id,
            "requirement_id": self.req_id,
            "version": self.version,
            "requirement_version": self.version,
            "msg_pk": self.source_msg_pk,
            "owner_user_id": self.confirmed_by,
            "citation_code": f"#M-{self.source_msg_pk}"
            if self.source_msg_pk
            else f"#{self.req_id}",
            "quote_excerpt": self.statement[:240],
        }


class RuleSet(BaseModel):
    rules: list[Rule]
    changed: list[str]
    conflicts: list[str]
    summary: str
    selectable: bool
    covers_decision: bool
    outdated: bool
    updated_at: int

    def ensure_current(self) -> None:
        if self.outdated or self.conflicts:
            raise ControlError("stale")

    def bind(self, conn: Any, group_id: str) -> None:
        self.ensure_current()
        conn.execute("DELETE FROM group_requirement_bindings WHERE group_id=?", (group_id,))
        for r in self.rules:
            conn.execute(
                """INSERT INTO group_requirement_bindings (group_id,req_id,bound_version)
                   VALUES (?,?,?)""",
                (group_id, r.req_id, r.version),
            )


def _scoped(conn: Any, goal: Goal) -> list[Rule]:
    if goal.plan.personal_chat:
        return []
    # Only confirmed statements enter the prompt. Never read a thread's message_json.
    rows = conn.execute(
        """SELECT r.req_id,r.title,r.version,r.statement,r.confirmed_by,r.source_thread_id,
                  r.source_msg_pk,r.updated_at
             FROM project_requirements r
             LEFT JOIN threads t ON t.thread_id=r.source_thread_id
             LEFT JOIN thread_messages m ON m.thread_id=t.thread_id AND m.id=r.source_msg_pk
            WHERE r.project_id=? AND r.status='active'
              AND (r.user_group_id=? OR (r.user_group_id IS NULL AND r.confirmed_by=?))
              AND ((r.source_thread_id='' AND r.source_msg_pk=0) OR
                   (t.user_id=r.confirmed_by AND t.project_id=r.project_id
                    AND ((t.user_group_id=r.user_group_id AND t.visibility='public')
                         OR (t.user_group_id IS NULL AND r.user_group_id IS NULL))
                    AND (r.source_msg_pk=0 OR LOWER(TRIM(m.role)) IN ('user','human'))))
            ORDER BY r.req_id""",
        (goal.project_id, goal.team_id, goal.owner_id if not goal.team_id else -1),
    ).fetchall()
    return [Rule.model_validate(dict(row)) for row in rows]


RULE_NODE = "rule-selection"


def rules_for(conn: Any, goal: Goal, snap: Snapshot) -> RuleSet:
    """Compare version pins and resolve only explicit choices with a human receipt."""
    current = _scoped(conn, goal)
    groups: dict[str, list[Rule]] = defaultdict(list)
    for r in current:
        groups[" ".join(r.title.casefold().split())].append(r)
    effective: list[Rule] = []
    candidates: list[Rule] = []
    selected: list[Rule] = []
    choices: list[str] = []
    for group in groups.values():
        if len({r.statement.strip() for r in group}) == 1:
            effective.extend(group)
            continue
        candidates.extend(group)
        selection = [r for r in group if r.statement == goal.plan.intent.decision]
        for amendment in reversed(snap.appends):
            lines = {line.strip() for line in amendment.text.splitlines()}
            match = [r for r in group if f"采用规则 {r.req_id} v{r.version}" in lines]
            if match:
                selection = match
                break
        if len(selection) == 1:
            selected.extend(selection)
        else:
            choices.extend(
                f"采用规则 {r.req_id} v{r.version}\n{r.title}：{r.statement}" for r in group
            )
    review = ""
    conflicts = []
    if candidates:
        # A proposal cannot silently survive edits to *either* alternative.
        fingerprint = hashlib.sha256(
            "".join(r.model_dump_json() for r in candidates).encode()
        ).hexdigest()
        review = (
            "存在规则冲突。请任务负责人逐项追加所选的“采用规则 编号 v版本”指令，再由决策人确认。\n"
            + "\n".join(choices)
            if choices
            else "请确认仅在本任务中采用以下规则：\n"
            + "\n".join(f"{r.req_id} v{r.version} · {r.title}：{r.statement}" for r in selected)
        )
        review += f"\n候选版本 SHA256 {fingerprint}"
        if not choices and any(
            p.kind == "decision"
            and p.node_id == RULE_NODE
            and p.summary == review
            and p.assignee_id == goal.plan.decider
            and p.requirements_version == snap.requirements_version
            for p in snap.confirmations
        ):
            effective.extend(selected)
        else:
            conflicts = [r.req_id for r in candidates]
    changed: set[str] = set()
    if any(
        s.status == "completed" and s.requirements_version == snap.requirements_version
        for s in snap.steps
    ):
        pins = conn.execute(
            "SELECT req_id,bound_version,stale_alerted FROM group_requirement_bindings WHERE group_id=?",
            (goal.group_id,),
        ).fetchall()
        # A renewed seat still has to confirm the selection. Compare the candidate
        # against its pin even before that confirmation to distinguish it from removal.
        versions = {r.req_id: r.version for r in (*effective, *selected)}
        bound = {row["req_id"]: row["bound_version"] for row in pins}
        changed.update(
            key for key in bound.keys() | versions.keys() if bound.get(key) != versions.get(key)
        )
        changed.update(row["req_id"] for row in pins if row["stale_alerted"])
    # A private, revoked or edited alternative also invalidates a ticket that
    # was issued before the first draft bound any versions.
    outdated = bool(changed) or any(
        p.node_id == RULE_NODE and p.summary != review for p in (*snap.pending, *snap.confirmations)
    )
    if outdated:
        review = "任务引用的项目规则已变更。请任务负责人追加要求，按新版本重新生成并审批。"
    return RuleSet(
        rules=effective,
        changed=sorted(changed),
        conflicts=conflicts,
        summary=review,
        selectable=bool(conflicts and not choices and not outdated),
        covers_decision=any(r.statement == goal.plan.intent.decision for r in candidates),
        outdated=outdated,
        updated_at=max((r.updated_at for r in current), default=goal.created_at),
    )
