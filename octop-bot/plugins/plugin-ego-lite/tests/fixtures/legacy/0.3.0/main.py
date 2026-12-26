"""Load the installed ego-browser Skill and run scoped calls in its Node runtime."""

import asyncio
import contextlib
import json
import re
import secrets
import shutil
import time
from contextvars import ContextVar
from pathlib import Path
from urllib.parse import urlsplit

SKILL_PROTOCOL = 1
_BRIDGE = Path(__file__).with_name("bridge.js").read_text(encoding="utf-8")
trusted_host = ContextVar("trusted_host", default=False)
_sessions = {}
_INPUTS = {"click", "scroll", "key", "text"}
_ELEMENTS = {
    "page.click",
    "page.dblclick",
    "page.fill",
    "page.press",
    "page.selectOption",
    "page.hover",
}
_OPS = (
    _INPUTS
    | _ELEMENTS
    | {
        "open",
        "frame",
        "inspect",
        "handoff",
        "dock_login",
        "resume",
        "finish",
        "page.snapshot",
    }
)


def _cli():
    return shutil.which("ego-browser") or shutil.which(
        "ego-browser", path=str(Path.home() / ".local/bin")
    )


def _valid_url(url):
    try:
        parts = urlsplit(url)
        return (
            parts.scheme in ("http", "https")
            and bool(parts.hostname)
            and parts.username is None
            and parts.port != 0
            and "\\" not in url
            and parts.netloc.isascii()
            and all(ord(c) >= 32 for c in url)
        )
    except ValueError:
        return False


def _error(message):
    return json.dumps({"ok": False, "error": message})


def _bootstrap():
    for folder in (".agents", ".claude"):
        path = Path.home() / folder / "skills/ego-browser/SKILL.md"
        try:
            with path.open(encoding="utf-8") as stream:
                return stream.read(16384)
        except (OSError, UnicodeError):
            continue
    return ""


async def _run(command, script=b""):
    cli = _cli()
    if not cli:
        return None
    try:
        proc = await asyncio.create_subprocess_exec(
            cli,
            command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT if command == "nodejs" else asyncio.subprocess.DEVNULL,
        )
    except OSError:
        return None
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(script), 40)
    except (TimeoutError, asyncio.CancelledError) as exc:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()
        if isinstance(exc, asyncio.CancelledError):
            raise
        return b""
    return stdout if proc.returncode == 0 else b""


async def _skill():
    # The vendor's SKILL.md is a bootstrap. Its CLI supplies the versioned guide.
    stdout = await _run("skill")
    if stdout is None:
        return _error("offline")
    guide = stdout.decode("utf-8", errors="replace").strip()
    if "[ego-browser:skill] end of guide" not in guide:
        return _error("skill_unavailable")
    return json.dumps(
        {"ok": True, "bootstrap": await asyncio.to_thread(_bootstrap), "guide": guide},
        ensure_ascii=False,
    )


async def _invoke(data):
    start = time.perf_counter()
    # Untrusted arguments are JSON data. Only the packaged bridge is executable.
    script = (
        "const input = JSON.parse("
        + json.dumps(json.dumps(data, allow_nan=False))
        + ");\n"
        + _BRIDGE
    )
    stdout = await _run("nodejs", script.encode())
    if stdout is None:
        return {"ok": False, "error": "offline"}
    for line in stdout.splitlines():
        if line.startswith(b"EGO_RESULT "):
            try:
                result = json.loads(line[len(b"EGO_RESULT ") :])
            except ValueError:
                break
            result["total_ms"] = round((time.perf_counter() - start) * 1000, 1)
            return result
    return {"ok": False, "error": "result_unknown"}


