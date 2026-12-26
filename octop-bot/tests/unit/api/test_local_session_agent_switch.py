"""Multi-agent switching, incremental context handoff, and switch-back in one local session."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from tests.unit.api.test_local_sessions import (
    PATH,
    acp,
    codex_log,
    codex_message,
    hub,
    init_all_workspaces,
    register,
    runtime,
    workspace_server,
    write_log,
)

from octop.infra.workspaces.local_sessions_history import ExternalSession
from octop.infra.workspaces.local_sessions_types import (
    HANDOFF_CLOSE,
    HANDOFF_OPEN,
    LocalSessionMessage,
)

_ = hub, workspace_server


def _append_claude_turn(path: Path, session_id: str, cwd: Path, prompt: str, reply: str) -> None:
    existing = path.read_text(encoding="utf8").splitlines() if path.is_file() else []
    entries = [
        *[json.loads(line) for line in existing if line.strip()],
        {
            "type": "user",
            "cwd": str(cwd),
            "sessionId": session_id,
            "timestamp": "2025-04-01T00:05:00Z",
            "message": {"role": "user", "content": prompt},
        },
        {
            "type": "assistant",
            "cwd": str(cwd),
            "sessionId": session_id,
            "timestamp": "2025-04-01T00:05:10Z",
            "effort": "high",
            "message": {
                "role": "assistant",
                "model": "claude-sonnet-4-6",
                "content": [{"type": "text", "text": reply}],
            },
        },
    ]
    write_log(path, entries)


def _append_codex_turn(path: Path, prompt: str, reply: str) -> None:
    with path.open("a", encoding="utf8") as stream:
        stream.write(json.dumps(codex_message("user", prompt)) + "\n")
        stream.write(json.dumps(codex_message("assistant", reply)) + "\n")


def test_codex_to_claude_to_antigravity_and_switch_back_in_one_session(
    hub: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    cx_file = codex_log(
        tmp_path,
        "cx-1",
        repo,
        [
            {"type": "turn_context", "payload": {"model": "gpt-6.2-sol", "effort": "medium"}},
            codex_message("user", "实现登录接口"),
            codex_message("assistant", "已写入 auth.py"),
        ],
    )
    cc_file = tmp_path / "claude" / "repo" / "cc-1.jsonl"
    init_all_workspaces(hub)

    cli_calls: list[dict[str, Any]] = []
    ag_calls: list[dict[str, Any]] = []
    ag_turns: list[tuple[str, str]] = []

    async def fake_prompt_cli(
        provider: str,
        cwd: str,
        native_id: str | None,
        prompt: str,
        model: str | None,
        effort: str | None,
        identify: Any,
        emit: Any,
        **kwargs: Any,
    ) -> None:
        cli_calls.append(
            {
                "provider": provider,
                "cwd": cwd,
                "native_id": native_id,
                "prompt": prompt,
                "model": model,
                "effort": effort,
            }
        )
        if provider == "claude_code":
            sid = native_id or "cc-1"
            identify(sid)
            reply = "审查发现空密码未拦截"
            _append_claude_turn(cc_file, sid, repo, prompt, reply)
            emit("delta", reply)
        else:
            assert provider == "codex"
            sid = native_id or "cx-1"
            identify(sid)
            reply = "已补充单测并通过" if "单测" in prompt else "pytest 全部通过"
            _append_codex_turn(cx_file, prompt, reply)
            emit("delta", reply)

    async def fake_prompt_antigravity(
        cwd: str,
        native_id: str | None,
        prompt: str,
        model: str | None,
        effort: str | None,
        identify: Any,
        emit: Any,
        **kwargs: Any,
    ) -> None:
        ag_calls.append(
            {
                "cwd": cwd,
                "native_id": native_id,
                "prompt": prompt,
                "model": model,
                "effort": effort,
            }
        )
        sid = native_id or "ag-1"
        identify(sid)
        reply = "已在 auth.py 增加空密码校验"
        ag_turns.append((prompt, reply))
        emit("delta", reply)

    async def fake_list_ag(*, wait: bool = True) -> list[ExternalSession]:
        _ = wait
        if not ag_turns:
            return []
        return [ExternalSession("antigravity", "ag-1", str(repo), "AG Sub", updated_at=1743466200)]

    async def fake_ag_history(
        cwd: str, session_id: str, updated_at: int | None
    ) -> list[LocalSessionMessage]:
        _ = cwd, session_id, updated_at
        from octop.infra.workspaces.local_sessions_history import clean_user_content

        out: list[LocalSessionMessage] = []
        for idx, (raw_prompt, reply) in enumerate(ag_turns):
            out.append(
                LocalSessionMessage(
                    message_id=str(idx * 2),
                    role="user",
                    content=clean_user_content(raw_prompt),
                )
            )
            out.append(
                LocalSessionMessage(
                    message_id=str(idx * 2 + 1),
                    role="assistant",
                    content=reply,
                    model="gemini-4-carbon",
                )
            )
        return out

    monkeypatch.setattr(runtime, "prompt_cli", fake_prompt_cli)
    monkeypatch.setattr(runtime, "prompt_antigravity", fake_prompt_antigravity)
    monkeypatch.setattr(
        "octop.infra.workspaces.local_sessions_discovery.list_antigravity_sessions", fake_list_ag
    )
    monkeypatch.setattr(
        "octop.infra.workspaces.local_sessions_chain.antigravity_history", fake_ag_history
    )
    monkeypatch.setattr(acp, "antigravity_history", fake_ag_history)

    # 1. Switch Codex -> Claude Code in the same session
    res1 = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": "codex:cx-1",
            "provider": "claude_code",
            "prompt": "请审查刚才的登录代码",
            "model": "claude-sonnet-4-6",
            "effort": "high",
        },
    )
    assert res1.status_code == 200, res1.text
    accepted1 = res1.json()
    assert accepted1["session_key"] == "codex:cx-1"
    assert accepted1["session"]["provider"] == "claude_code"
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": "codex:cx-1"})

    assert len(cli_calls) == 1
    assert cli_calls[0]["provider"] == "claude_code"
    assert cli_calls[0]["native_id"] is None
    assert cli_calls[0]["prompt"].startswith(HANDOFF_OPEN)
    assert "实现登录接口" in cli_calls[0]["prompt"]
    assert "已写入 auth.py" in cli_calls[0]["prompt"]
    assert cli_calls[0]["prompt"].endswith(f"{HANDOFF_CLOSE}\n请审查刚才的登录代码")

    # Overview keeps a single unified session without duplicating claude_code:cc-1
    overview1 = hub.client.get(PATH).json()
    assert overview1["total_sessions"] == 1
    assert overview1["recent"][0]["session_key"] == "codex:cx-1"
    assert overview1["recent"][0]["provider"] == "claude_code"
    assert overview1["recent"][0]["title"] == "实现登录接口"
    codex_engine = next(e for e in overview1["engines"] if e["provider"] == "codex")
    assert "gpt-6.2-sol" in codex_engine["models"]

    # 2. Switch Claude Code -> Antigravity
    res2 = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": "codex:cx-1",
            "provider": "antigravity",
            "prompt": "按审查建议补齐空密码校验",
            "model": "gemini-4-carbon",
        },
    )
    assert res2.status_code == 200, res2.text
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": "codex:cx-1"})
    assert len(ag_calls) == 1
    assert ag_calls[0]["native_id"] is None
    assert "实现登录接口" in ag_calls[0]["prompt"]
    assert "审查发现空密码未拦截" in ag_calls[0]["prompt"]
    assert ag_calls[0]["prompt"].endswith(f"{HANDOFF_CLOSE}\n按审查建议补齐空密码校验")

    # 3. Switch BACK to Codex: resumes cx-1 with ONLY incremental delta (Turn 2 + Turn 3)
    res3 = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": "codex:cx-1",
            "provider": "codex",
            "prompt": "补充登录单测",
            "model": "gpt-6.2-astra",
        },
    )
    assert res3.status_code == 200, res3.text
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": "codex:cx-1"})
    assert len(cli_calls) == 2
    assert cli_calls[1]["provider"] == "codex"
    assert cli_calls[1]["native_id"] == "cx-1"
    assert cli_calls[1]["prompt"].startswith(HANDOFF_OPEN)
    assert "实现登录接口" not in cli_calls[1]["prompt"]
    assert "审查发现空密码未拦截" in cli_calls[1]["prompt"]
    assert "已在 auth.py 增加空密码校验" in cli_calls[1]["prompt"]
    assert cli_calls[1]["prompt"].endswith(f"{HANDOFF_CLOSE}\n补充登录单测")

    # 4. Continue on Codex without switching: zero extra context wrapper
    res4 = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": "codex:cx-1",
            "provider": "codex",
            "prompt": "运行全部测试",
        },
    )
    assert res4.status_code == 200, res4.text
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": "codex:cx-1"})
    assert len(cli_calls) == 3
    assert cli_calls[2]["native_id"] == "cx-1"
    assert cli_calls[2]["prompt"] == "运行全部测试"

    # 5. Unified transcript preserves exact chronological interleaving and clean user bubbles
    detail = hub.client.get(f"{PATH}/detail", params={"session_key": "codex:cx-1"}).json()
    assert detail["session"]["session_key"] == "codex:cx-1"
    assert detail["session"]["provider"] == "codex"
    turns = [(m["role"], m["provider"], m["content"]) for m in detail["messages"]]
    assert turns == [
        ("user", "codex", "实现登录接口"),
        ("assistant", "codex", "已写入 auth.py"),
        ("user", "claude_code", "请审查刚才的登录代码"),
        ("assistant", "claude_code", "审查发现空密码未拦截"),
        ("user", "antigravity", "按审查建议补齐空密码校验"),
        ("assistant", "antigravity", "已在 auth.py 增加空密码校验"),
        ("user", "codex", "补充登录单测"),
        ("assistant", "codex", "已补充单测并通过"),
        ("user", "codex", "运行全部测试"),
        ("assistant", "codex", "pytest 全部通过"),
    ]
    ids = [m["message_id"] for m in detail["messages"]]
    assert len(ids) == len(set(ids))


def test_failed_switch_retains_handoff_context_on_retry(
    hub: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    codex_log(
        tmp_path,
        "cx-err",
        repo,
        [
            codex_message("user", "初始化配置模块"),
            codex_message("assistant", "已完成 config.py"),
        ],
    )
    cc_file = tmp_path / "claude" / "repo" / "cc-retry.jsonl"
    init_all_workspaces(hub)

    attempts: list[str] = []

    async def flaky_claude(
        provider: str,
        cwd: str,
        native_id: str | None,
        prompt: str,
        model: str | None,
        effort: str | None,
        identify: Any,
        emit: Any,
        **kwargs: Any,
    ) -> None:
        _ = provider, cwd, native_id, model, effort, kwargs
        attempts.append(prompt)
        if len(attempts) == 1:
            raise RuntimeError("temporary network failure")
        identify("cc-retry")
        _append_claude_turn(cc_file, "cc-retry", repo, prompt, "审查通过")
        emit("delta", "审查通过")

    monkeypatch.setattr(runtime, "prompt_cli", flaky_claude)

    first = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": "codex:cx-err",
            "provider": "claude_code",
            "prompt": "审查 config.py",
        },
    )
    assert first.status_code == 503

    second = hub.client.post(
        f"{PATH}/send",
        json={
            "session_key": "codex:cx-err",
            "provider": "claude_code",
            "prompt": "审查 config.py",
        },
    )
    assert second.status_code == 200, second.text
    hub.client.get(f"{PATH}/turn-stream", params={"session_key": "codex:cx-err"})

    assert len(attempts) == 2
    assert "初始化配置模块" in attempts[0]
    assert "初始化配置模块" in attempts[1]
    assert "已完成 config.py" in attempts[1]


def test_interrupted_turn_annotation_excludes_tool_only_turns() -> None:
    from octop.infra.workspaces.local_sessions_chain import format_handoff_prompt
    from octop.infra.workspaces.local_sessions_types import LocalSessionActivity

    user = LocalSessionMessage(message_id="u", role="user", content="start")
    tool = LocalSessionMessage(
        message_id="t",
        role="assistant",
        content="",
        activities=[LocalSessionActivity(id="a", kind="tool", title="Read")],
    )
    prompt = format_handoff_prompt(
        [("codex", [user]), ("claude_code", [user, tool])], "continue", is_resume=False
    )
    assert "Assistant (Codex): [Turn interrupted before completion]" in prompt
    assert prompt.count("[Turn interrupted before completion]") == 1
    assert "Tools used: Read" in prompt


@pytest.mark.parametrize("root_provider", ["claude_code", "antigravity"])
def test_codex_member_routes_and_cancelled_native_status(
    hub: Any, tmp_path: Path, monkeypatch: Any, root_provider: str
) -> None:
    import asyncio

    from octop.api.routers import local_sessions

    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    (repo / "sample.png").write_bytes(b"sample")
    root = f"{root_provider}:origin"
    member = "codex:member"
    if root_provider == "claude_code":
        _append_claude_turn(tmp_path / "claude" / "origin.jsonl", "origin", repo, "first", "done")
    else:

        async def list_ag(*, wait: bool) -> list[ExternalSession]:
            return [ExternalSession("antigravity", "origin", str(repo), "Empty")]

        async def empty_history(*args: Any) -> list[LocalSessionMessage]:
            return []

        monkeypatch.setattr(
            "octop.infra.workspaces.local_sessions_discovery.list_antigravity_sessions", list_ag
        )
        monkeypatch.setattr(
            "octop.infra.workspaces.local_sessions_chain.antigravity_history", empty_history
        )

    init_all_workspaces(hub)
    calls = []

    async def run(
        provider: str,
        cwd: str,
        native_id: str | None,
        prompt: str,
        model: str | None,
        effort: str | None,
        identify: Any,
        emit: Any,
        **kwargs: Any,
    ) -> None:
        calls.append((provider, native_id, prompt))
        codex_log(
            tmp_path,
            "member",
            repo,
            [
                {"type": "event_msg", "payload": {"type": "task_started"}},
                codex_message("user", prompt),
            ],
        )
        identify("member")
        await asyncio.Event().wait()

    monkeypatch.setattr(runtime, "prompt_cli", run)
    result = hub.client.post(
        f"{PATH}/send", json={"session_key": root, "provider": "codex", "prompt": "next"}
    )
    assert result.status_code == 200, result.text
    assert result.json()["session_key"] == root
    assert calls[0][:2] == ("codex", None)
    if root_provider == "antigravity":
        assert calls[0][2] == "next"
    else:
        assert "first" in calls[0][2]
    key = member if root_provider == "claude_code" else root
    assert hub.client.post(f"{PATH}/cancel", json={"session_key": key}).status_code == 200
    assert hub.client.get(PATH).json()["running_sessions"] == 0
    # Forget in-memory aliases to exercise the persisted member -> root lookup.
    local_sessions._runtime.aliases.clear()
    for key in (root, member):
        params = {"session_key": key}
        detail = hub.client.get(f"{PATH}/detail", params=params).json()
        assert detail["session"]["session_key"] == root
        assert detail["session"]["native_id"] == "member"
        assert detail["messages"][-1]["content"] == "next"
        assert detail["messages"][-1]["provider"] == "codex"
        assert (
            hub.client.get(f"{PATH}/media", params={**params, "path": "sample.png"}).content
            == b"sample"
        )
        replay = hub.client.get(f"{PATH}/turn-stream", params=params).text
        assert '"cancelled": true' in replay and root in replay


def test_removed_member_does_not_shift_handoff_or_consume_replacement_turns() -> None:
    from octop.infra.workspaces.local_sessions_chain import (
        ChainSegment,
        SessionChain,
        assemble_chain_messages,
        prepare_chain_switch,
    )

    chain = SessionChain(
        root_key="codex:root",
        active_provider="antigravity",
        members={"codex": "root", "claude_code": "gone", "antigravity": "ag"},
        segments=[
            ChainSegment(provider="claude_code", session_key="claude_code:gone", turns=1),
            ChainSegment(provider="codex", session_key="codex:root", turns=1),
        ],
    )
    first = LocalSessionMessage(message_id="1", role="user", content="first")
    second = LocalSessionMessage(message_id="1", role="user", content="second")
    third = LocalSessionMessage(message_id="1", role="user", content="third")
    args: dict[str, Any] = {
        "root_key": chain.root_key,
        "root_provider": "codex",
        "root_native_id": "root",
        "member_messages": {"codex": [first], "antigravity": [second], "claude_code": []},
        "available_files": {"codex:root"},
        "model": None,
        "effort": None,
    }
    _, resume, unseen = prepare_chain_switch(chain, target_provider="codex", **args)
    assert resume == "root"
    assert unseen == [("antigravity", [second])]
    replacement, resume, unseen = prepare_chain_switch(chain, target_provider="claude_code", **args)
    assert resume is None
    assert unseen == [("codex", [first]), ("antigravity", [second])]
    replacement.members["claude_code"] = "new"
    result = assemble_chain_messages(
        replacement, {**args["member_messages"], "claude_code": [third]}
    )
    assert [msg.content for msg in result] == ["first", "second", "third"]
    assert len({msg.message_id for msg in result}) == 3


def test_empty_root_resume_via_member_without_cli_identity_event(
    hub: Any, tmp_path: Path, monkeypatch: Any
) -> None:
    from octop.api.routers import local_sessions

    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    root_log = codex_log(tmp_path, "empty", repo)
    init_all_workspaces(hub)
    calls = []

    async def run(
        provider: str,
        cwd: str,
        native_id: str | None,
        prompt: str,
        model: str | None,
        effort: str | None,
        identify: Any,
        emit: Any,
        **kwargs: Any,
    ) -> None:
        calls.append((provider, native_id, prompt))
        if provider == "claude_code":
            identify("cc")
            _append_claude_turn(tmp_path / "claude" / "cc.jsonl", "cc", repo, prompt, "reviewed")
        else:
            _append_codex_turn(root_log, prompt, "applied")

    monkeypatch.setattr(runtime, "prompt_cli", run)
    root = "codex:empty"
    member = "claude_code:cc"
    for key, provider, prompt in [(root, "claude_code", "review"), (member, "codex", "apply")]:
        local_sessions._runtime.aliases.clear()
        response = hub.client.post(
            f"{PATH}/send", json={"session_key": key, "provider": provider, "prompt": prompt}
        )
        assert response.status_code == 200, response.text
        assert response.json()["session_key"] == root
        hub.client.get(f"{PATH}/turn-stream", params={"session_key": root})
    assert calls[0] == ("claude_code", None, "review")
    assert calls[1][:2] == ("codex", "empty")
    assert "reviewed" in calls[1][2]
    detail = hub.client.get(f"{PATH}/detail", params={"session_key": member}).json()
    assert detail["session"]["provider"] == "codex"
    assert [m["content"] for m in detail["messages"]] == ["review", "reviewed", "apply", "applied"]


def test_native_running_root_blocks_switch(hub: Any, tmp_path: Path, monkeypatch: Any) -> None:
    from unittest.mock import AsyncMock

    repo = tmp_path / "repo"
    register(hub, repo, "Repo")
    codex_log(tmp_path, "busy", repo, [{"type": "event_msg", "payload": {"type": "task_started"}}])
    run = AsyncMock()
    monkeypatch.setattr(runtime, "prompt_cli", run)
    response = hub.client.post(
        f"{PATH}/send",
        json={"session_key": "codex:busy", "provider": "claude_code", "prompt": "wait"},
    )
    assert response.status_code == 409
    run.assert_not_awaited()
