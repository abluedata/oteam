"""Isolated, read-only local session index reader. No model-provided SQL or paths."""

import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

SOURCES = {
    "codex": (".codex/state_5.sqlite",),
    "agy": (
        ".gemini/antigravity/conversation_summaries.db",
        ".gemini/antigravity-cli/conversation_summaries.db",
        ".octop/acp/antigravity/antigravity-cli/conversation_summaries.db",
        ".octop/acp/antigravity-smart/antigravity-cli/conversation_summaries.db",
    ),
}


def records(provider: str, limit: int) -> list[tuple[str, str, str, str]]:
    rows: dict[str, tuple[str, str, str, str]] = {}
    for relative in SOURCES[provider]:
        path = Path.home() / relative
        if not path.is_file() or path.resolve() != path:
            continue
        query = (
            """SELECT id,datetime(updated_at,'unixepoch','localtime'),cwd,
               substr(coalesce(nullif(title,''),first_user_message),1,140)
               FROM threads WHERE archived=0 ORDER BY updated_at DESC LIMIT ?"""
            if provider == "codex"
            else """SELECT conversation_id,datetime(last_modified_time,'localtime'),
               workspace_uris,substr(coalesce(nullif(title,''),preview),1,140)
               FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT ?"""
        )
        try:
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                db.execute("PRAGMA trusted_schema=OFF")
                db.execute("PRAGMA query_only=ON")
                for key, date, cwd, title in db.execute(query, (limit,)):
                    if key and date and title and (key not in rows or date > rows[key][1]):
                        rows[key] = (key, date, cwd or "", title)
        except sqlite3.Error as exc:
            print(relative, type(exc).__name__, file=sys.stderr)
    return sorted(rows.values(), key=lambda item: item[1], reverse=True)[:limit]


if __name__ == "__main__":
    for record in records(sys.argv[1], min(100, max(1, int(sys.argv[2])))):
        print(json.dumps(record, ensure_ascii=False))
