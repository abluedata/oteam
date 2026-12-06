"""Unit tests for ACP multimodal image block and workspace path forwarding."""

from __future__ import annotations

import base64
from pathlib import Path

from langchain_core.messages import HumanMessage
from octop_harness.acp.service import ACPService

from octop.infra.agents.acp.runtime_options import (
    build_acp_multimodal_prompt_blocks,
    install_acp_runtime_options,
)
from octop.infra.gateway.media.attachment_hints import make_workspace_image_ref
from octop.infra.gateway.process.message_keys import INBOUND_ATTACHMENTS_KEY

_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII="
)


def test_build_acp_multimodal_prompt_blocks_loads_workspace_image_and_appends_hint(
    tmp_path: Path,
) -> None:
    inbound = tmp_path / "inbound"
    inbound.mkdir(parents=True)
    img_file = inbound / "speaker.png"
    img_file.write_bytes(_TINY_PNG)

    msg = HumanMessage(
        content=[
            {"type": "text", "text": "帮我分析这张人物照片"},
            make_workspace_image_ref(workspace_path="inbound/speaker.png", mime_type="image/png"),
        ],
        additional_kwargs={
            INBOUND_ATTACHMENTS_KEY: [
                {
                    "filename": "speaker.png",
                    "media_type": "image/png",
                    "kind": "image",
                    "workspace_path": "inbound/speaker.png",
                }
            ]
        },
    )

    blocks = build_acp_multimodal_prompt_blocks(
        [{"type": "text", "text": "帮我分析这张人物照片"}],
        [msg],
        str(tmp_path),
    )

    assert len(blocks) == 2
    assert blocks[0]["type"] == "text"
    assert "inbound/speaker.png" in blocks[0]["text"]
    assert blocks[1]["type"] == "image"
    assert blocks[1]["mime_type"] == "image/png"
    assert base64.b64decode(blocks[1]["data"]) == _TINY_PNG


def test_build_acp_multimodal_prompt_blocks_supports_data_url_and_blocks_traversal(
    tmp_path: Path,
) -> None:
    secret = tmp_path.parent / "outside.png"
    secret.write_bytes(_TINY_PNG)
    b64 = base64.b64encode(_TINY_PNG).decode("ascii")

    msg = HumanMessage(
        content=[
            {"type": "text", "text": "check images"},
            {
                "type": "image_url",
                "workspace_path": "../outside.png",
                "image_url": {"url": "workspace://../outside.png"},
            },
            {
                "type": "image_url",
                "image_url": {"url": f"data:image/png;base64,{b64}"},
            },
        ]
    )

    blocks = build_acp_multimodal_prompt_blocks(
        [{"type": "text", "text": "check images"}],
        [msg],
        str(tmp_path),
    )

    image_blocks = [b for b in blocks if b["type"] == "image"]
    assert len(image_blocks) == 1
    assert base64.b64decode(image_blocks[0]["data"]) == _TINY_PNG


def test_acp_service_prompt_blocks_to_models_accepts_image_blocks() -> None:
    install_acp_runtime_options()
    b64 = base64.b64encode(_TINY_PNG).decode("ascii")
    models = ACPService._prompt_blocks_to_models(
        [
            {"type": "text", "text": "describe"},
            {"type": "image", "data": b64, "mime_type": "image/png"},
        ]
    )
    assert len(models) == 2
    assert getattr(models[0], "type", None) == "text"
    assert getattr(models[1], "type", None) == "image"
    assert getattr(models[1], "mime_type", None) == "image/png"
