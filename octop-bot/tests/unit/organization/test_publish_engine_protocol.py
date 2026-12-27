"""An adapter diagnostic must not become part of a text result or review payload."""

import asyncio

import pytest
from acp.schema import AgentMessageChunk, TextContentBlock

from octop.infra.errors import OctopError
from octop.infra.organization.personal_acp import TextClient
from octop.infra.remote_access.adapter import control_errors
from octop.infra.run_control import ControlError

NOTE = "Warning: Model metadata for \x60gpt-5.4\x60 not found. Defaulting to fallback metadata; this can degrade performance and cause issues.\n\n"


@pytest.mark.parametrize("prefix", [NOTE, "Warning: unsupported model", NOTE + "busy"])
async def test_codex_leading_metadata_notice_is_not_model_output(prefix):
    client = TextClient(runner="codex")
    client.session_id = "fixture"
    client.turn = asyncio.current_task()
    for chunk in (prefix, "OK"):
        await client.session_update(
            "fixture",
            AgentMessageChunk(
                session_update="agent_message_chunk",
                content=TextContentBlock(type="text", text=chunk),
            ),
        )
    assert client.text == ("OK" if prefix == NOTE else prefix + "OK")


@pytest.mark.parametrize(
    ("reason", "code"),
    [
        ("model_unavailable", "TASK_MODEL_UNAVAILABLE"),
        ("external_auth_required", "EXTERNAL_AGENT_AUTH_REQUIRED"),
        ("uncontrolled_engine", "EXTERNAL_AGENT_UNAVAILABLE"),
    ],
)
def test_publish_refusal_reports_the_engine_not_a_busy_chat(reason, code):
    with pytest.raises(OctopError) as error, control_errors():
        raise ControlError(reason)
    assert error.value.code.value == code
    assert error.value.details["reason"] == reason
    assert "删除" not in error.value.localized_message("zh")


def test_private_chat_keeps_its_model_error_code():
    with pytest.raises(OctopError) as error, control_errors(private_turn=True):
        raise ControlError("model_unavailable")
    assert error.value.status == 409
    assert error.value.code.value == "PRIVATE_TASK_MODEL_UNAVAILABLE"
    assert error.value.details["reason"] == "model_unavailable"
