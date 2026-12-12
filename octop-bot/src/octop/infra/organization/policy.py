"""Membership limits visibility. Resource access additionally needs an unbroken grant chain."""

from __future__ import annotations

from collections.abc import Sequence

from pydantic import BaseModel, ConfigDict


class Authorization(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    actions: frozenset[str]
    resources: frozenset[str]
    expires_at: int | None = None
    revoked: bool = False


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
