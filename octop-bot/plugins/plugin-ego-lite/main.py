"""Oteam panel extension. The user's agent runs ego-browser independently."""

import asyncio
import contextlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

_SCRIPT = Path(__file__).with_name("panel.js").read_text(encoding="utf-8")


def browser_cli():
    # An already-running Oteam process won't inherit the new Windows user PATH.
    local = "share/ego/active_version_dir" if sys.platform == "win32" else "bin"
    return shutil.which("ego-browser") or shutil.which(
        "ego-browser", path=str(Path.home() / ".local" / local)
    )


def windows_browser_running():
    """Check for ego.exe without opening a console or launching a second CLI per frame."""
    import ctypes
    from ctypes.wintypes import DWORD, HANDLE, LONG, MAX_PATH, WCHAR

    class ProcessEntry(ctypes.Structure):
        _fields_ = [
            ("dwSize", DWORD),
            ("cntUsage", DWORD),
            ("th32ProcessID", DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", DWORD),
            ("cntThreads", DWORD),
            ("th32ParentProcessID", DWORD),
            ("pcPriClassBase", LONG),
            ("dwFlags", DWORD),
            ("szExeFile", WCHAR * MAX_PATH),
        ]

    kernel = ctypes.WinDLL("kernel32")
    kernel.CreateToolhelp32Snapshot.restype = HANDLE
    handle = kernel.CreateToolhelp32Snapshot(0x00000002, 0)  # TH32CS_SNAPPROCESS
    if handle == HANDLE(-1).value:
        return False
    try:
        entry = ProcessEntry()
        entry.dwSize = ctypes.sizeof(entry)
        more = kernel.Process32FirstW(HANDLE(handle), ctypes.byref(entry))
        while more:
            if entry.szExeFile.lower() == "ego.exe":
                return True
            more = kernel.Process32NextW(HANDLE(handle), ctypes.byref(entry))
        return False
    finally:
        kernel.CloseHandle(HANDLE(handle))


class GroupObserver:
    """One conversation poll. Combine ready state reads, never frames or control actions."""

    def __init__(self, panel):
        self.panel = panel
        self.pending = []

    async def __call__(self, entries, space_id=None, *, approved="", frame=False, resources=None):
        if frame:
            raise ValueError("invalid_panel_scope")
        request = self.panel._request("state", entries, space_id, approved, resources=resources)
        index = len(self.pending)
        self.pending.append(request)
        if index == 0:
            self.job = asyncio.create_task(self._inspect())
        states = await self.job
        if not isinstance(states[index], dict):
            raise RuntimeError("panel_unavailable")
        return states[index]

    async def _inspect(self):
        # A binding locked by an ongoing control change can join only the next read.
        requests, self.pending = self.pending, []
        result = await self.panel._run({"mode": "states", "requests": requests})
        states = result.get("states")
        if not isinstance(states, list) or len(states) != len(requests):
            raise RuntimeError("panel_unavailable")
        return states


class Panel:
    protocol = 1
    continuous_protocol = 1
    handoff_protocol = 1
    secure_fill_protocol = 1 if os.name == "posix" else None

    @property
    def cli_available(self):
        return browser_cli() is not None

    def group_observer(self):
        return GroupObserver(self)

    async def running(self):
        if sys.platform == "win32":
            return await asyncio.to_thread(windows_browser_running)
        if sys.platform == "darwin":
            check = await asyncio.create_subprocess_exec(
                "/usr/bin/pgrep",
                "-x",
                "ego lite",
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            return await check.wait() == 0
        return True

    async def observe(self, entries, space_id=None, *, approved="", frame=False, resources=None):
        return await self._read(
            "frame" if frame else "state", entries, space_id, approved, resources=resources
        )

    async def take(self, name, space_id):
        await self._read("take", {name: ""}, space_id, "")

    async def release(self, name, space_id):
        await self._read("release", {name: ""}, space_id, "")

    async def fill_credentials(
        self,
        name,
        space_id,
        *,
        expected_url,
        expected_resource,
        username,
        password,
        submit,
        authorize,
    ):
        """Offer credentials once over a private local socket, never in a CLI script."""
        dest = urlsplit(expected_url)
        if (
            self.secure_fill_protocol != 1
            or submit is not False
            or not password
            or dest.scheme != "https"
            or not dest.hostname
            or dest.username is not None
            or not expected_resource.strip()
            or not callable(authorize)
        ):
            raise ValueError("invalid_panel_scope")
        nonce = secrets.token_hex(32)
        claimed = False
        delivered = False
        active = True

        async def provide(reader, writer):
            nonlocal claimed, delivered
            try:
                token = await asyncio.wait_for(reader.readexactly(64), 2)
                if not active or claimed or not secrets.compare_digest(token, nonce.encode()):
                    return
                claimed = True
                await authorize()
                if not active:
                    return
                writer.write(json.dumps({"username": username, "password": password}).encode())
                await writer.drain()
                delivered = True
            except Exception:
                # Nothing from socket/authorization errors belongs in host logs.
                return
            finally:
                writer.close()

        with TemporaryDirectory(prefix="ego-") as folder:
            path = str(Path(folder) / "input")
            async with await asyncio.start_unix_server(provide, path):
                try:
                    result = await self._read(
                        "fill",
                        {name: expected_url},
                        space_id,
                        "",
                        channel={"path": path, "nonce": nonce, "resource": expected_resource},
                    )
                finally:
                    active = False
        if not delivered or result.get("filled") is not True:
            raise RuntimeError("fill_unavailable")

    async def _read(self, mode, entries, space_id, approved, *, channel=None, resources=None):
        return await self._run(
            self._request(mode, entries, space_id, approved, channel=channel, resources=resources)
        )

    @staticmethod
    def _request(mode, entries, space_id, approved, *, channel=None, resources=None):
        if (
            mode not in {"state", "frame", "take", "release", "fill"}
            or (mode == "fill") != (channel is not None)
            or (
                resources is not None
                and (
                    mode not in {"state", "frame"}
                    or not isinstance(resources, dict)
                    or any(k not in entries or not isinstance(v, str) for k, v in resources.items())
                )
            )
            or not entries
            or any(not re.fullmatch(r"Oteam-[0-9a-f]{24}", name) for name in entries)
            or (mode != "state" and (not space_id or len(entries) != 1))
            or (space_id is not None and (type(space_id) is not int or space_id < 1))
        ):
            raise ValueError("invalid_panel_scope")
        data = {"mode": mode, "entries": entries, "spaceId": space_id, "approved": approved}
        if resources:
            data["resources"] = resources
        if channel is not None:
            data["channel"] = channel
        return data

    async def _run(self, data):
        mode = data["mode"]
        cli = browser_cli()
        if not cli:
            raise RuntimeError("offline")
        # The official CLI can start the desktop app. A passive preview must never do that.
        if not await self.running():
            if mode in ("take", "release", "fill"):
                raise RuntimeError("offline")
            if mode == "states":
                return {"states": [{} for _ in data["requests"]]}
            return {}
        script = "const input = " + json.dumps(data, allow_nan=False) + ";\n" + _SCRIPT
        proc = await asyncio.create_subprocess_exec(
            cli,
            "nodejs",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        )
        try:
            streams = await asyncio.wait_for(proc.communicate(script.encode()), 12)
        except (TimeoutError, asyncio.CancelledError):
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
            raise
        if proc.returncode == 0:
            # ego-browser 2.3.1 routes console.log to stderr. Accept just one
            # protocol record across both streams, regardless of log ordering.
            prefix = b"EGO_PANEL "
            records = [
                line[len(prefix) :]
                for stream in streams
                for line in stream.splitlines()
                if line.startswith(prefix)
            ]
            if len(records) == 1:
                try:
                    result = json.loads(records[0])
                except (ValueError, RecursionError):
                    result = None
                if isinstance(result, dict):
                    if mode == "fill":
                        return {"filled": result.get("filled") is True}
                    if mode not in ("take", "release") or result.get("changed") is True:
                        return result
        # Never forward CLI diagnostics, URLs or other task names to the client.
        raise RuntimeError("panel_unavailable")


def setup(ctx):
    # LoadedPlugin.context is host-only. No tool, skill or middleware is mounted.
    ctx.ego_panel = Panel()
