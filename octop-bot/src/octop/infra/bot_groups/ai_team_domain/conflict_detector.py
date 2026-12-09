"""Pure opinion-conflict detection for AI Team multi-collaborator deliverable reviews."""

from __future__ import annotations

import re
from typing import Any

from octop.infra.utils.ulid import new_ulid

from .common import _person_name
from .isolation import _job_title

_CONFLICT_PATTERNS = (
    (
        "积分是否允许为负",
        r"严禁负|不能为负|不记负|禁止负|禁止记录负|冻结[^。\n]*抵扣",
        r"直接记负|允许记负|负积分|先兑后扣",
    ),
    (
        "优惠券与双倍积分是否叠加",
        r"不可叠加|不享双倍(?:积分)?|按单倍|禁止叠加|不叠加|不能叠加",
        r"叠加|双倍积分",
    ),
    ("接口一致性与阻塞策略", r"必须同步阻塞|实时强一致", r"异步队列|最终一致"),
)


def member_title(conn: Any, user_id: int, team_id: str | None) -> str:
    row = conn.execute(
        """
        SELECT u.username, u.role, m.role_title FROM users u
        LEFT JOIN user_group_member m ON m.user_id = u.id AND m.user_group_id = ?
        WHERE u.id = ?
        """,
        (team_id, user_id),
    ).fetchone()
    return (
        str(row["role_title"] or _job_title(str(row["username"]), str(row["role"]))) if row else ""
    )


def _stance(text: str, negative: str, positive: str) -> tuple[bool, str] | None:
    no = re.search(negative, text)
    if no is not None:
        return False, str(no[0])
    yes = re.search(positive, text)
    return (True, str(yes[0])) if yes is not None else None


def detect_opinion_conflict(
    conn: Any,
    g_row: Any,
    latest_ver_content: str,
    caller_user_id: int,
    caller_name: str,
    comment: str,
) -> dict[str, Any] | None:
    collaborators = conn.execute(
        "SELECT user_id, last_comment FROM task_collaborators "
        "WHERE group_id = ? AND user_id <> ? AND last_comment <> '' ORDER BY updated_at DESC, user_id",
        (g_row["group_id"], caller_user_id),
    ).fetchall()
    for topic, negative, positive in _CONFLICT_PATTERNS:
        incoming = _stance(comment, negative, positive)
        if incoming is None:
            continue
        candidates = [(int(row["user_id"]), str(row["last_comment"])) for row in collaborators]
        candidates.append((int(g_row["approver_user_id"]), latest_ver_content))
        for other_id, prior in candidates:
            existing = _stance(prior, negative, positive)
            if existing is None or existing[0] == incoming[0]:
                continue
            return {
                "id": new_ulid(),
                "topic": topic,
                "sides": [
                    {
                        "user_id": other_id,
                        "user_name": _person_name(conn, other_id),
                        "role_title": member_title(conn, other_id, g_row["user_group_id"]),
                        "stance": existing[1],
                    },
                    {
                        "user_id": caller_user_id,
                        "user_name": caller_name,
                        "role_title": member_title(conn, caller_user_id, g_row["user_group_id"]),
                        "stance": comment,
                    },
                ],
                "ai_suggestion": "请根据已确认的项目要求和影响范围统一口径，再生成修订版。",
                "options": [f"保留当前方案：{existing[1]}", f"采用新意见：{incoming[1]}"],
            }
    return None


__all__ = ["detect_opinion_conflict", "member_title"]
