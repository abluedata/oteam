"""Private image delivery stays in the originating chat's authorization scope."""

import base64
import hashlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from acp.schema import AgentCapabilities, ImageContentBlock, PromptCapabilities, TextContentBlock
from octop_gateway.models import ImageContent
from tests.unit.organization import test_private_text_turns as turns

from octop.infra.db.repos.thread_messages import (
    ThreadMessageInput,
    ThreadMessageRepo,
    ThreadMessageRow,
)
from octop.infra.gateway.media.attachment_hints import make_workspace_image_ref
from octop.infra.gateway.process.harness_request import build_content_from_message
from octop.infra.organization import personal_acp
from octop.infra.organization.execution import Cancellation
from octop.infra.organization.personal_images import (
    PersonalImage,
    freeze_images,
    matches_image_turn,
)
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.run_control import ControlError

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGPkEpFjYGBgYgADAALmAEAUQs4PAAAAAElFTkSuQmCC"
)


@pytest.mark.parametrize("vision", [True, False, None])
async def test_acp_image_prompt_requires_advertised_support(tmp_path, monkeypatch, vision):
    client = personal_acp.TextClient()
    client.text = "看到了"
    cancel = Cancellation(lambda binding: None)
    encoded = base64.b64encode(PNG).decode()
    cancel.images = [ImageContent(mime_type="image/png", data=encoded)]
    capabilities = AgentCapabilities(prompt_capabilities=PromptCapabilities(image=vision))
    conn = SimpleNamespace(
        initialize=AsyncMock(return_value=SimpleNamespace(agent_capabilities=capabilities)),
        new_session=AsyncMock(return_value=SimpleNamespace(session_id="s")),
        prompt=AsyncMock(return_value=SimpleNamespace(stop_reason="end_turn")),
    )
    monkeypatch.setattr(personal_acp, "external_allowed", lambda db: True)
    monkeypatch.setattr(personal_acp, "configure", AsyncMock(return_value=("test", "")))
    monkeypatch.setattr(
        personal_acp.engines,
        "get_execution_engine",
        lambda settings: SimpleNamespace(is_external=False),
    )

    async def send():
        return await personal_acp.exchange(
            None, "antigravity", tmp_path, conn, client, "看图", False, "识别", cancel
        )

    if vision is not True:
        with pytest.raises(ControlError) as exc:
            await send()
        assert exc.value.code == "image_not_supported"
        conn.prompt.assert_not_called()
        return
    assert await send() == "看到了"
    text, image = conn.prompt.call_args.kwargs["prompt"]
    assert isinstance(text, TextContentBlock) and text.text == "看图"
    assert isinstance(image, ImageContentBlock) and image.mime_type == "image/png"
    assert (
        base64.b64decode(image.data) == PNG
        and conn.new_session.call_args.kwargs["mcp_servers"] == []
    )
    assert not list(tmp_path.iterdir())


ATTACHMENT = {
    "kind": "image",
    "media_type": "image/png",
    "filename": "a.png",
    "workspace_path": "inbound/a.png",
}
TEXT = "请识别这张图片"


def image_anchor(owner, *, mid="m", attachment=ATTACHMENT):
    image = make_workspace_image_ref(
        workspace_path=attachment["workspace_path"], mime_type=attachment["media_type"]
    )
    data = {
        "content": [{"type": "text", "text": TEXT}, image],
        "additional_kwargs": {
            "octop_author_user_id": owner,
            "octop_inbound_attachments": [attachment],
        },
    }
    return ThreadMessageRow(1, mid, "human", json.dumps({"data": data}), 1)


def test_image_anchor_binds_both_metadata_formats():
    row = image_anchor(5)
    image = PersonalImage(
        message_id="m",
        workspace_path=ATTACHMENT["workspace_path"],
        mime_type="image/png",
        sha256="a" * 64,
    )
    for entry in [image.model_dump(), ATTACHMENT]:
        assert matches_image_turn(row, 5, TEXT, [entry])
        assert not matches_image_turn(row, 6, TEXT, [entry])
        assert not matches_image_turn(row, 5, "other", [entry])
        assert not matches_image_turn(row, 5, TEXT, [dict(entry, workspace_path="inbound/b.png")])
    assert not matches_image_turn(row, 5, TEXT, [dict(image.model_dump(), message_id="other")])


