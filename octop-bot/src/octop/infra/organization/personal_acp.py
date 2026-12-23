"""Isolated, one-turn ACP sessions for private text work. No project tools or approvals."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

from octop.infra.agents.settings import execution_engine as engines
from octop.infra.agents.settings.execution_engine_catalog import (
    classify_account_error,
    extract_session_catalog,
)
from octop.infra.bot_groups.ai_team_domain.external_stage_policy import (
    READONLY_SESSION_MODE,
    build_safe_stage_env,
)
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.run_control import ControlError
from octop.infra.run_control.contracts import ExecutionBinding
from octop.infra.utils.posix_compat import killpg, sigkill

from .personal_routing import External, external_allowed, select_model
from .windows_job import WindowsJob

if TYPE_CHECKING:
    from .execution import Cancellation


class TextClient:
    def __init__(self) -> None:
        self.session_id = ""
        self.text = ""
        self.error = ""
        self.turn: asyncio.Task[Any] | None = None

    def on_connect(self, conn: Any) -> None:
        pass

    def refuse(self, error: str) -> None:
        self.error = error
        if self.turn:
            self.turn.cancel()

    async def request_permission(self, *args: Any, **kwargs: Any) -> Any:
        from acp.schema import DeniedOutcome, RequestPermissionResponse

        self.refuse("external_tool_blocked")
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))

    async def session_update(self, session_id: str, update: Any, **kwargs: Any) -> None:
        from acp.schema import AgentMessageChunk, TextContentBlock, ToolCallProgress, ToolCallStart

        if isinstance(update, (ToolCallStart, ToolCallProgress)) or getattr(
            update, "tool_call_id", None
        ):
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
    from acp.schema import ClientCapabilities, Implementation, TextContentBlock

    await conn.initialize(
        protocol_version=acp.PROTOCOL_VERSION,
        client_capabilities=ClientCapabilities(),
        client_info=Implementation(name="oteam", version="1.0"),
    )
    session = await conn.new_session(cwd=str(cwd), mcp_servers=[])
    sid = client.session_id = session.session_id
    engine = await asyncio.to_thread(engines.get_execution_engine, SettingsRepo(db))
    active = engine.is_external and engine.runner == runner
    model, effort = await configure(
        conn,
        session,
        runner,
        simple,
        selected=engine.model if active else "",
        thought=engine.thought_level if active else "",
    )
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
    if cancel.is_set() or client.error:
        raise ControlError(client.error or "stale")
    client.turn = asyncio.create_task(
        conn.prompt(session_id=sid, prompt=[TextContentBlock(type="text", text=prompt)])
    )
    try:
        response = await client.turn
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
                client = TextClient()
                conn = acp.connect_to_agent(cast(Any, client), proc.stdin, proc.stdout)
                loop = asyncio.get_running_loop()
                job = asyncio.create_task(
                    exchange(db, runner, cwd, conn, client, prompt, simple, assignment, cancel)
                )

                def interrupt() -> None:
                    loop.call_soon_threadsafe(job.cancel)

                unbind = cancel.bind(interrupt)
                try:
                    async with asyncio.timeout(120):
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
