"""tests/unit/text_assist/test_service.py"""

from __future__ import annotations

import threading
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.text_assist import ASSIST_KINDS, run_text_assist


def _models(result: str = "polished") -> Any:
    access = MagicMock()
    access.model_ref = "openai/gpt-4o-mini"
    access.ainvoke_text = AsyncMock(return_value=result)
    models = MagicMock()
    models.get.return_value = access
    return models


@pytest.mark.asyncio
async def test_chat_prompt_requires_text() -> None:
    models = _models()
    with pytest.raises(OctopError) as exc:
        await run_text_assist(models=models, kind="chat.prompt", text="  ")
    assert exc.value.code == ErrorCode.SLASH_BAD_ARGS
    models.get.assert_not_called()


@pytest.mark.asyncio
async def test_form_kind_requires_name() -> None:
    models = _models()
    with pytest.raises(OctopError) as exc:
        await run_text_assist(
            models=models,
            kind="expert.description",
            text="",
            context={},
        )
    assert exc.value.code == ErrorCode.SLASH_BAD_ARGS
    models.get.assert_not_called()


@pytest.mark.asyncio
async def test_unknown_kind_rejected() -> None:
    models = _models()
    with pytest.raises(OctopError) as exc:
        await run_text_assist(models=models, kind="nope.kind", text="x")  # type: ignore[arg-type]
    assert exc.value.code == ErrorCode.SLASH_BAD_ARGS
    models.get.assert_not_called()


@pytest.mark.asyncio
async def test_thread_title_model_setup_runs_off_the_event_loop() -> None:
    models = _models("Short title")
    loop_thread = threading.get_ident()

    def build_model(_ref: str | None) -> Any:
        assert threading.get_ident() != loop_thread
        return models.get.return_value

    models.get.side_effect = build_model
    result = await run_text_assist(models=models, kind="chat.thread_title", text="First message")
    assert result == "Short title"


@pytest.mark.asyncio
async def test_generate_from_name_uses_auto_model() -> None:
    models = _models("A concise expert description.")

    out = await run_text_assist(
        models=models,
        kind="expert.description",
        text="",
        context={"name": "产品顾问"},
        locale="zh",
    )
    assert out == "A concise expert description."
    models.get.assert_called_once_with(None)
    prompt = models.get.return_value.ainvoke_text.await_args.args[0]
    assert "产品顾问" in prompt


@pytest.mark.asyncio
async def test_explicit_model_forwarded() -> None:
    models = _models()

    out = await run_text_assist(
        models=models,
        kind="chat.prompt",
        text="help me write a plan",
        default_model="openai/gpt-4o",
    )
    assert out == "polished"
    models.get.assert_called_once_with("openai/gpt-4o")


def test_assist_kinds_cover_p0() -> None:
    assert "chat.prompt" in ASSIST_KINDS
    assert "chat.thread_title" in ASSIST_KINDS
    assert "expert.description" in ASSIST_KINDS
    assert "knowledge_base.description" in ASSIST_KINDS
    assert "connector.description" in ASSIST_KINDS
    assert "bridge.notes" in ASSIST_KINDS
    assert "user_group.description" in ASSIST_KINDS
    assert "user_role.description" in ASSIST_KINDS
    assert "skill.description" in ASSIST_KINDS
    assert "skill.label_zh" in ASSIST_KINDS
    assert "skill.body" in ASSIST_KINDS


@pytest.mark.asyncio
@pytest.mark.parametrize("locale", ["zh", "en"])
async def test_completion_returns_only_exact_continuation_with_bounded_context(locale: str) -> None:
    models = _models("<think>private</think>Review the draft")
    result = await run_text_assist(
        models=models,
        kind="chat.completion",
        text="Review",
        locale=locale,
        context={"recent": "discard" + "a" * 1600 + "latest", "name": "unrelated"},
    )
    assert result == " the draft"
    call = models.get.return_value.ainvoke_text.await_args
    prompt = call.args[0]
    assert "latest" in prompt and "Review" in prompt
    assert "discard" not in prompt and "unrelated" not in prompt
    assert call.kwargs["timeout_s"] <= 6


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "output", ["", "Here is an answer", "请检查", "请检查第一行\n第二行", "请检查" + "长" * 100]
)
async def test_completion_discards_rewrites_and_long_answers(output: str) -> None:
    assert (
        await run_text_assist(models=_models(output), kind="chat.completion", text="请检查") == ""
    )
