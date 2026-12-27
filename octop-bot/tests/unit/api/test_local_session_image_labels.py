"""Internal Codex image labels must not leak into conversation text or titles."""

import json

import pytest
from tests.unit.api.test_local_session_images import image_payload

from octop.infra.workspaces.local_sessions_history import _message, _summary, read_codex_messages

LABEL = '<image name=[Image #1] path="/tmp/oteam-session-images-demo/0.png"> </image>'


def blocks(text):
    image = image_payload()
    return [
        {"type": "input_text", "text": text},
        {"type": "input_image", "image_url": f"data:image/png;base64,{image['data']}"},
    ]


@pytest.mark.parametrize(
    "text", [f"{LABEL} 请识别图片", f"第一段\n{LABEL}\n第二段", f"{LABEL}\n{LABEL} 请识别图片"]
)
def test_user_text_hides_attachment_labels_but_keeps_text_and_images(text):
    message = _message("user", blocks(text), {}, 1, "")
    assert message is not None
    assert "<image" not in message.content
    assert "/tmp/oteam-session" not in message.content
    assert "![image](data:image/png;base64," in message.content
    assert ("请识别图片" in message.content) or (
        "第一段" in message.content and "第二段" in message.content
    )


def test_image_only_with_internal_label_remains_visible():
    message = _message("user", blocks(LABEL), {}, 1, "")
    assert message is not None
    assert message.content.startswith("![image](data:image/png;base64,")


def test_literal_image_tags_and_code_are_preserved():
    text = f"说明 <image>不是附件</image>\n`{LABEL}`\n```xml\n{LABEL}\n```"
    message = _message("user", blocks(text), {}, 1, "")
    assert message is not None
    assert text in message.content


@pytest.mark.parametrize("large", [False, True])
@pytest.mark.parametrize("prompt", ["请识别图片", ""])
def test_summary_and_reloaded_history_hide_labels(tmp_path, large, prompt):
    path = tmp_path / "session.jsonl"
    entries = [
        {"type": "session_meta", "payload": {"id": "image-test", "cwd": "/repo"}},
        {
            "type": "response_item",
            "payload": {"type": "message", "role": "user", "content": blocks(f"{LABEL} {prompt}")},
        },
    ]
    if large:
        entries.append({"type": "ignored", "padding": "x" * (600 * 1024)})
    path.write_text("\n".join(json.dumps(entry) for entry in entries) + "\n")
    stat = path.stat()
    summary = _summary(path, "codex", stat.st_mtime_ns, stat.st_size, stat.st_ctime_ns)
    for value in (summary.title, summary.preview):
        assert "<image" not in value
        assert "data:image" not in value
        assert "/tmp/" not in value
        assert value
    if prompt:
        assert summary.title == prompt
    messages = read_codex_messages(path)
    assert len(messages) == 1
    assert "<image" not in messages[0].content
    assert "![image](data:image/png;base64," in messages[0].content


@pytest.mark.parametrize("prompt", ["请分析图片", ""])
def test_codex_image_before_handoff_keeps_only_prompt_and_inline_image(tmp_path, prompt):
    from octop.infra.workspaces.local_sessions_types import HANDOFF_CLOSE, HANDOFF_OPEN

    content = blocks(LABEL)
    content.append(
        {
            "type": "input_text",
            "text": f"{HANDOFF_OPEN}\nprivate context\n{HANDOFF_CLOSE}\n{prompt}",
        }
    )
    path = tmp_path / "handoff.jsonl"
    entry = {
        "type": "response_item",
        "payload": {"type": "message", "role": "user", "content": content},
    }
    path.write_text(json.dumps(entry) + "\n", encoding="utf8")
    (message,) = read_codex_messages(path)
    assert (
        message.content
        == (prompt + "\n\n" if prompt else "") + f"![image]({content[1]['image_url']})"
    )
    stat = path.stat()
    summary = _summary(path, "codex", stat.st_mtime_ns, stat.st_size, stat.st_ctime_ns)
    assert summary.title == summary.preview == (prompt or "🖼️")


def test_codex_image_before_delegation_context():
    message = _message(
        "user",
        blocks(f"{LABEL}\n[cospan delegation context]\nmetadata\n[Task]\n{LABEL}\nReview"),
        {},
        1,
        "",
    )
    assert message is not None
    assert message.content.startswith("Review\n\n![image](")
