"""One-shot LLM text assist (polish / generate) for dashboard forms and chat."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Literal, get_args

from octop.i18n import tr
from octop.infra.agents.settings.execution_engine_catalog import ExternalAgentId
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.llm_text import strip_thinking
from octop.infra.utils.locale import Locale, normalize_locale

logger = logging.getLogger(__name__)

AssistKind = Literal[
    "chat.completion",
    "chat.prompt",
    "chat.thread_title",
    "expert.description",
    "expert.welcome_message",
    "team.description",
    "team.welcome_message",
    "skill_package.description",
    "skill.description",
    "skill.label_zh",
    "skill.label_en",
    "skill.summary_zh",
    "skill.summary_en",
    "skill.body",
    "knowledge_base.description",
    "connector.description",
    "bridge.notes",
    "user_group.description",
    "user_role.description",
]

ASSIST_KINDS: frozenset[str] = frozenset(get_args(AssistKind))
_TEXT_KINDS: frozenset[str] = frozenset({"chat.completion", "chat.prompt", "chat.thread_title"})
_FORM_KINDS: frozenset[str] = ASSIST_KINDS - _TEXT_KINDS
_TIMEOUT_SECONDS = 30.0


def require_host_models(server: Any) -> Any:
    """Return the process-level model factory, or raise when runtime is down."""
    runtime = getattr(server, "app_runtime", None)
    registry = getattr(runtime, "agent_registry", None)
    models = getattr(registry, "host_models", None)
    if models is None:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "runtime unavailable")
    return models


def _context_name(context: dict[str, Any] | None) -> str:
    if not context:
        return ""
    raw = context.get("name")
    if raw is None:
        return ""
    return str(raw).strip()


def _prompt_pair(
    *,
    kind: str,
    text: str,
    name: str,
    locale: Locale,
    recent: str = "",
) -> tuple[str, str]:
    system = tr(f"text_assist.kinds.{kind}.system", locale)
    if kind == "chat.completion":
        user = tr("text_assist.kinds.chat.completion.user", locale, recent=recent, text=text)
    elif kind in _TEXT_KINDS:
        user = tr(f"text_assist.kinds.{kind}.user", locale, text=text)
    elif text:
        user = tr(
            f"text_assist.kinds.{kind}.user_polish",
            locale,
            name=name,
            text=text,
        )
    else:
        user = tr(f"text_assist.kinds.{kind}.user_generate", locale, name=name)
    return system, user


async def polish_external_prompt(db: Any, runner: ExternalAgentId, text: str, locale: str) -> str:
    """One explicit edit in a throwaway text-only session with no workspace access."""
    from octop.infra.organization.execution import Cancellation
    from octop.infra.organization.personal_acp import run_external
    from octop.infra.run_control import ControlError

    if not text.strip():
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, "text is required")
    system, user = _prompt_pair(
        kind="chat.prompt", text=text.strip(), name="", locale=normalize_locale(locale)
    )

    def record(binding: Any) -> None:
        logger.info("Prompt polish runner=%s model=%s", binding.runner, binding.model)

    try:
        async with asyncio.timeout(_TIMEOUT_SECONDS):
            result = await run_external(
                db, runner, f"{system}\n\n{user}", True, "chat.prompt", Cancellation(record)
            )
    except (ControlError, TimeoutError) as exc:
        raise OctopError.localized(ErrorCode.EXTERNAL_AGENT_UNAVAILABLE, locale=locale) from exc
    polished = strip_thinking(result).strip()
    if not polished:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "model returned empty text assist result")
    return polished


async def run_text_assist(
    *,
    models: Any,
    kind: str,
    text: str = "",
    context: dict[str, Any] | None = None,
    locale: str | Locale = "en",
    default_model: str | None = None,
) -> str:
    """Polish or generate short copy for a known assist kind.

    Chat kinds require non-empty ``text``. Completions return only the new suffix.
    Form kinds require ``context.name``; ``text`` may be empty to generate
    from the name.
    ``default_model`` is forwarded to harness: omit it or pass ``auto`` and
    ``ChatModelFactory.get_for`` selects the model.
    """
    if kind not in ASSIST_KINDS:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unknown assist kind: {kind}")

    draft = (text or "").strip()
    name = _context_name(context)
    loc = normalize_locale(str(locale))

    if kind in _TEXT_KINDS:
        if not draft:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "text is required")
    elif kind in _FORM_KINDS:
        if not name:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "context.name is required")
    else:
        raise OctopError(ErrorCode.SLASH_BAD_ARGS, f"unknown assist kind: {kind}")

    # First use builds the provider's HTTP clients and loads TLS certificates.
    access = await asyncio.to_thread(models.get, default_model)
    completion = kind == "chat.completion"
    timeout = 6.0 if completion else _TIMEOUT_SECONDS
    recent = (context or {}).get("recent")
    if completion:
        draft = text[-400:].lstrip()
    system, user = _prompt_pair(
        kind=kind,
        text=draft,
        name=name,
        locale=loc,
        recent=recent[-1600:] if isinstance(recent, str) else "",
    )
    model_ref = getattr(access, "model_ref", "")
    try:
        result = await asyncio.wait_for(
            access.ainvoke_text(user, system=system, timeout_s=timeout),
            timeout=timeout,
        )
    except TimeoutError:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "text assist timed out") from None
    except Exception:
        logger.exception("text assist failed kind=%s model=%s", kind, model_ref)
        raise OctopError(ErrorCode.INTERNAL_ERROR, "text assist failed") from None

    polished = strip_thinking(result or "").strip()
    if completion:
        # A rewrite or answer cannot safely be appended to the user's draft.
        if not draft or not polished.startswith(draft):
            return ""
        suffix = polished[len(draft) :]
        return suffix if len(suffix) <= 80 and suffix.isprintable() else ""
    if not polished:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "model returned empty text assist result")
    return polished


__all__ = ["ASSIST_KINDS", "AssistKind", "require_host_models", "run_text_assist"]
