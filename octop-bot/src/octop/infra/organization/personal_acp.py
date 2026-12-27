"""Isolated ACP turns for private work, optionally with one scoped file server."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import signal
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

from octop.infra.agents.settings import execution_engine as engines
from octop.infra.agents.settings.execution_engine_catalog import (
    classify_account_error,
    extract_session_catalog,
)
from octop.infra.agents.teams.file_target import SERVER_NAME
from octop.infra.bot_groups.ai_team_domain.external_stage_policy import (
    READONLY_SESSION_MODE,
    build_safe_stage_env,
)
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError
from octop.infra.run_control.contracts import ExecutionBinding
from octop.infra.utils.posix_compat import killpg, sigkill
from octop.infra.workspaces.assignment_copy import (
    FILE_TOOLS,
    READ_FILE_TOOLS,
    assignment_file_tools,
)

from .personal_routing import External, external_allowed, select_model
from .windows_job import WindowsJob

if TYPE_CHECKING:
    from .execution import Cancellation

logger = logging.getLogger(__name__)
_CODEX_METADATA_NOTICE = re.compile(
    r"Warning: Model metadata for \x60[^\x60\n]{1,256}\x60 not found\. Defaulting to fallback "
    r"metadata; this can degrade performance and cause issues\.\s*"
)
_AGY_SCHEMA_FILES = frozenset({f"{t}.json" for t in FILE_TOOLS} | {"instructions.md"})
_AGY_READ_KEYS = frozenset({"Path", "StartLine", "EndLine", "ByteOffset"})


def _is_isolated_agy_read(raw: Any, kind: Any, state_dir: Path | None) -> bool:
    """Allow Antigravity to read only its own per-run MCP schemas and spilled tool outputs."""
    if state_dir is None or kind not in (None, "read", "other"):
        return False
    if not isinstance(raw, dict) or "Path" not in raw or not set(raw).issubset(_AGY_READ_KEYS):
        return False
    raw_path = raw.get("Path")
    if not isinstance(raw_path, str) or not raw_path:
        return False
    path = Path(raw_path)
    if not path.is_absolute() or ".." in path.parts:
        return False
    try:
        state_root = state_dir.resolve(strict=True)
        resolved = path.resolve(strict=False)
        if not resolved.is_relative_to(state_root):
            return False
        cur = path
        while cur != state_root and cur != cur.parent:
            if cur.is_symlink():
                return False
            cur = cur.parent
        rel = resolved.relative_to(state_root).parts
    except (OSError, ValueError, RuntimeError):
        return False
    # 1) <state>/antigravity-cli/mcp/octop-team-workspace/<tool>.json | instructions.md
    if (
        len(rel) == 4
        and rel[0] == "antigravity-cli"
        and rel[1] == "mcp"
        and rel[2] == SERVER_NAME
        and rel[3] in _AGY_SCHEMA_FILES
    ):
        return True
    # 2) <state>/antigravity-cli/brain/<sid>/.system_generated/steps/<step>/output.txt
    return (
        len(rel) == 7
        and rel[0] == "antigravity-cli"
        and rel[1] == "brain"
        and rel[3] == ".system_generated"
        and rel[4] == "steps"
        and rel[5].isdigit()
        and rel[6] == "output.txt"
    )


def _workspace_tool(
    raw: Any, title: str, *, tools: frozenset[str], kind: Any = None, state_dir: Path | None = None
) -> bool:
    if isinstance(raw, dict):
        if "ServerName" in raw and "server" in raw:
            return False
        if "server" in raw:
            tool = raw.get("tool")
            return raw["server"] == SERVER_NAME and isinstance(tool, str) and tool in tools
        if "ServerName" in raw:
            tool = raw.get("ToolName")
            return raw["ServerName"] == SERVER_NAME and isinstance(tool, str) and tool in tools
    if _is_isolated_agy_read(raw, kind, state_dir):
        return True
    return any(
        title in {f"{SERVER_NAME}: {t}", f"{SERVER_NAME}/{t}", f"mcp__{SERVER_NAME}__{t}"}
        for t in tools
    )


def _matches_call(start: Any, update: Any) -> bool:
    """ACP updates can omit fields. Never approve changed inputs under the original ID."""
    raw = getattr(update, "raw_input", None)
    return raw is None or raw == start.raw_input


def _agy_approval_error(start: Any, call: Any) -> str | None:
    # The structured start and unchanged input bind the tool. ACP display labels
    # may use the short tool name even when the start included the server.
    raw = start.raw_input
    if set(raw) != {"ServerName", "ToolName", "Arguments"} or raw["ServerName"] != SERVER_NAME:
        return "server_or_fields"
    if not isinstance(raw["Arguments"], dict):
        return "arguments"
    tool = raw["ToolName"]
    # A generic MCP invocation may be classified as execute/fetch. Only the
    # exact scoped file envelope above, already checked against file_tools,
    # qualifies. A native command or an unrelated tool name must never match.
    if start.kind in ("execute", "fetch"):
        if start.name not in (None, "call_mcp_tool", tool, f"mcp__{SERVER_NAME}__{tool}"):
            return "start_name"
    elif start.kind not in (None, "read", "search", "other", "edit", "delete"):
        return "start_kind"
    kind = getattr(call, "kind", None)
    if kind not in (None, "other", start.kind) and not (
        start.kind in (None, "other") and tool in READ_FILE_TOOLS and kind in ("read", "search")
    ):
        return "request_kind"
    if getattr(call, "title", None) not in (
        None,
        start.title,
        tool,
        f"MCP Tool {tool}",
        f"{SERVER_NAME}: {tool}",
        f"{SERVER_NAME}/{tool}",
    ):
        return "title"
    if getattr(call, "name", None) not in (None, start.name, tool, "call_mcp_tool"):
        return "name"
    return None


class TextClient:
    def __init__(self, *, runner: External | None = None, state_dir: Path | None = None) -> None:
        self.runner = runner
        self.session_id = ""
        self.text = ""
        self.error = ""
        self.turn: asyncio.Task[Any] | None = None
        self.workspace_calls: set[str] | None = None
        self.pending_approvals: dict[str, Any] = {}
        self.seen_calls: set[str] = set()
        self.file_tools = READ_FILE_TOOLS
        self.state_dir = state_dir

    def on_connect(self, conn: Any) -> None:
        pass

    def refuse(self, error: str) -> None:
        self.error = error
        if self.turn:
            self.turn.cancel()

    async def request_permission(self, *args: Any, **kwargs: Any) -> Any:
        from acp.schema import AllowedOutcome, DeniedOutcome, RequestPermissionResponse

        call = kwargs.get("tool_call")
        call_id = getattr(call, "tool_call_id", None)
        start = self.pending_approvals.get(call_id) if isinstance(call_id, str) else None
        flag = kwargs.get("is_mcp_tool_approval")
        matched = (
            self.turn
            and not self.error
            and kwargs.get("session_id") == self.session_id
            and start is not None
            and self.workspace_calls is not None
            and call_id in self.workspace_calls
            and getattr(call, "status", None) not in ("completed", "failed")
            and _matches_call(start, call)
        )
        reason = None
        if not matched:
            reason = "call_mismatch"
        elif self.runner == "antigravity":
            if flag is not None and flag is not True:
                reason = "mcp_flag"
            elif self.state_dir is None:
                reason = "isolation"
            else:
                reason = _agy_approval_error(start, call)
        elif flag is not True:
            reason = "mcp_flag"
        if reason is None and isinstance(call_id, str):
            reason = "no_allow_once"
            del self.pending_approvals[call_id]
            for option in kwargs.get("options") or []:
                if option.kind == "allow_once":
                    return RequestPermissionResponse(
                        outcome=AllowedOutcome(outcome="selected", option_id=option.option_id)
                    )
        logger.warning(
            "external request_permission blocked: session_match=%s is_mcp=%r in_pending=%s tool=%s reason=%s start_kind=%s request_kind=%s",
            kwargs.get("session_id") == self.session_id,
            flag,
            start is not None,
            (start.raw_input.get("tool") or start.raw_input.get("ToolName")) if start else None,
            reason,
            getattr(start, "kind", None),
            getattr(call, "kind", None),
        )
        self.refuse("external_approval_unverified" if matched else "external_tool_blocked")
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))

    async def session_update(self, session_id: str, update: Any, **kwargs: Any) -> None:
        from acp.schema import AgentMessageChunk, TextContentBlock, ToolCallProgress, ToolCallStart

        call_id = getattr(update, "tool_call_id", None)
        if isinstance(update, (ToolCallStart, ToolCallProgress)) or call_id:
            if self.workspace_calls is not None and self.turn and session_id == self.session_id:
                if (
                    isinstance(update, ToolCallStart)
                    and update.tool_call_id
                    and update.tool_call_id not in self.seen_calls
                    and update.status not in {"completed", "failed"}
                    and _workspace_tool(
                        update.raw_input,
                        update.title,
                        tools=self.file_tools,
                        kind=update.kind,
                        state_dir=self.state_dir,
                    )
                ):
                    self.seen_calls.add(update.tool_call_id)
                    raw = update.raw_input
                    self.workspace_calls.add(update.tool_call_id)
                    if isinstance(raw, dict) and SERVER_NAME in (
                        raw.get("server"),
                        raw.get("ServerName"),
                    ):
                        self.pending_approvals[update.tool_call_id] = update
                    self.text = ""
                    return
                if isinstance(update, ToolCallProgress) and call_id in self.workspace_calls:
                    pending = self.pending_approvals.get(call_id)
                    if update.status in {"completed", "failed"}:
                        self.pending_approvals.pop(call_id, None)
                        self.workspace_calls.discard(call_id)
                    elif pending and not _matches_call(pending, update):
                        self.refuse("external_tool_blocked")
                    return
            raw = getattr(update, "raw_input", None)
            logger.warning(
                "external tool update blocked: type=%s title=%r kind=%r raw_keys=%s server=%r",
                type(update).__name__,
                getattr(update, "title", None),
                getattr(update, "kind", None),
                sorted(raw.keys()) if isinstance(raw, dict) else type(raw).__name__,
                (raw.get("server") or raw.get("ServerName")) if isinstance(raw, dict) else None,
            )
            self.refuse("external_tool_blocked")
        elif isinstance(update, AgentMessageChunk):
            if (
                not self.turn
                or self.session_id != session_id
                or not isinstance(update.content, TextContentBlock)
            ):
                self.refuse("external_protocol_error")
                return
            part = update.content.text
            if self.runner == "codex" and not self.text and _CODEX_METADATA_NOTICE.fullmatch(part):
                logger.warning("Codex is using fallback model metadata")
                return
            self.text = part if self.text and part.startswith(self.text) else self.text + part
            if len(self.text.encode()) > 32768:
                self.refuse("context_budget")


def failure_code(reason: str) -> str:
    if "user location is not supported for the api use" in reason.lower():
        return "external_region_unsupported"
    return "external_" + classify_account_error(reason)[0]


def launch(runner: External, root: Path) -> tuple[list[str], dict[str, str]]:
    cfg = engines.external_runner_config_for(runner)
    args = list(cfg.args)
    env = build_safe_stage_env(cfg.env)
    env.pop("SSH_AUTH_SOCK", None)
    if runner == "antigravity":
        state = root / "state"
        state.mkdir()
        args[args.index("--gemini-dir") + 1] = str(state)
        args.extend(["--sandbox", "--disable-telemetry"])
    elif runner == "pi":
        args.extend(["--profile", "private"])
    else:
        # npx may only start the already installed official adapter.
        env.update(
            NPM_CONFIG_OFFLINE="true",
            INITIAL_AGENT_MODE="read-only",
            NO_BROWSER="1",
            CODEX_CONFIG=json.dumps(
                {
                    "sandbox_mode": "read-only",
                    "approval_policy": "never",
                    "web_search": "disabled",
                    "project_doc_max_bytes": 0,
                    "mcp_servers": {},
                    "features": {
                        "shell_tool": False,
                        "multi_agent": False,
                        "apps": False,
                        "hooks": False,
                    },
                }
            ),
        )
    return [cfg.command, *args], env


async def terminate(proc: asyncio.subprocess.Process) -> None:
    """Confirm that both the CLI and helpers in its dedicated process group exited."""
    if proc.stdin:
        proc.stdin.close()
    for sig in (None, signal.SIGTERM, sigkill()):
        try:
            if sig:
                killpg(proc.pid, sig)
            async with asyncio.timeout(0.75):
                await proc.wait()
                while True:
                    killpg(proc.pid, 0)
                    await asyncio.sleep(0.03)
        except ProcessLookupError:
            if proc.returncode is not None:
                return
        except TimeoutError:
            continue
        except OSError:
            break
    raise ControlError("external_exit_unconfirmed")


async def configure(
    conn: Any,
    session: Any,
    runner: External,
    simple: bool,
    *,
    selected: str = "",
    thought: str = "",
) -> tuple[str, str]:
    sid = session.session_id
    mode = READONLY_SESSION_MODE[runner]
    modes = getattr(session, "modes", None)
    if not sid or not modes or mode not in {m.id for m in modes.available_modes}:
        raise ControlError("external_mode_unavailable")
    catalog = extract_session_catalog(session)
    if selected and (
        selected not in catalog["available_models"] or "orchestrator" in selected.lower()
    ):
        raise ControlError("model_unavailable")
    model = selected or select_model(
        catalog["available_models"], catalog["default_model"], simple=simple
    )
    config = session
    if model != catalog["default_model"]:
        config = await conn.set_config_option(config_id="model", session_id=sid, value=model)
        if extract_session_catalog(config)["default_model"] != model:
            raise ControlError("model_unavailable")
    effort = ""
    for opt in getattr(config, "config_options", None) or []:
        if opt.id not in ("reasoning_effort", "thought_level"):
            continue
        levels = {getattr(o, "value", "") for o in opt.options}
        target = thought or ("low" if simple else "medium")
        effort = str(opt.current_value)
        if target in levels and target != effort:
            reply = await conn.set_config_option(config_id=opt.id, session_id=sid, value=target)
            if not any(o.id == opt.id and o.current_value == target for o in reply.config_options):
                raise ControlError("model_unavailable")
            effort = target
        break
    await conn.set_session_mode(mode_id=mode, session_id=sid)
    return model, effort


async def exchange(
    db: DatabasePool,
    runner: External,
    cwd: Path,
    conn: Any,
    client: TextClient,
    prompt: str,
    simple: bool,
    assignment: str,
    cancel: Cancellation,
) -> str:
    import acp
    from acp.schema import (
        ClientCapabilities,
        HttpMcpServer,
        ImageContentBlock,
        Implementation,
        TextContentBlock,
    )

    initialized = await conn.initialize(
        protocol_version=acp.PROTOCOL_VERSION,
        client_capabilities=ClientCapabilities(),
        client_info=Implementation(name="oteam", version="1.0"),
    )
    blocks: list[TextContentBlock | ImageContentBlock] = [
        TextContentBlock(type="text", text=prompt)
    ]
    if cancel.images:
        capabilities = getattr(initialized, "agent_capabilities", None)
        if getattr(getattr(capabilities, "prompt_capabilities", None), "image", None) is not True:
            raise ControlError("image_not_supported")
        for image in cancel.images:
            if not image.data or not image.mime_type:
                raise ControlError("image_unavailable")
            blocks.append(
                ImageContentBlock(type="image", data=image.data, mime_type=image.mime_type)
            )
    servers = []
    if cancel.workspace_mcp_url:
        servers.append(
            HttpMcpServer(type="http", name=SERVER_NAME, url=cancel.workspace_mcp_url, headers=[])
        )
        if not cancel.workspace:
            raise ControlError("workspace_revoked")
        client.file_tools = assignment_file_tools(cancel.workspace)
        client.workspace_calls = set()
    session = await conn.new_session(cwd=str(cwd), mcp_servers=servers)
    sid = client.session_id = session.session_id
    engine = await asyncio.to_thread(engines.get_execution_engine, SettingsRepo(db))
    active = engine.is_external and engine.runner == runner
    selection = cancel.workspace_engine
    if selection:
        await asyncio.to_thread(selection.check, db)
        if not active or selection.runner != runner:
            raise ControlError("workspace_engine_changed")
    choice = cancel.round_model
    selected = selection.model if selection else engine.model if active else ""
    thought = engine.thought_level if active else ""
    model, effort = await configure(
        conn,
        session,
        runner,
        simple and not selection and not choice,
        selected=choice.model if choice and choice.model else selected,
        thought=choice.effort if choice and choice.effort else thought,
    )
    if choice and choice.effort and effort != choice.effort:
        raise ControlError("model_unavailable")
    if not cancel.record or not await asyncio.to_thread(external_allowed, db):
        raise ControlError("external_forbidden")
    await asyncio.to_thread(
        cancel.record,
        ExecutionBinding(
            runner=runner,
            session_id=cancel.expert_thread_id or sid,
            model=model,
            effort=effort,
            assignment=assignment,
        ),
    )
    if selection:
        await asyncio.to_thread(selection.check, db)
    if cancel.workspace:
        await asyncio.to_thread(cancel.workspace.root)
    if cancel.is_set() or client.error:
        raise ControlError(client.error or "stale")
    client.turn = asyncio.create_task(conn.prompt(session_id=sid, prompt=blocks))
    cancel.workspace_mcp_active = bool(servers)
    try:
        try:
            response = await client.turn
        finally:
            cancel.workspace_mcp_active = False
            client.turn = None
    except asyncio.CancelledError:
        with contextlib.suppress(Exception):
            async with asyncio.timeout(0.5):
                await conn.cancel(session_id=sid)
        if client.error:
            raise ControlError(client.error) from None
        raise
    if client.error or any(cwd.iterdir()):
        raise ControlError(client.error or "external_tool_blocked")
    text = client.text.strip()
    if reason := engines.detect_external_error_reply(text):
        raise ControlError(failure_code(reason))
    if response.stop_reason != "end_turn" or not text:
        raise ControlError("incomplete_output")
    return text


async def run_external(
    db: DatabasePool,
    runner: External,
    prompt: str,
    simple: bool,
    assignment: str,
    cancel: Cancellation,
) -> str:
    if os.name not in {"posix", "nt"}:
        raise ControlError("external_isolation_unavailable")
    if cancel.is_set() or not await asyncio.to_thread(external_allowed, db):
        raise ControlError("external_forbidden")
    try:
        import acp

        with (
            tempfile.TemporaryDirectory(prefix="oteam-text-") as folder,
            contextlib.closing(WindowsJob())
            if os.name == "nt"
            else contextlib.nullcontext() as job_group,
        ):
            root = Path(folder).resolve()
            cwd = root / "empty"
            cwd.mkdir()
            argv, env = await asyncio.to_thread(launch, runner, root)
            proc = await asyncio.create_subprocess_exec(
                *argv,
                env=env,
                cwd=cwd,
                start_new_session=job_group is None,
                creationflags=job_group.flags if job_group else 0,
                limit=1 << 20,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            conn = None
            try:
                if job_group:
                    try:
                        job_group.attach(proc.pid)
                    except Exception as exc:
                        proc.kill()
                        raise ControlError("external_isolation_unavailable") from exc
                state_dir = (
                    root / "state" if runner == "antigravity" and cancel.workspace_mcp_url else None
                )
                client = TextClient(runner=runner, state_dir=state_dir)
                conn = acp.connect_to_agent(cast(Any, client), proc.stdin, proc.stdout)
                loop = asyncio.get_running_loop()
                job = asyncio.create_task(
                    exchange(db, runner, cwd, conn, client, prompt, simple, assignment, cancel)
                )

                def interrupt() -> None:
                    loop.call_soon_threadsafe(job.cancel)

                unbind = cancel.bind(interrupt)
                try:
                    async with asyncio.timeout(1200 if cancel.workspace_mcp_url else 120):
                        return await job
                finally:
                    unbind()
            finally:
                try:
                    if job_group:
                        await job_group.finish(proc)
                    else:
                        await terminate(proc)
                finally:
                    if conn:
                        with contextlib.suppress(Exception):
                            async with asyncio.timeout(0.5):
                                await conn.close()
    except ControlError:
        raise
    except TimeoutError:
        raise ControlError("external_timeout") from None
    except (ImportError, FileNotFoundError):
        raise ControlError("external_unavailable") from None
    except Exception as exc:
        raise ControlError(failure_code(str(exc))) from None
