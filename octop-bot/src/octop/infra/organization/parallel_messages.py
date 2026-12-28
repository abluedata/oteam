"""The private parallel HTTP and durable history formats share one source identity."""

from __future__ import annotations

import json
from typing import Any, Literal

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from octop.infra.gateway.media.private_text import TextFile, TextUpload

from .personal_routing import MAX_PRIVATE_TEXT


class ParallelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, frozen=True)
    source_id: str = Field(min_length=1, max_length=256)
    command_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    text: str = Field(min_length=1, max_length=MAX_PRIVATE_TEXT)
    attachment: TextFile | None = None
    read_only: bool = False
    model_ref: str | None = Field(default=None, max_length=256)

    @property
    def upload(self) -> TextUpload | None:
        if not self.attachment:
            return None
        return TextUpload(**self.attachment.model_dump(), message_id=self.message_id)

    @property
    def message_id(self) -> str:
        return "parallel-" + self.command_id


class ParallelReply(BaseModel):
    _material: str | None = PrivateAttr(default=None)
    kind: Literal["answer", "accepted", "proposal", "clarify", "inactive", "steered"]
    message_id: str
    text: str = ""
    tool: str = ""
    receipt: dict[str, Any] | None = None


class ParallelPreview(BaseModel):
    message_id: str
    text: str
    timestamp: int
    reply: ParallelReply | None
    attachment: dict[str, str] | None = None


def history_exchange(owner: int, body: ParallelRequest, result: ParallelReply) -> list[BaseMessage]:
    mid = body.message_id
    data: dict[str, Any] = {"octop_author_user_id": owner}
    content = body.text
    if body.attachment:
        if result._material is None:
            raise ValueError("missing file snapshot")
        data["octop_inbound_attachments"] = [body.attachment.model_dump(exclude={"sha256"})]
        content += "\n\n" + json.dumps({"txt_material": result._material}, ensure_ascii=False)
    messages: list[BaseMessage] = [HumanMessage(id=mid, content=content, additional_kwargs=data)]
    if result.tool and result.receipt:
        call = mid + "-call"
        messages.extend(
            [
                AIMessage(
                    id=mid + "-action",
                    content="",
                    tool_calls=[{"id": call, "name": result.tool, "args": {}}],
                ),
                ToolMessage(
                    id=mid + "-result",
                    tool_call_id=call,
                    name=result.tool,
                    content=json.dumps(result.receipt, ensure_ascii=False),
                ),
            ]
        )
    return messages
