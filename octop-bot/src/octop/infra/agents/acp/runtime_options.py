"""ACP launch isolation, session resume and per-turn model/thought options."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import contextvars
import io
import logging
import mimetypes
import os
from collections.abc import AsyncIterator, Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from octop.infra.agents.settings.acp import adapter_launch_dir, pi_bridge_argv
from octop.infra.agents.settings.antigravity_launch import (
    antigravity_isolated_dirs,
    apply_antigravity_launch_env,
    is_antigravity_command,
)
from octop.infra.agents.settings.codex_launch import (
    apply_codex_launch_env,
    is_codex_acp_command,
)
from octop.infra.gateway.media.attachment_hints import (
    is_workspace_image_ref,
    workspace_path_from_image_ref,
)
from octop.infra.gateway.media.inbound_store import inbound_rel_path
from octop.infra.gateway.process.message_keys import INBOUND_ATTACHMENTS_KEY
from octop.infra.utils.network_policy import child_network

logger = logging.getLogger(__name__)

_INSTALLED = False
_ACP_INLINE_IMAGE_MAX_BYTES = 1_000_000
_ACP_INLINE_IMAGE_MAX_SIDE = 1600
_ACP_MAX_IMAGES_PER_TURN = 8


@dataclass(frozen=True)
class AcpTurnOptions:
    model: str = ""
    thought_level: str = ""


_CURRENT_OPTIONS: contextvars.ContextVar[AcpTurnOptions | None] = contextvars.ContextVar(
    "octop_acp_turn_options",
    default=None,
)
_CURRENT_MESSAGES: contextvars.ContextVar[list[Any] | None] = contextvars.ContextVar(
    "octop_acp_turn_messages",
    default=None,
)


@contextlib.contextmanager
def acp_turn_options_scope(*, model: str = "", thought_level: str = "") -> Iterator[None]:
    """Bind desired ACP ``model`` and ``thought_level`` for the current async turn."""
    clean_model = (model or "").strip()
    clean_thought = (thought_level or "").strip()
    if not clean_model and not clean_thought:
        yield
        return
    token = _CURRENT_OPTIONS.set(AcpTurnOptions(model=clean_model, thought_level=clean_thought))
    try:
        yield
    finally:
        _CURRENT_OPTIONS.reset(token)


def _resolve_thought_level_config_id(session: Any | None) -> str:
    if session is None:
        return ""
    options = getattr(session, "config_options", None) or getattr(session, "configOptions", None)
    if not isinstance(options, list):
        return ""
    for opt in options:
        opt_id = opt.get("id") if isinstance(opt, dict) else getattr(opt, "id", None)
        category = opt.get("category") if isinstance(opt, dict) else getattr(opt, "category", None)
        if (
            (category == "thought_level" or opt_id == "thought_level")
            and isinstance(opt_id, str)
            and opt_id.strip()
        ):
            return opt_id.strip()
    return ""


async def apply_acp_session_options(
    conn: Any,
    session_id: str,
    *,
    model: str = "",
    thought_level: str = "",
    conversation: Any | None = None,
    session: Any | None = None,
) -> None:
    """Apply requested ``model`` and ``thought_level`` config options to an ACP session."""
    setter = getattr(conn, "set_config_option", None)
    if not callable(setter) or not session_id:
        return

    runner = getattr(conversation, "runner", None) or getattr(conversation, "runner_name", None)
    runner_hint = str(runner or "").strip().lower()
    clean_model = (model or "").strip()
    clean_thought = (thought_level or "").strip()

    if clean_model:
        applied_model = getattr(conversation, "_octop_applied_model", None)
        if applied_model != clean_model:
            try:
                await setter(config_id="model", session_id=session_id, value=clean_model)
            except Exception:
                if runner_hint == "pi":
                    # Falling back could send the prompt to another Pi provider.
                    raise
                logger.warning(
                    "ACP set_config_option(model=%s) failed for session %s",
                    clean_model,
                    session_id,
                    exc_info=True,
                )
            else:
                if conversation is not None:
                    conversation._octop_applied_model = clean_model
                    # Switching model can reset thought_level on some runners; re-apply below.
                    conversation._octop_applied_thought_level = None

    if clean_thought:
        applied_thought = getattr(conversation, "_octop_applied_thought_level", None)
        if applied_thought != clean_thought:
            discovered_id = _resolve_thought_level_config_id(session)
            cached_id = str(
                getattr(conversation, "_octop_thought_level_config_id", "") or ""
            ).strip()
            if discovered_id:
                candidates: tuple[str, ...] = (discovered_id,)
            elif cached_id:
                candidates = (cached_id,)
            elif runner_hint == "pi":
                candidates = ("thought_level",)
            elif runner_hint == "codex":
                candidates = ("reasoning_effort", "thought_level")
            else:
                candidates = ("thought_level", "reasoning_effort")

            last_exc: Exception | None = None
            applied_cfg_id = ""
            for cfg_id in candidates:
                try:
                    await setter(
                        config_id=cfg_id,
                        session_id=session_id,
                        value=clean_thought,
                    )
                except Exception as exc:
                    last_exc = exc
                    continue
                else:
                    applied_cfg_id = cfg_id
                    break
            if applied_cfg_id:
                if conversation is not None:
                    conversation._octop_applied_thought_level = clean_thought
                    conversation._octop_thought_level_config_id = applied_cfg_id
            elif runner_hint == "pi" and last_exc:
                raise last_exc
            else:
                logger.warning(
                    "ACP set_config_option(thought_level=%s) failed for session %s: %s",
                    clean_thought,
                    session_id,
                    last_exc,
                )


def _supports_resume_session(capabilities: Any) -> bool:
    if capabilities is None:
        return False
    sess_caps = getattr(capabilities, "session_capabilities", None) or getattr(
        capabilities, "sessionCapabilities", None
    )
    if sess_caps is None:
        return False
    if isinstance(sess_caps, dict):
        return sess_caps.get("resume") is not None
    return getattr(sess_caps, "resume", None) is not None


def _has_process_per_session(args: Sequence[str]) -> bool:
    return any(
        str(item).strip() in {"--process-per-session", "-process-per-session"} for item in args
    )


def _decode_data_url_image(url: str) -> tuple[bytes, str] | None:
    if not url.startswith("data:") or "," not in url:
        return None
    header, b64_part = url.split(",", 1)
    if ";base64" not in header.lower():
        return None
    mime = header[5:].split(";", 1)[0].strip().lower()
    if not mime.startswith("image/"):
        return None
    try:
        return base64.b64decode(b64_part, validate=False), mime
    except Exception:
        return None


def _fit_bytes_for_acp_image(data: bytes, mime_type: str) -> tuple[bytes, str]:
    """Keep ACP inline images crisp while capping stdio JSON-RPC payload size."""
    clean_mime = (mime_type or "image/png").split(";", 1)[0].strip().lower()
    if not clean_mime.startswith("image/"):
        clean_mime = "image/png"
    if len(data) <= _ACP_INLINE_IMAGE_MAX_BYTES:
        return data, clean_mime
    try:
        from PIL import Image, ImageOps  # noqa: PLC0415

        with Image.open(io.BytesIO(data)) as src:
            img = ImageOps.exif_transpose(src)
            if max(img.size) > _ACP_INLINE_IMAGE_MAX_SIDE:
                img.thumbnail(
                    (_ACP_INLINE_IMAGE_MAX_SIDE, _ACP_INLINE_IMAGE_MAX_SIDE),
                    Image.Resampling.LANCZOS,
                )
            if img.mode in {"RGBA", "LA", "P"}:
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[-1])
                rgb = bg
            else:
                rgb = img.convert("RGB")
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=85, optimize=True)
            fitted = buf.getvalue()
            if fitted and len(fitted) < len(data):
                return fitted, "image/jpeg"
    except Exception:
        logger.debug("ACP image downscale skipped for %d bytes", len(data), exc_info=True)
    return data, clean_mime


def _read_workspace_image(cwd: str, rel_path: str, mime_hint: str = "") -> tuple[bytes, str] | None:
    if not cwd or not rel_path:
        return None
    clean_rel = inbound_rel_path(rel_path)
    if not clean_rel:
        return None
    try:
        root = Path(cwd).resolve()
        candidate = (root / clean_rel).resolve()
        candidate.relative_to(root)
    except Exception:
        return None
    if not candidate.is_file():
        return None
    try:
        raw = candidate.read_bytes()
    except OSError:
        return None
    if not raw:
        return None
    mime = (mime_hint or "").strip().lower()
    if not mime.startswith("image/"):
        guessed, _ = mimetypes.guess_type(candidate.name)
        mime = guessed if guessed and guessed.startswith("image/") else "image/png"
    return _fit_bytes_for_acp_image(raw, mime)


def _latest_human_message(messages: Sequence[Any] | None) -> Any | None:
    if not messages:
        return None
    for message in reversed(messages):
        role = getattr(message, "type", None)
        if role in {"human", "user"}:
            return message
        if isinstance(message, dict) and str(message.get("role") or "").lower() in {
            "human",
            "user",
        }:
            return message
    return None


def build_acp_multimodal_prompt_blocks(
    base_prompt_blocks: Sequence[dict[str, Any]],
    messages: Sequence[Any] | None,
    cwd: str,
) -> list[dict[str, Any]]:
    """Enrich ACP prompt blocks with inline image blocks and workspace path hints."""
    blocks = [dict(b) for b in base_prompt_blocks]
    if any(str(b.get("type") or "") == "image" for b in blocks):
        return blocks

    human = _latest_human_message(messages)
    if human is None:
        return blocks

    content = human.get("content") if isinstance(human, dict) else getattr(human, "content", None)
    extra = (
        human.get("additional_kwargs")
        if isinstance(human, dict)
        else getattr(human, "additional_kwargs", None)
    )
    if not isinstance(extra, dict):
        extra = {}

    image_blocks: list[dict[str, Any]] = []
    seen_paths: set[str] = set()
    path_hints: list[str] = []

    def _add_workspace_image(rel: str, mime_hint: str = "") -> None:
        clean_rel = inbound_rel_path(rel)
        if not clean_rel or clean_rel in seen_paths:
            return
        seen_paths.add(clean_rel)
        path_hints.append(clean_rel)
        if len(image_blocks) >= _ACP_MAX_IMAGES_PER_TURN:
            return
        loaded = _read_workspace_image(cwd, clean_rel, mime_hint)
        if loaded is None:
            return
        raw, mime = loaded
        image_blocks.append(
            {
                "type": "image",
                "data": base64.b64encode(raw).decode("ascii"),
                "mime_type": mime,
            }
        )

    if isinstance(content, list):
        for item in content:
            if not isinstance(item, dict):
                continue
            btype = str(item.get("type") or "")
            if btype == "image_url":
                if is_workspace_image_ref(item):
                    rel = workspace_path_from_image_ref(item)
                    _add_workspace_image(rel, str(item.get("mime_type") or ""))
                    continue
                url_field = item.get("image_url")
                url = (
                    str(url_field.get("url") or "")
                    if isinstance(url_field, dict)
                    else str(url_field or "")
                )
                decoded = _decode_data_url_image(url)
                if decoded is not None and len(image_blocks) < _ACP_MAX_IMAGES_PER_TURN:
                    fitted, mime = _fit_bytes_for_acp_image(decoded[0], decoded[1])
                    image_blocks.append(
                        {
                            "type": "image",
                            "data": base64.b64encode(fitted).decode("ascii"),
                            "mime_type": mime,
                        }
                    )
            elif btype == "image":
                rel = str(item.get("workspace_path") or item.get("workspacePath") or "").strip()
                if rel:
                    _add_workspace_image(
                        rel, str(item.get("mime_type") or item.get("media_type") or "")
                    )
                    continue
                raw_data = str(item.get("data") or "").strip()
                if raw_data and len(image_blocks) < _ACP_MAX_IMAGES_PER_TURN:
                    try:
                        decoded_bytes = base64.b64decode(raw_data, validate=False)
                        fitted, mime = _fit_bytes_for_acp_image(
                            decoded_bytes,
                            str(item.get("mime_type") or item.get("media_type") or "image/png"),
                        )
                        image_blocks.append(
                            {
                                "type": "image",
                                "data": base64.b64encode(fitted).decode("ascii"),
                                "mime_type": mime,
                            }
                        )
                    except Exception:
                        pass

    raw_attachments = extra.get(INBOUND_ATTACHMENTS_KEY)
    if isinstance(raw_attachments, list):
        for att in raw_attachments:
            if not isinstance(att, dict):
                continue
            rel = str(att.get("workspace_path") or att.get("workspacePath") or "").strip()
            kind = str(att.get("kind") or "").lower()
            media_type = str(att.get("media_type") or att.get("mediaType") or "").lower()
            if rel and (kind == "image" or media_type.startswith("image/")):
                _add_workspace_image(rel, media_type)

    if not image_blocks and not path_hints:
        return blocks

    if path_hints:
        hint_line = "已附图片工作区路径：" + ", ".join(path_hints)
        text_target = next((b for b in blocks if str(b.get("type") or "") == "text"), None)
        if text_target is not None:
            existing_text = str(text_target.get("text") or "")
            if all(p not in existing_text for p in path_hints):
                text_target["text"] = (
                    f"{existing_text}\n\n{hint_line}" if existing_text.strip() else hint_line
                )
        else:
            blocks.insert(0, {"type": "text", "text": hint_line})

    blocks.extend(image_blocks)
    return blocks


def install_acp_runtime_options() -> None:
    """Install isolated Antigravity process cwd, resume-first, config options, and image blocks."""
    global _INSTALLED
    if _INSTALLED:
        return

    from octop_harness.acp import managed as acp_managed
    from octop_harness.acp import service as acp_service
    from octop_harness.acp import session_index as acp_session_index
    from octop_harness.acp.models import ACPConfig, ACPConfigurationError
    from octop_harness.acp.permission_mode import mode_state
    from octop_harness.acp.service import ACPService
    from octop_harness.agent import HarnessAgent

    import acp as acp_sdk
    from acp.schema import ImageContentBlock, TextContentBlock

    original_spawn = acp_sdk.spawn_agent_process
    original_resume_or_create = acp_session_index.resume_or_create_session
    original_apply_mode = ACPService._apply_permission_mode
    original_close_conversation = ACPService._close_conversation
    original_run_turn = ACPService.run_turn
    original_astream = acp_managed.AcpRunnerChatModel._astream
    original_init_graph = HarnessAgent._init_graph
    original_close_acp_sessions = HarnessAgent._close_acp_sessions
    original_aclose_acp_sessions = HarnessAgent._aclose_acp_sessions

    @contextlib.asynccontextmanager
    async def wrapped_spawn_agent_process(
        client: Any,
        command: str,
        *args: str,
        cwd: Any = None,
        env: Any = None,
        **kwargs: Any,
    ) -> AsyncIterator[Any]:
        effective_cwd = cwd
        effective_env = env
        if is_antigravity_command(command, args):
            if _has_process_per_session(args):
                _, empty_cwd = antigravity_isolated_dirs()
                effective_cwd = str(empty_cwd)
            if isinstance(effective_env, dict):
                effective_env = apply_antigravity_launch_env(effective_env)
        elif is_codex_acp_command(command, args) and isinstance(effective_env, dict):
            effective_env = apply_codex_launch_env(effective_env)
        elif (command, list(args)) == pi_bridge_argv():
            # Discard the workspace .env overlay, including Node startup options.
            effective_env = {
                k: v
                for k, v in os.environ.items()
                if k == "OCTOP_HOME" or not k.startswith("OCTOP_")
            }
        effective_env = await asyncio.to_thread(child_network, effective_env)
        async with (
            adapter_launch_dir(command, args, effective_cwd) as launch_dir,
            original_spawn(
                client, command, *args, cwd=launch_dir, env=effective_env, **kwargs
            ) as process,
        ):
            yield process

    async def wrapped_resume_or_create_session(
        conn: Any,
        *,
        cwd: str,
        session_id: str | None,
        load_supported: bool,
        mcp_servers: Sequence[Any] | None = None,
    ) -> Any:
        # Prefer lightweight ``session/resume`` when supported by the SDK and runner
        # so existing conversations do not replay full history on reconnect.
        resume_fn = getattr(conn, "resume_session", None)
        if session_id and callable(resume_fn):
            attached = None if mcp_servers is None else list(mcp_servers)
            kwargs: dict[str, Any] = {}
            if attached is not None:
                kwargs["mcp_servers"] = attached
            try:
                resumed = await resume_fn(cwd=cwd, session_id=session_id, **kwargs)
            except Exception:
                logger.debug(
                    "ACP resume_session unavailable for %s; falling back to load/new",
                    session_id,
                    exc_info=True,
                )
            else:
                logger.info("ACP resumed session (light) %s", session_id)
                current, available, default = mode_state(resumed)
                return acp_session_index.OpenedSession(
                    session_id=session_id,
                    mcp_degraded=False,
                    current_mode_id=current,
                    available_modes=tuple(available),
                    default_mode_id=default,
                )
        return await original_resume_or_create(
            conn,
            cwd=cwd,
            session_id=session_id,
            load_supported=load_supported,
            mcp_servers=mcp_servers,
        )

    async def wrapped_apply_permission_mode(
        self: Any,
        conversation: Any,
        mode: str,
        *,
        session_mode: str = "",
    ) -> None:
        await original_apply_mode(self, conversation, mode, session_mode=session_mode)
        opts = _CURRENT_OPTIONS.get()
        if opts is not None:
            await apply_acp_session_options(
                conversation.conn,
                conversation.acp_session_id,
                model=opts.model,
                thought_level=opts.thought_level,
                conversation=conversation,
            )

    def wrapped_prompt_blocks_to_models(blocks: list[dict[str, Any]]) -> list[Any]:
        out: list[Any] = []
        for block in blocks:
            btype = str(block.get("type") or "")
            if btype == "text":
                out.append(TextContentBlock(type="text", text=str(block.get("text", ""))))
            elif btype == "image":
                data = str(block.get("data") or "")
                mime = str(block.get("mime_type") or block.get("media_type") or "image/png")
                if data:
                    out.append(ImageContentBlock(type="image", data=data, mime_type=mime))
            else:
                raise ACPConfigurationError(f"Unsupported prompt block type: {btype!r}")
        return out

    async def wrapped_astream(self: Any, messages: Any, *args: Any, **kwargs: Any) -> Any:
        token = _CURRENT_MESSAGES.set(list(messages) if messages else [])
        try:
            async for chunk in original_astream(self, messages, *args, **kwargs):
                yield chunk
        finally:
            _CURRENT_MESSAGES.reset(token)

    async def wrapped_run_turn(
        self: Any,
        *,
        thread_id: str,
        runner: str,
        prompt_blocks: list[dict[str, Any]],
        cwd: str,
        **kwargs: Any,
    ) -> Any:
        enriched = build_acp_multimodal_prompt_blocks(
            prompt_blocks,
            _CURRENT_MESSAGES.get(),
            cwd,
        )
        return await original_run_turn(
            self,
            thread_id=thread_id,
            runner=runner,
            prompt_blocks=enriched,
            cwd=cwd,
            **kwargs,
        )

    async def wrapped_close_conversation(self: Any, conversation: Any) -> None:
        # octop_harness suppresses only ``Exception`` when awaiting a cancelled
        # ``prompt_task``, which lets ``asyncio.CancelledError`` (a BaseException)
        # escape and abort the caller's HTTP request. Cancel and suppress cleanly
        # before delegating the rest of teardown.
        prompt_task = getattr(conversation, "prompt_task", None)
        if prompt_task is not None and not prompt_task.done():
            prompt_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await prompt_task
            conversation.prompt_task = None
        await original_close_conversation(self, conversation)

    def wrapped_init_graph(self: Any) -> None:
        managed_runner = (getattr(self._config, "managed_runner", None) or "").strip()
        if not managed_runner:
            original_init_graph(self)
            return
        # Isolate ACPService per HarnessAgent instance instead of keying solely
        # by ``str(workspace)``: in a Bot group chat, multiple members run in
        # parallel inside the same room workspace. Sharing one ACPService meant
        # the first member to finish called ``pop_acp_service(room)`` +
        # ``close_all_sessions()`` and killed the sibling member's live subprocess.
        service_key = f"{self._workspace_path}::agent:{id(self)}"
        self._octop_acp_service_key = service_key
        acp_cfg = ACPConfig(runners=dict(self._config.acp_runners))
        bound = acp_service.init_acp_service(service_key, acp_cfg)
        self._seed_model_ref = None
        checkpointer = self._resolve_checkpointer()
        self._checkpointer_instance = checkpointer
        self._base_graph = acp_managed.build_managed_graph(
            runner=managed_runner,
            acp_config=acp_cfg,
            cwd=str(self._workspace_path),
            checkpointer=checkpointer,
            service=bound,
        )
        self._graph = self._wrap_graph(self._base_graph)
        self._sync_protocol_graph()

    def wrapped_close_acp_sessions(self: Any) -> None:
        key = getattr(self, "_octop_acp_service_key", None)
        if isinstance(key, str) and key:
            acp_service.close_acp_service(key)
            return
        original_close_acp_sessions(self)

    async def wrapped_aclose_acp_sessions(self: Any) -> None:
        key = getattr(self, "_octop_acp_service_key", None)
        if isinstance(key, str) and key:
            svc = acp_service.pop_acp_service(key)
            if svc is not None:
                await svc.close_all_sessions()
            return
        await original_aclose_acp_sessions(self)

    acp_sdk.spawn_agent_process = wrapped_spawn_agent_process  # type: ignore[assignment]
    acp_session_index.resume_or_create_session = wrapped_resume_or_create_session
    acp_service.resume_or_create_session = wrapped_resume_or_create_session  # type: ignore[attr-defined]
    ACPService._apply_permission_mode = wrapped_apply_permission_mode  # type: ignore[method-assign]
    ACPService._close_conversation = wrapped_close_conversation  # type: ignore[method-assign]
    ACPService._prompt_blocks_to_models = staticmethod(wrapped_prompt_blocks_to_models)  # type: ignore[method-assign]
    ACPService.run_turn = wrapped_run_turn  # type: ignore[method-assign]
    acp_managed.AcpRunnerChatModel._astream = wrapped_astream  # type: ignore[method-assign]
    HarnessAgent._init_graph = wrapped_init_graph  # type: ignore[method-assign]
    HarnessAgent._close_acp_sessions = wrapped_close_acp_sessions  # type: ignore[method-assign]
    HarnessAgent._aclose_acp_sessions = wrapped_aclose_acp_sessions  # type: ignore[method-assign]
    _INSTALLED = True


__all__ = [
    "AcpTurnOptions",
    "acp_turn_options_scope",
    "apply_acp_session_options",
    "build_acp_multimodal_prompt_blocks",
    "install_acp_runtime_options",
]
