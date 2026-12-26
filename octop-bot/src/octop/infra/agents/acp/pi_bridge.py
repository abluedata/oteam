"""Oteam ACP transport for Pi. Pi owns model execution, retries and native sessions.

The launch profile is an upper bound on tools. ACP modes cannot widen it.
Pi thinking levels are independent select options, never permission modes.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import signal
import tempfile
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import acp
from acp import RequestError, schema
from octop.infra.agents.acp.pi_mcp import WORKSPACE_SERVER, PiTools
from octop.infra.agents.acp.pi_rpc import (
    EDIT_TOOLS,
    READ_TOOLS,
    PiError,
    PiRpc,
    Record,
    allow_pi_file,
    open_pi,
    pi_executable,
    pi_model,
    pi_output,
    tool_request,
)
from octop.infra.agents.settings.antigravity_launch import resolve_octop_home
from octop.infra.agents.settings.execution_engine_catalog import classify_account_error

_PROFILES = {
    "private": (),
    "team-read": READ_TOOLS,
    "team-write": READ_TOOLS + EDIT_TOOLS,
    "managed": READ_TOOLS + EDIT_TOOLS + ("bash",),
}


def _session_args(profile: str, cwd: Path, session_id: str) -> list[str]:
    if profile != "managed":
        if session_id:
            raise RequestError.resource_not_found()
        return ["--no-session"]
    group = hashlib.sha256(str(cwd).encode()).hexdigest()
    root = resolve_octop_home() / "acp" / "pi" / group
    if not session_id:
        return ["--session-dir", str(root)]
    try:
        if str(UUID(session_id)) != session_id:
            raise ValueError
    except ValueError:
        raise RequestError.invalid_params() from None
    matches = list(root.glob(f"*_{session_id}.jsonl"))
    if len(matches) != 1 or matches[0].is_symlink() or not matches[0].is_file():
        raise RequestError.resource_not_found()
    return ["--session", str(matches[0])]


def _failure(exc: Exception) -> RequestError:
    # Provider diagnostics can contain credentials. Only send the error category over ACP.
    category, _ = classify_account_error(str(exc))
    if category == "auth_required":
        return RequestError.auth_required()
    if category == "quota_limited":
        return RequestError(-32001, "Pi quota or rate limit exceeded")
    if isinstance(exc, TimeoutError) or category == "network_error":
        return RequestError(-32001, "Pi connection timed out")
    if isinstance(exc, FileNotFoundError):
        return RequestError(-32001, "Pi CLI not found")
    return RequestError(-32001, "Pi RPC request failed")


def _select(name: str, category: str, current: str, values: dict[str, str]) -> Record:
    return {
        "type": "select",
        "id": category,
        "category": category,
        "name": name,
        "currentValue": current,
        "options": [{"value": key, "name": label} for key, label in values.items()],
    }


def _tool(call: Record) -> Record:
    name = call["name"]
    kind = "edit" if name in EDIT_TOOLS else "search" if name in ("find", "grep", "ls") else "read"
    if name == "bash":
        kind = "execute"
    return {"toolCallId": call["id"], "title": name, "kind": kind, "rawInput": call["args"]}


class PiBridge:
    def __init__(self, profile: str) -> None:
        self.profile = profile
        self.tools = _PROFILES[profile]
        self.workspace_required = False
        self.mode = {"managed": "default", "team-write": "workspace-write"}.get(
            profile, "read-only"
        )
        self.client: acp.Client
        self.cwd = Path()
        self.stack = contextlib.AsyncExitStack()
        self.rpc: PiRpc
        self.sid = ""
        self.models: dict[str, str] = {}
        self.running = False
        self.cancelled = False
        self.dialog_task: asyncio.Task[Record] | None = None

    def on_connect(self, conn: acp.Client) -> None:
        self.client = conn

    async def initialize(self, protocol_version: int, **kwargs: Any) -> schema.InitializeResponse:
        try:
            self.command = await asyncio.to_thread(pi_executable)
        except OSError as exc:
            raise _failure(exc) from None
        return schema.InitializeResponse.model_validate(
            {
                "protocolVersion": acp.PROTOCOL_VERSION,
                "agentInfo": {"name": "oteam-pi", "version": "1"},
                "agentCapabilities": {
                    "loadSession": self.profile == "managed",
                    "promptCapabilities": {"image": True},
                    "mcpCapabilities": {"http": True},
                },
            }
        )

    def _check(self, sid: str) -> None:
        if not self.sid or sid != self.sid:
            raise RequestError.resource_not_found()
        if self.running:
            raise RequestError.invalid_request()

    async def _config(self) -> Record:
        state = await self.rpc.request("get_state")
        model = state.get("model") or {}
        current = pi_model(model.get("provider"), model.get("id"))
        if not current:
            raise RequestError.auth_required()
        self.models.setdefault(current, current)
        config = [_select("Model", "model", current, self.models)]
        levels = (await self.rpc.request("get_available_thinking_levels")).get("levels", [])
        if levels:
            config.append(
                _select("Thinking", "thought_level", state["thinkingLevel"], {k: k for k in levels})
            )
        return {"configOptions": config, "_meta": {"oteamRunner": "pi"}}

    async def _open(self, cwd: str, session_id: str, servers: list[Any] | None) -> Record:
        if self.running:
            raise RequestError.invalid_request()
        await self.stack.aclose()
        self.sid = ""
        try:
            self.cwd = await asyncio.to_thread(Path(cwd).resolve, strict=True)
            args = await asyncio.to_thread(_session_args, self.profile, self.cwd, session_id)
            # The ACP host may retry a failed assignment with an empty server list.
            # That retry must never restore access to the native filesystem or shell.
            self.workspace_required |= any(
                getattr(s, "name", None) == WORKSPACE_SERVER for s in servers or []
            )
            self.mcp = await PiTools.create(self.profile, servers or [])
            if self.workspace_required and not self.mcp.workspace:
                raise PiError("Assigned workspace is not available")
            self.tools = (() if self.mcp.workspace else _PROFILES[self.profile]) + tuple(
                self.mcp.specs
            )
            specs = ""
            if self.mcp.specs:
                folder = self.stack.enter_context(tempfile.TemporaryDirectory(prefix="oteam-pi-"))
                specs = await asyncio.to_thread(self.mcp.save_specs, folder)
            self.rpc = await self.stack.enter_async_context(
                open_pi(
                    self.command,
                    str(self.cwd),
                    args,
                    tools=self.tools,
                    dialog=self._dialog,
                    specs=specs,
                )
            )
            state = await self.rpc.request("get_state")
            sid = state.get("sessionId")
            if not isinstance(sid, str) or not sid or (session_id and session_id != sid):
                raise RequestError.resource_not_found()
            available = await self.rpc.request("get_available_models")
            self.models = {
                key: pi_model(item.get("provider"), item.get("name") or item.get("id"))
                for item in available.get("models", [])
                if isinstance(item, dict)
                if (key := pi_model(item.get("provider"), item.get("id")))
            }
            if not self.models:
                raise RequestError.auth_required()
            config = await self._config()
            self.sid = sid
            return {
                **config,
                "modes": {
                    "currentModeId": self.mode,
                    "availableModes": [{"id": self.mode, "name": self.mode}],
                },
            }
        except (PiError, OSError, ValueError) as exc:
            raise _failure(exc) from None
        finally:
            if not self.sid:
                await self.stack.aclose()

    async def new_session(
        self, cwd: str, mcp_servers: list[Any] | None = None, **kwargs: Any
    ) -> schema.NewSessionResponse:
        fields = await self._open(cwd, "", mcp_servers)
        return schema.NewSessionResponse.model_validate({"sessionId": self.sid, **fields})

    async def load_session(
        self, cwd: str, session_id: str, mcp_servers: list[Any] | None = None, **kwargs: Any
    ) -> schema.LoadSessionResponse:
        fields = await self._open(cwd, session_id, mcp_servers)
        return schema.LoadSessionResponse.model_validate(fields)

    async def set_session_mode(self, session_id: str, mode_id: str, **kwargs: Any) -> None:
        self._check(session_id)
        if mode_id != self.mode:
            raise RequestError.invalid_params()

    async def set_config_option(
        self, session_id: str, config_id: str, value: str | bool, **kwargs: Any
    ) -> schema.SetSessionConfigOptionResponse:
        self._check(session_id)
        try:
            if config_id == "model" and isinstance(value, str) and value in self.models:
                await self.rpc.set_model(value)
            elif config_id == "thought_level" and isinstance(value, str):
                await self.rpc.set_effort(value)
            else:
                raise RequestError.invalid_params()
            return schema.SetSessionConfigOptionResponse.model_validate(await self._config())
        except (PiError, OSError, ValueError) as exc:
            raise _failure(exc) from None

    async def _dialog(self, event: Record) -> Record:
        # Cancellation must also release a tool awaiting user approval. The RPC
        # reader can then drain agent_settled before accepting a follow-up.
        if self.cancelled:
            return {"cancelled": True}
        self.dialog_task = asyncio.create_task(self._approve(event))
        try:
            return await self.dialog_task
        except asyncio.CancelledError:
            if not self.cancelled:
                raise
            return {"cancelled": True}
        finally:
            self.dialog_task = None

    async def _approve(self, event: Record) -> Record:
        if not self.running or self.cancelled:
            return {"cancelled": True}
        if event.get("method") == "input" and event.get("title") == "oteam-mcp":
            return await self.mcp.execute(event)
        call = tool_request(event)
        if not call or call["name"] not in self.tools:
            return {"cancelled": True}
        scoped = call["name"] in self.mcp.targets
        tool = self.mcp.describe(call) if scoped else _tool(call)
        await self.client.session_update(
            session_id=self.sid,
            update=schema.ToolCallStart.model_validate({**tool, "status": "pending"}),
        )
        if (
            not scoped
            and self.profile != "managed"
            and not await asyncio.to_thread(
                allow_pi_file, self.cwd, call["name"], call["args"], "write" in self.tools
            )
        ):
            return {"confirmed": False}
        reply = await self.client.request_permission(
            session_id=self.sid,
            tool_call=schema.ToolCallUpdate.model_validate(tool),
            is_mcp_tool_approval=scoped,
            options=[
                schema.PermissionOption(option_id="allow", kind="allow_once", name="Allow once"),
                schema.PermissionOption(option_id="deny", kind="reject_once", name="Deny"),
            ],
        )
        approved = not self.cancelled and getattr(reply.outcome, "option_id", None) == "allow"
        if approved and scoped:
            self.mcp.pending[call["id"]] = call
        return {"confirmed": approved}

    async def _update(self, event: Record) -> None:
        kind = event["type"]
        if kind in ("delta", "thinking"):
            block = schema.TextContentBlock(type="text", text=event["text"])
            await self.client.session_update(
                session_id=self.sid,
                update=schema.AgentMessageChunk(content=block)
                if kind == "delta"
                else schema.AgentThoughtChunk(content=block),
            )
        elif kind in ("tool_execution_update", "tool_execution_end"):
            end = kind == "tool_execution_end"
            result = event.get("result" if end else "partialResult") or {}
            output = pi_output(result.get("content")) if isinstance(result, dict) else ""
            status = ("failed" if event.get("isError") else "completed") if end else "in_progress"
            await self.client.session_update(
                session_id=self.sid,
                update=schema.ToolCallProgress.model_validate(
                    {
                        "toolCallId": event["toolCallId"],
                        "status": status,
                        "rawOutput": output,
                        "content": [
                            {"type": "content", "content": {"type": "text", "text": output}}
                        ]
                        if output
                        else [],
                    }
                ),
            )

    async def prompt(
        self, session_id: str, prompt: list[Any], **kwargs: Any
    ) -> schema.PromptResponse:
        self._check(session_id)
        texts = []
        images = []
        for block in prompt:
            if isinstance(block, schema.TextContentBlock):
                texts.append(block.text)
            elif isinstance(block, schema.ImageContentBlock):
                images.append({"type": "image", "mimeType": block.mime_type, "data": block.data})
            else:
                raise RequestError.invalid_params()
        self.cancelled = False
        self.running = True
        try:
            async for event in self.rpc.prompt("\n".join(texts), images):
                await self._update(event)
        except (PiError, OSError, ValueError) as exc:
            if not self.cancelled:
                raise _failure(exc) from None
        finally:
            self.running = False
            self.mcp.pending.clear()
        return schema.PromptResponse(stop_reason="cancelled" if self.cancelled else "end_turn")

    async def cancel(self, session_id: str, **kwargs: Any) -> None:
        if self.running and self.sid == session_id:
            self.cancelled = True
            await self.rpc.send({"type": "abort"})
            if self.dialog_task:
                self.dialog_task.cancel()


async def _run(profile: str) -> None:
    agent = PiBridge(profile)
    task = asyncio.current_task()
    if task:
        with contextlib.suppress(NotImplementedError):
            asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, task.cancel)
    async with agent.stack:
        await acp.run_agent(cast(Any, agent))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", choices=_PROFILES, default="managed")
    with contextlib.suppress(asyncio.CancelledError):
        asyncio.run(_run(parser.parse_args().profile))
