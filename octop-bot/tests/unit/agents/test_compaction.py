"""Per-expert compaction settings."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from octop.api.common.agent_runtime import AgentCompactionSettings
from octop.infra.agents.settings.compaction import (
    apply_compaction_update,
    compaction_for_api,
    harness_summarization_kwargs,
    normalize_compaction,
)

_SUPPORTED = frozenset(
    {
        "summarization_enabled",
        "summarization_trigger",
        "summarization_keep",
        "summarization_trim_tokens",
    }
)


def test_normalize_drops_defaults_and_keeps_overrides() -> None:
    assert normalize_compaction(None) is None
    assert normalize_compaction({"enabled": True}) is None
    assert normalize_compaction({"enabled": False}) == {"enabled": False}
    assert normalize_compaction(
        {
            "enabled": True,
            "trigger_fraction": 0.7,
            "keep_fraction": 0.2,
            "trim_tokens": 4000,
        }
    ) == {
        "trigger_fraction": 0.7,
        "keep_fraction": 0.2,
        "trim_tokens": 4000,
    }


def test_normalize_drops_keep_that_is_not_below_the_trigger() -> None:
    assert normalize_compaction({"trigger_fraction": 0.5, "keep_fraction": 0.5}) == {
        "trigger_fraction": 0.5
    }
    assert normalize_compaction({"keep_fraction": 0.9}) is None


def test_apply_compaction_update_clears_with_null() -> None:
    cfg = {"compaction": {"trigger_fraction": 0.7}, "backend": {"type": "state"}}
    assert apply_compaction_update(cfg, None) == {"backend": {"type": "state"}}
    assert cfg["compaction"]["trigger_fraction"] == 0.7


def test_harness_kwargs_follow_the_installed_fields() -> None:
    cfg = {"compaction": {"enabled": False, "trigger_fraction": 0.6, "trim_tokens": 2000}}
    assert harness_summarization_kwargs(cfg, supported_fields=frozenset()) == {}
    assert harness_summarization_kwargs(cfg, supported_fields=_SUPPORTED) == {
        "summarization_enabled": False
    }
    active = {"compaction": {"trigger_fraction": 0.6, "keep_fraction": 0.15, "trim_tokens": 2000}}
    assert harness_summarization_kwargs(active, supported_fields=_SUPPORTED) == {
        "summarization_trigger": ("fraction", 0.6),
        "summarization_keep": ("fraction", 0.15),
        "summarization_trim_tokens": 2000,
    }
    assert compaction_for_api({}) is None


def test_api_model_rejects_keep_at_or_above_the_trigger() -> None:
    AgentCompactionSettings(trigger_fraction=0.7, keep_fraction=0.2, trim_tokens=4000)
    with pytest.raises(ValidationError):
        AgentCompactionSettings(keep_fraction=0.85)
    with pytest.raises(ValidationError):
        AgentCompactionSettings(trigger_fraction=0.4, keep_fraction=0.4)
    with pytest.raises(ValidationError):
        AgentCompactionSettings(trim_tokens=999)


@pytest.mark.asyncio
async def test_real_summary_emits_safe_progress_and_keeps_task_contract(tmp_path):
    from deepagents.backends.filesystem import FilesystemBackend
    from deepagents.middleware.summarization import create_summarization_middleware
    from langchain.agents.middleware.types import ModelRequest, ModelResponse
    from langchain_core.language_models.fake_chat_models import FakeListChatModel
    from langchain_core.messages import AIMessage, HumanMessage
    from langgraph.graph import END, START, MessagesState, StateGraph

    from octop.infra.gateway.process.compaction import CompactionProgress

    model = FakeListChatModel(responses=["private summary"], profile={"max_input_tokens": 10000})
    mw = create_summarization_middleware(
        model, FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    )
    for heading in ("SESSION INTENT", "SUMMARY", "ARTIFACTS", "NEXT STEPS"):
        assert heading in mw._lc_helper.summary_prompt

    async def respond(req):
        assert "private summary" in req.messages[0].content
        assert req.messages[-1].content.startswith("40 ")
        return ModelResponse(result=[AIMessage(content="ok")])

    async def run(state):
        req = ModelRequest(model=model, messages=state["messages"], state=state)
        result = await mw.awrap_model_call(req, respond)
        assert result.command.update["_summarization_event"]["file_path"]
        return {}

    graph = StateGraph(MessagesState)
    graph.add_node("model", run)
    graph.add_edge(START, "model")
    graph.add_edge("model", END)
    msgs = [HumanMessage(content=f"{i} " + "text " * 175) for i in range(41)]
    notices = [
        x
        async for x in graph.compile().astream(
            {"messages": msgs}, config={"callbacks": [CompactionProgress()]}, stream_mode="custom"
        )
    ]
    assert notices == [{"kind": "context_compaction", "phase": "started"}]