async def ego_dispatch(payload: str) -> str:
    """Private adapter. Only Oteam can provide the page and conversation scope."""
    if trusted_host.get() is not True:
        return _error("forbidden")
    try:
        req = json.loads(payload)
        op = req["op"]
        if op == "skill":
            return await _skill()
        sid, urls = req["session_id"], req["allowed_urls"]
        if op not in _OPS or not re.fullmatch("[0-9a-f]{32}", sid):
            return _error("invalid_request")
        if (
            not isinstance(urls, list)
            or len(urls) != 1
            or not isinstance(urls[0], str)
            or not _valid_url(urls[0])
        ):
            return _error("invalid_request")
        if op == "open":
            if sid in _sessions or req["url"] != urls[0]:
                return _error("untrusted_page")
            _sessions[sid] = {
                "name": "Oteam-" + secrets.token_hex(16),
                "label": "p1",
                "tab_id": secrets.token_hex(8),
                "lock": asyncio.Lock(),
            }
    except (ValueError, TypeError, KeyError):
        return _error("invalid_request")
    s = _sessions.get(sid)
    if s is None:
        return _error("unknown_session")
    if s["lock"].locked():
        return _error("busy")
    async with s["lock"]:
        if op == "dock_login":
            box = req.get("bounds")
            if (
                not s.get("handed")
                or not isinstance(box, dict)
                or set(box) != {"left", "top", "width", "height"}
                or any(type(v) is not int or abs(v) > 32768 for v in box.values())
                or not 400 <= box["width"] <= 8192
                or not 320 <= box["height"] <= 8192
            ):
                return _error("invalid_request")
            return json.dumps(
                await _invoke({"op": op, "name": s["name"], "label": s["label"], "bounds": box})
            )
        if s.get("handed") and op != "resume":
            if op == "finish":
                _sessions.pop(sid, None)
                return json.dumps({"ok": True, "kept": True})
            return _error("needs_handoff")
        if op == "resume" and not s.get("handed"):
            return _error("invalid_request")
        if op in _INPUTS and (not s.get("viewport") or req.get("frame_id") != s.get("frame_id")):
            return _error("stale_frame")
        if (op in _ELEMENTS or (op == "page.snapshot" and req.get("target"))) and (
            not s.get("snapshot_id")
            or req.get("snapshot_id") != s["snapshot_id"]
            or req.get("target") not in s["refs"]
        ):
            return _error("stale_snapshot")
        data = dict(
            req,
            name=s["name"],
            label=s["label"],
            viewport=s.get("viewport"),
            previous=s.get("previous"),
        )
        # A human preview refresh must not invalidate the Agent's semantic snapshot.
        if op != "frame":
            s.pop("snapshot_id", None)
            s.pop("previous", None)
        s.pop("viewport", None)
        result = await _invoke(data)
        if result.pop("delegated", False):
            s["handed"] = True
        if result.get("ok"):
            if op == "finish":
                _sessions.pop(sid, None)
            elif op == "handoff":
                s["handed"] = True
            elif op == "resume":
                s["handed"] = False
            elif op == "page.snapshot":
                s["refs"] = {
                    "@" + ref for ref in re.findall(r"\[ref=(\d+)(?=[,\]])", result["snapshot"])
                }
                s["previous"] = result.pop("stamp", None)
                result["snapshot_id"] = s["snapshot_id"] = secrets.token_hex(16)
            elif result.get("popup_label"):
                s["label"] = result.pop("popup_label")
                s["tab_id"] = secrets.token_hex(8)
            elif op == "frame":
                s["viewport"] = result.pop("viewport")
                result["frame_id"] = s["frame_id"] = secrets.token_hex(16)
            result["tab_id"] = s["tab_id"]
        elif op == "open" and result["error"] == "offline":
            _sessions.pop(sid, None)
        return json.dumps(result, ensure_ascii=False)


def forget_binding(sid: str) -> None:
    """Drop a revoked handle without sending a command to the browser."""
    _sessions.pop(sid, None)


def setup(ctx):
    ctx.tool("ego_dispatch", ego_dispatch, description="Oteam ego-browser Skill transport")
