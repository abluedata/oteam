"""Isolated, read-only local session index reader. No model-provided SQL or paths."""

import json
import re
import sqlite3
import sys
import time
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


def _pi_records(limit: int) -> list[tuple[str, str, str, str]]:
    # This script runs with -I -S. Only inspect the standard user directory,
    # never a command-line path or an environment-configured session store.
    root = Path.home() / ".pi" / "agent" / "sessions"
    candidates: list[tuple[float, Path]] = []
    for path in root.glob("*/*.jsonl"):
        try:
            if path.is_file() and path.resolve() == path and path.stat().st_nlink == 1:
                candidates.append((path.stat().st_mtime, path))
        except (OSError, RuntimeError):
            continue
    rows: list[tuple[str, str, str, str]] = []
    for stamp, path in sorted(candidates, reverse=True):
        if len(rows) >= limit:
            break
        try:
            with path.open("rb") as stream:
                header = json.loads(stream.readline(8192))
                if not isinstance(header, dict) or header.get("type") != "session":
                    continue
                key, cwd = header.get("id"), header.get("cwd")
                if (
                    not isinstance(key, str)
                    or not re.fullmatch(r"[\w.-]{1,200}", key)
                    or not isinstance(cwd, str)
                ):
                    continue
                # Use the project name for unnamed sessions. Never print prompts or tool results.
                title = Path(cwd).name or "Pi"
                stream.seek(max(stream.tell(), path.stat().st_size - 65536))
                for line in reversed(stream.read(65536).splitlines()):
                    if b'"session_info"' not in line:
                        continue
                    try:
                        entry = json.loads(line)
                    except (ValueError, RecursionError):
                        continue
                    if isinstance(entry, dict) and entry.get("type") == "session_info":
                        if isinstance(entry.get("name"), str) and entry["name"].strip():
                            title = entry["name"].strip()
                        break
                rows.append(
                    (
                        key,
                        time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(stamp)),
                        cwd,
                        title[:140],
                    )
                )
        except (OSError, ValueError, OverflowError, RecursionError):
            continue
    return rows


def records(provider: str, limit: int) -> list[tuple[str, str, str, str]]:
    if provider == "pi":
        return _pi_records(limit)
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