env = turns.env
personal_chat = turns.personal_chat
chat = turns.chat


@pytest.fixture
def origin(chat, monkeypatch):
    registry = chat.org.sessions.registry
    download = AsyncMock(return_value=PNG)
    runtime = SimpleNamespace(workspace=SimpleNamespace(adownload_bytes=download))
    lookup = registry.get_agent
    monkeypatch.setattr(
        registry, "get_agent", lambda key: runtime if key == "my-chief" else lookup(key)
    )

    def project(owner):
        row = image_anchor(owner)
        ThreadMessageRepo(chat.org.db).replace_all(
            "chief-thread", [ThreadMessageInput(row.message_id, row.role, row.message_json, 1)]
        )

    def freeze(*, owner=chat.owner, chief="my-chief", thread="chief-thread", attachments=None):
        return chat.client.portal.call(
            freeze_images, registry, owner, chief, thread, "m", attachments or [ATTACHMENT], TEXT
        )

    project(chat.owner)
    return SimpleNamespace(registry=registry, download=download, freeze=freeze, project=project)


def test_freeze_is_bound_to_current_user_thread_chief_and_upload(origin, chat):
    for change in [
        {"owner": chat.owner + 5},
        {"chief": "qa"},
        {"thread": "absent"},
        {"attachments": [dict(ATTACHMENT, workspace_path="inbound/b.png")]},
    ]:
        with pytest.raises(ControlError):
            origin.freeze(**change)
    origin.project(chat.owner + 1)
    with pytest.raises(ControlError) as conflict:
        origin.freeze()
    assert conflict.value.code == "source_conflict"
    origin.download.assert_not_called()


@pytest.mark.parametrize(
    "path",
    [
        "../any",
        "inbound/../other.png",
        "inbound/dir/x.png",
        "inbound/..\\x.png",
        "inbound/.",
        "inbound/a:1",
        "inbound/\x00",
        "https://example.invalid/a.png",
    ],
)
def test_bad_path_does_not_trigger_a_workspace_read(path, origin):
    with pytest.raises(ControlError) as error:
        origin.freeze(attachments=[dict(ATTACHMENT, workspace_path=path)])
    assert error.value.code == "image_unavailable"
    origin.download.assert_not_called()


@pytest.mark.parametrize("bad", [None, b"not an image", PNG[:22]])
def test_invalid_bytes_stop_before_execution(origin, bad):
    origin.download.return_value = bad
    with pytest.raises(ControlError) as error:
        origin.freeze()
    assert error.value.code == "image_unavailable"


@pytest.mark.parametrize("vision", [True, False])
def test_direct_expert_receives_verified_pixels_only_with_capability(origin, chat, vision):
    [image] = origin.freeze()
    assert image.sha256 == hashlib.sha256(PNG).hexdigest()
    opts = TaskOptions(collaboration="single", assistant="doc", images=[image])
    assert base64.b64encode(PNG).decode() not in opts.model_dump_json()
    origin.registry.providers.is_model_ref_multimodal = lambda model: (
        vision and model == "stub/test"
    )

    async def coordinate():
        return await origin.registry.personal_tasks.coordinate(
            chat.owner,
            "chief-thread",
            TEXT,
            "image",
            opts,
            require_experts=True,
            source_message_id="m",
        )

    chat.client.portal.call(coordinate)
    chat.drain()
    [item] = chat.items()
    assert item.delivery_status == "appended"
    if not vision:
        assert not chat.inputs and item.status == "failed"
        assert item.execution_steps[0].error == "image_not_supported"
        return
    assert item.status == "completed"
    [msg] = chat.inputs
    assert not msg.allowed_tools and msg.metadata["conversation_mode"] == "ask"
    assert msg.metadata["model"] == "stub/test" and msg.tenant_id == "doc"
    text, block = chat.client.portal.call(build_content_from_message, msg)
    assert TEXT in text["text"] and ATTACHMENT["workspace_path"] not in text["text"]
    assert block["image_url"]["url"] == "data:image/png;base64," + base64.b64encode(PNG).decode()
    assert origin.download.await_count == 2
