"""Observe native summaries without forwarding their private prompt or response."""

from typing import Any

from langchain_core.callbacks import AsyncCallbackHandler
from langgraph.config import get_stream_writer


class CompactionProgress(AsyncCallbackHandler):
    run_inline = True

    async def on_chat_model_start(
        self,
        serialized: dict[str, Any],
        messages: Any,
        *,
        metadata: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        if metadata and metadata.get("lc_source") == "summarization":
            get_stream_writer()({"kind": "context_compaction", "phase": "started"})
