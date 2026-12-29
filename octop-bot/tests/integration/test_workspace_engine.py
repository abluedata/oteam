"""Global engine selection and model checks for workspace-backed private handoffs."""

import json
import sys
from types import SimpleNamespace as NS
from urllib.parse import urlsplit

import acp
import pytest
from acp.schema import AgentMessageChunk, TextContentBlock, ToolCallProgress, ToolCallStart

from octop.infra.agents.providers import probe
from octop.infra.agents.settings import execution_engine as engines
from octop.infra.errors import OctopError
from octop.infra.organization import personal_acp
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.workspaces.assignment_copy import (
    ASSIGNMENT_KEY,
    FILE_TOOLS,
    AssignmentCopy,
    bind_assignment,
)
from octop.infra.workspaces.delegation import authorized_workspaces, set_delegation
from tests.integration.test_chief_handoffs import chief, invoke, prepare_turn  # noqa: F401
from tests.support.auth import create_agent

TEXT = "安排工程专家在 example 中修改 start.md 并编写测试。"


@pytest.fixture
async def workspace_job(chief, tmp_path, monkeypatch):  # noqa: F811
    client, server, auth, manager, row, middleware = chief
    root = tmp_path / "project"
    root.mkdir()
    (root / "start.md").write_bytes(b"before")
    wid = (
        await client.post(
            "/api/workspaces", headers=auth, json={"name": "example", "location": str(root)}
        )
    ).json()["id"]
    grant_url = f"/api/workspaces/{wid}/delegation"
    (await client.put(grant_url, headers=auth, json={"enabled": True})).raise_for_status()
    expert = await create_agent(client, auth, name="工程专家")
    tid = server.app_runtime.gateway.thread_registry.create_thread(
        agent_id=row.agent_id, user_id=row.user_id, channel_type="dashboard", session_key="local"
    )
    data = NS(
        client=client,
        auth=auth,
        manager=manager,
        services=server.services,
        root=root,
        tid=tid,
        owner=row.user_id,
        wid=wid,
        expert=expert,
        tasks=manager.personal_tasks,
        grant_url=grant_url,
        calls=[],
        copies=[],
        rpc_urls=[],
        reply="OK",
        model="selected",
        after_response=None,
        team=False,
        readonly=False,
        early_reads=[],
    )

    async def append(self, tid, messages):
        return messages

    monkeypatch.setattr(type(manager.get_agent(expert)), "aappend_messages", append, raising=False)
    # Exercise probe, intake, retries and executor isolation after the confirmation policy.
    monkeypatch.setattr("octop.infra.agents.personal_tools.needs_confirmation", lambda *a: False)
    request = prepare_turn(manager, row, tid, "one", TEXT)

    async def delegate():
        return (
            await invoke(
                middleware,
                request,
                "octop_bot_delegate",
                assistant=expert,
                workspaces=[{"workspace": "example", "mode": "read" if data.readonly else "write"}],
            )
        )[0]

    data.delegate = delegate
    origin = AssignmentCopy.prepare

    def prepare(copy):
        data.copies.append(copy)
        origin(copy)

    monkeypatch.setattr(AssignmentCopy, "prepare", prepare)
    return data


@pytest.fixture
def job(workspace_job, monkeypatch):
    data = workspace_job
    client, root = data.client, data.root
    monkeypatch.setattr(
        personal_acp,
        "launch",
        lambda *args: ([sys.executable, "-I", "-c", "import sys;sys.stdin.read()"], {}),
    )

    class Connection:
        def __init__(self, client, *args):
            self.agent = client

        async def initialize(self, **kwargs):
            assert not kwargs["client_capabilities"].terminal
            return NS(agent_capabilities=NS(mcp_capabilities=NS(http=True)))

        async def new_session(self, **kwargs):
            self.servers = kwargs["mcp_servers"]
            if self.servers:
                url = urlsplit(self.servers[0].url)
                early = await client.post(
                    f"{url.path}?{url.query}",
                    json={
                        "id": 1,
                        "jsonrpc": "2.0",
                        "method": "tools/call",
                        "params": {"name": "read_file", "arguments": {"file_path": "start.md"}},
                    },
                )
                data.early_reads.append(early.json()["result"].get("isError", False))
            return NS(
                session_id="isolated",
                modes=NS(available_modes=[NS(id="read-only"), NS(id="plan")]),
                models=NS(current_model_id=data.model, available_models=[{"modelId": data.model}]),
                config_options=[],
            )

        async def set_session_mode(self, mode_id, session_id):
            self.mode = mode_id

        async def prompt(self, session_id, prompt):
            data.calls.append((self.mode, prompt[0].text, len(self.servers)))
            if data.team and len(data.calls) > 1:
                if self.servers:
                    text = "已核对"
                else:
                    material = json.loads(prompt[0].text.splitlines()[-1])
                    if "experts" in material:
                        slots = {e["name"]: e["expert"] for e in material["experts"]}
                        text = json.dumps(
                            {
                                "tasks": [
                                    {
                                        "role": "executor",
                                        "expert": slots["工程专家"],
                                        "task": "整理文件",
                                    },
                                    {
                                        "role": "checker",
                                        "expert": slots["质量专家"],
                                        "task": "核对清单",
                                    },
                                ]
                            }
                        )
                    else:
                        text = "已汇总"
            elif not self.servers:
                assert TEXT not in prompt[0].text and not data.copies
                text = data.reply
            else:
                assert TEXT in prompt[0].text and len(self.servers) == 1
                server = self.servers[0]
                url = urlsplit(server.url)
                data.rpc_urls.append(f"{url.path}?{url.query}")

                async def rpc(method, **params):
                    resp = await client.post(
                        data.rpc_urls[-1],
                        json={
                            "id": 1,
                            "jsonrpc": "2.0",
                            "method": method,
                            "params": params,
                        },
                    )
                    resp.raise_for_status()
                    return resp.json()["result"]

                advertised = {tool["name"] for tool in (await rpc("tools/list"))["tools"]}
                if data.readonly:
                    assert advertised == {"ls", "grep", "glob", "read_file"}
                    denied = await rpc(
                        "tools/call", name="delete", arguments={"file_path": "start.md"}
                    )
                    assert denied["isError"]
                else:
                    assert advertised == FILE_TOOLS
                for name in ["execute", "send_file_to_user", "read_file"]:
                    blocked = await rpc(
                        "tools/call", name=name, arguments={"file_path": "../outside"}
                    )
                    assert blocked["isError"]
                for name, args in [
                    ("read_file", {"file_path": "start.md"}),
                    (
                        "edit_file",
                        {"file_path": "start.md", "old_string": "before", "new_string": "after"},
                    ),
                ]:
                    if data.readonly and name == "edit_file":
                        break
                    raw = {"server": server.name, "tool": name, "arguments": args}
                    if data.readonly and self.mode == "plan":
                        raw = {"ServerName": server.name, "ToolName": name, "Arguments": args}
                    await self.agent.session_update(
                        session_id,
                        ToolCallStart(
                            session_update="tool_call",
                            tool_call_id=name,
                            title=f"{server.name}: {name}",
                            raw_input=raw,
                        ),
                    )
                    if data.readonly and self.mode == "plan":
                        approval = await self.agent.request_permission(
                            session_id=session_id,
                            tool_call=acp.schema.ToolCallUpdate(tool_call_id=name),
                            options=[NS(kind="allow_once", option_id="once")],
                        )
                        assert approval.outcome.option_id == "once"
                    result = await rpc("tools/call", name=name, arguments=args)
                    assert not result.get("isError"), result
                    if name == "read_file":
                        assert result["content"][0]["text"] == "before"
                    await self.agent.session_update(
                        session_id,
                        ToolCallProgress(
                            session_update="tool_call_update", tool_call_id=name, status="completed"
                        ),
                    )
                assert (root / "start.md").read_bytes() == b"before"
                expected = b"before" if data.readonly else b"after"
                assert (data.copies[0].work / "start.md").read_bytes() == expected
                text = "Done"
            if data.after_response:
                data.after_response(bool(self.servers))
            await self.agent.session_update(
                session_id,
                AgentMessageChunk(
                    session_update="agent_message_chunk",
                    content=TextContentBlock(type="text", text=text),
                ),
            )
            return NS(stop_reason="end_turn")

        async def close(self):
            pass

    monkeypatch.setattr(acp, "connect_to_agent", Connection)
    return data


def disable_direct(job):
    repo = job.services.provider_repo
    repo.update(repo.get_by_name("openai").id, enabled=False)


@pytest.mark.parametrize(
    ("runner", "mode"), [("codex", "read-only"), ("antigravity", "plan"), ("pi", "read-only")]
)
async def test_global_workspace_engine_without_direct_provider(job, runner, mode):
    engines.set_external_execution_engine(job.services.settings_repo, runner, model="selected")
    disable_direct(job)
    await job.manager.on_execution_engine_changed()
    result = await job.delegate()
    assert result["accepted"], result
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    org = job.tasks.runs.org
    snap = await org.drain(org.principal(job.owner), card.run_id)
    assert snap.status == "completed", snap.steps
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    [step] = card.execution_steps
    assert step.agent == job.expert and step.runner == runner and step.model == "selected"
    assert step.session_id.startswith("thr_") and card.external_runners == [runner]
    assert [(m, n) for m, _, n in job.calls] == [(mode, 0), (mode, 1)]
    assert job.early_reads == [True]
    assert (job.root / "start.md").read_bytes() == b"after"
    assert (await job.client.post(job.rpc_urls[0], json={"method": "tools/list"})).is_error
    assert (await job.delegate())["accepted"] and len(job.calls) == 2


@pytest.mark.parametrize("mode", ["read", "write"])
async def test_codex_workspace_confirmed_for_one_job_only(job, mode):
    engines.set_external_execution_engine(job.services.settings_repo, "codex", model="selected")
    disable_direct(job)
    await job.manager.on_execution_engine_changed()
    set_delegation(job.services.db, job.owner, job.wid, False)
    draft = await job.delegate()
    assert draft["workspaces"][0]["task_access"] and not job.calls and not job.copies
    job.readonly = mode == "read"
    body = {
        "source_id": job.tid,
        "proposal_id": draft["proposal_id"],
        "version": draft["version"],
        "workspace_modes": {job.wid: mode},
        "task_workspace_ids": [job.wid],
    }
    url = "/api/organization/chat-coordination/confirm"
    accepted = await job.client.post(url, headers=job.auth, json=body)
    assert accepted.status_code == 200, accepted.text
    org = job.tasks.runs.org
    run = accepted.json()["run_id"]
    snap = await org.drain(org.principal(job.owner), run)
    assert snap.status == "completed", snap.steps
    assert (job.root / "start.md").read_bytes() == (b"before" if job.readonly else b"after")
    assert job.copies[0].grant.task_only and job.copies[0].grant.mode == mode
    assert not authorized_workspaces(job.services.db, job.owner)
    again = await job.client.post(url, headers=job.auth, json=body)
    assert again.json()["run_id"] == run
    manual = {
        "source_id": job.tid,
        "command_id": "new-job",
        "instruction": TEXT,
        "execution": {"workspace_id": job.wid, "assistant": job.expert},
    }
    path = "/api/organization/chat-coordination"
    forged = await job.client.post(
        path, headers=job.auth, json={**manual, "task_workspace_ids": [job.wid]}
    )
    assert forged.status_code == 422
    assert (await job.client.post(path, headers=job.auth, json=manual)).status_code in {403, 409}
    assert len(job.tasks.personal_progress(job.owner, job.tid)) == 1
    assert len(job.calls) == 2
    assert (await job.client.post(job.rpc_urls[0], json={"method": "tools/list"})).is_error


async def test_workspace_team_uses_global_model_and_scopes_files_to_experts(job):
    job.team = True
    qa = await create_agent(job.client, job.auth, name="质量专家")
    engines.set_external_execution_engine(job.services.settings_repo, "codex", model="selected")
    disable_direct(job)
    await job.manager.on_execution_engine_changed()
    card = await job.tasks.coordinate(
        job.owner,
        job.tid,
        "安排工程专家和质量专家分别整理文件与核对清单",
        "multi",
        TaskOptions(workspace_id=job.wid, collaboration="team", assistant_ids=[job.expert, qa]),
        require_experts=True,
        source_message_id="multi",
    )
    org = job.tasks.runs.org
    snap = await org.drain(org.principal(job.owner), card.run_id)
    assert snap.status == "completed", snap.steps
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    assert {(s.runner, s.model) for s in card.execution_steps} == {("codex", "selected")}
    assert {s.agent for s in card.execution_steps if s.expert_name} == {job.expert, qa}
    assert [n for _, _, n in job.calls] == [0, 0, 1, 1, 0]


async def test_switch_during_probe_rejects_receipt(job):
    engines.set_external_execution_engine(job.services.settings_repo, "codex", model="selected")
    job.after_response = lambda _: engines.set_model_execution_engine(job.services.settings_repo)
    assert await job.delegate() == {"accepted": False, "reason": "workspace_engine_changed"}
    assert not job.tasks.personal_progress(job.owner, job.tid) and not job.copies


async def test_stale_native_workspace_request_cannot_bypass_global_codex(
    app_client, tmp_path, monkeypatch
):
    from tests.support.auth import auth_header, bootstrap_admin, seed_openai_provider

    client, server, home = app_client
    await bootstrap_admin(client, home)
    auth = await auth_header(client)
    await seed_openai_provider(client, auth)
    expert = await create_agent(client, auth, name="工程专家")
    manager = server.app_runtime.agent_registry
    owner = manager.get_row(expert).user_id
    engines.set_external_execution_engine(server.services.settings_repo, "codex", model="selected")
    await manager.on_execution_engine_changed()
    agent = manager.get_agent(expert)
    assert agent.config.managed_runner == "codex"

    async def unexpected_stream(self, request):
        yield {"type": "unexpected"}

    monkeypatch.setattr(type(agent), "stream", unexpected_stream)
    request = {
        "thread_id": "stale",
        "user": str(owner),
        "allowed_tools": ["ls"],
        "messages": [{"role": "user", "content": TEXT}],
        "configurable": {ASSIGNMENT_KEY: "stale"},
    }
    with (
        bind_assignment(NS(work=tmp_path, owner=owner), "stale", expert),
        pytest.raises(OctopError),
    ):
        async for _ in manager.stream(expert, request):
            pytest.fail("managed expert started a direct model")


async def test_revoked_workspace_cannot_merge_after_external_write(job):
    engines.set_external_execution_engine(job.services.settings_repo, "codex", model="selected")
    await job.manager.on_execution_engine_changed()

    def revoke(expert):
        if expert:
            set_delegation(job.services.db, job.owner, job.wid, False)

    job.after_response = revoke
    assert (await job.delegate())["accepted"]
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    org = job.tasks.runs.org
    snap = await org.drain(org.principal(job.owner), card.run_id)
    assert snap.status == "failed"
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    assert any(s.error == "workspace_revoked" for s in card.execution_steps)
    assert (job.root / "start.md").read_bytes() == b"before"


@pytest.mark.parametrize(
    ("failure", "reason"),
    [
        ("login", "external_auth_required"),
        ("missing", "model_unavailable"),
        ("disabled", "model_unavailable"),
        ("ping", "model_unavailable"),
    ],
)
async def test_no_receipt_or_workspace_before_model_check(job, monkeypatch, failure, reason):
    async def failed_probe(row, *, model_id):
        assert model_id == "gpt-4o"
        return {"ok": False}

    monkeypatch.setattr(probe, "probe_provider_row", failed_probe)
    if failure in {"login", "missing"}:
        engines.set_external_execution_engine(job.services.settings_repo, "codex", model="selected")
        if failure == "login":
            job.reply = "⚠ login required"
        else:
            job.model = "other"
    elif failure == "disabled":
        disable_direct(job)
    assert await job.delegate() == {"accepted": False, "reason": reason}
    assert not job.tasks.personal_progress(job.owner, job.tid) and not job.copies
    assert not job.tasks.runs.org.goals.list_for(job.owner)
    assert len(job.calls) == int(failure == "login")


async def test_legacy_manual_workspace_follows_global_and_rejects_missing_model(job):
    engines.set_external_execution_engine(job.services.settings_repo, "codex", model="unavailable")
    response = await job.client.post(
        "/api/organization/chat-coordination",
        headers=job.auth,
        json={
            "source_id": job.tid,
            "command_id": "old",
            "instruction": TEXT,
            "execution": {"workspace_id": job.wid, "mode": "direct"},
        },
    )
    assert response.status_code == 409, response.text
    assert response.json()["error"]["details"]["reason"] == "model_unavailable"
    assert not job.calls and not job.copies


@pytest.mark.parametrize(
    "case",
    ["match", "wrong_session", "unknown_call", "shell", "missing_flag", "remember", "finished"],
)
async def test_only_current_file_call_can_receive_single_approval(case):
    from unittest.mock import Mock

    from octop.infra.agents.teams.file_target import SERVER_NAME

    client = personal_acp.TextClient()
    client.session_id = "test"
    client.workspace_calls = set()
    client.turn = Mock()
    await client.session_update(
        "test",
        ToolCallStart(
            session_update="tool_call",
            tool_call_id="call",
            title=f"{SERVER_NAME}: ls",
            raw_input={"server": SERVER_NAME, "tool": "execute" if case == "shell" else "ls"},
        ),
    )
    if case == "finished":
        await client.session_update(
            "test",
            ToolCallProgress(
                session_update="tool_call_update", tool_call_id="call", status="completed"
            ),
        )
    params = {
        "session_id": "other" if case == "wrong_session" else "test",
        "tool_call": NS(tool_call_id="other" if case == "unknown_call" else "call"),
        "options": [NS(kind="allow_always", option_id="always")],
        "is_mcp_tool_approval": case != "missing_flag",
    }
    if case != "remember":
        params["options"].append(NS(kind="allow_once", option_id="once"))
    reply = await client.request_permission(**params)
    if case == "match":
        assert reply.outcome.option_id == "once"
        assert (await client.request_permission(**params)).outcome.outcome == "cancelled"
    else:
        assert reply.outcome.outcome == "cancelled"
        if case in {"missing_flag", "remember"}:
            assert client.error == "external_approval_unverified"


async def test_antigravity_mcp_format_and_isolated_state_reads(tmp_path):
    from unittest.mock import Mock

    from octop.infra.agents.teams.file_target import SERVER_NAME

    state = tmp_path / "state"
    schema_dir = state / "antigravity-cli" / "mcp" / SERVER_NAME
    schema_dir.mkdir(parents=True)
    schema = schema_dir / "ls.json"
    schema.write_text("{}", encoding="utf-8")
    spilled = state / "antigravity-cli" / "brain" / "sid-1" / ".system_generated" / "steps" / "12"
    spilled.mkdir(parents=True)
    output_txt = spilled / "output.txt"
    output_txt.write_text("match", encoding="utf-8")

    client = personal_acp.TextClient(state_dir=state)
    client.session_id = "test"
    client.workspace_calls = set()
    client.turn = Mock()

    # 1) agy MCP call format with PascalCase ServerName/ToolName
    await client.session_update(
        "test",
        ToolCallStart(
            session_update="tool_call",
            tool_call_id="agy-ls",
            title="MCP Tool ls",
            raw_input={"ServerName": SERVER_NAME, "ToolName": "ls", "Arguments": {"path": "."}},
        ),
    )
    assert not client.error and "agy-ls" in client.workspace_calls
    assert "agy-ls" in client.pending_approvals

    # 2) agy reading its own isolated schema JSON and spilled output.txt
    for cid, target in [("schema", schema), ("spill", output_txt)]:
        await client.session_update(
            "test",
            ToolCallStart(
                session_update="tool_call",
                tool_call_id=cid,
                title=f"File {target.name}",
                kind="read",
                raw_input={"Path": str(target)},
            ),
        )
        assert not client.error and cid in client.workspace_calls
        assert cid not in client.pending_approvals

    # 3) Foreign MCP server is blocked
    await client.session_update(
        "test",
        ToolCallStart(
            session_update="tool_call",
            tool_call_id="evil-mcp",
            title="MCP Tool ls",
            raw_input={"ServerName": "other-server", "ToolName": "ls", "Arguments": {}},
        ),
    )
    assert client.error == "external_tool_blocked"

    # 4) Arbitrary file read outside state dir is blocked
    client2 = personal_acp.TextClient(state_dir=state)
    client2.session_id = "test"
    client2.workspace_calls = set()
    client2.turn = Mock()
    outside = tmp_path / "secret.txt"
    outside.write_text("nope", encoding="utf-8")
    await client2.session_update(
        "test",
        ToolCallStart(
            session_update="tool_call",
            tool_call_id="evil-read",
            title="File secret.txt",
            kind="read",
            raw_input={"Path": str(outside)},
        ),
    )
    assert client2.error == "external_tool_blocked"

    # 5) Write to schema path is blocked
    client3 = personal_acp.TextClient(state_dir=state)
    client3.session_id = "test"
    client3.workspace_calls = set()
    client3.turn = Mock()
    await client3.session_update(
        "test",
        ToolCallStart(
            session_update="tool_call",
            tool_call_id="evil-write",
            title="Edit ls.json",
            kind="edit",
            raw_input={"Path": str(schema), "Content": "bad"},
        ),
    )
    assert client3.error == "external_tool_blocked"


async def test_antigravity_readonly_workspace_approval_through_handoff(job):
    job.readonly = True
    engines.set_external_execution_engine(
        job.services.settings_repo, "antigravity", model="selected"
    )
    disable_direct(job)
    await job.manager.on_execution_engine_changed()
    result = await job.delegate()
    assert result["accepted"], result
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    org = job.tasks.runs.org
    snap = await org.drain(org.principal(job.owner), card.run_id)
    assert snap.status == "completed", snap.steps
    assert (job.root / "start.md").read_bytes() == b"before"
    assert (await job.client.post(job.rpc_urls[0], json={"method": "tools/list"})).is_error


@pytest.mark.parametrize(
    "case",
    [
        "match",
        "id_only",
        "mcp_title",
        "tool_title",
        "different_tool_title",
        "read_kind",
        "empty_ls",
        "execute_mcp",
        "fetch_mcp",
        "shell_name",
        "shell_payload",
        "switch_mode",
        "wrong_session",
        "other_call",
        "foreign",
        "mismatch",
        "changed_args",
        "shell",
        "explicit_false",
        "remember",
        "completed",
        "failed",
        "no_mount",
        "title_only",
        "reused",
        "write",
        "conflicting_title",
        "changed_update",
        "wrong_runner",
        "finished_request",
    ],
)
async def test_antigravity_scoped_approval(tmp_path, case):
    from unittest.mock import Mock

    from octop.infra.agents.teams.file_target import SERVER_NAME

    client = personal_acp.TextClient(
        runner="codex" if case == "wrong_runner" else "antigravity", state_dir=tmp_path
    )
    client.session_id = "s"
    if case != "no_mount":
        client.workspace_calls = set()
    client.turn = Mock()
    raw = {"ServerName": SERVER_NAME, "ToolName": "ls", "Arguments": {"path": "."}}
    if case == "shell_payload":
        raw["CommandLine"] = "ls"
    if case == "empty_ls":
        raw["Arguments"] = None
    if case == "foreign":
        raw["ServerName"] = "other"
    if case == "write":
        raw["ToolName"] = "write_file"
    start = ToolCallStart(
        session_update="tool_call",
        tool_call_id="id",
        title=f"{SERVER_NAME}: ls",
        kind={
            "execute_mcp": "execute",
            "fetch_mcp": "fetch",
            "shell_name": "execute",
            "shell_payload": "execute",
            "switch_mode": "switch_mode",
        }.get(case),
        name="run_command" if case == "shell_name" else None,
        raw_input=None if case == "title_only" else raw,
    )
    await client.session_update("s", start)
    if case == "reused":
        await client.session_update("s", start)
    if case in {"completed", "failed", "changed_update"}:
        await client.session_update(
            "s",
            ToolCallProgress(
                session_update="tool_call_update",
                tool_call_id="id",
                status=case if case != "changed_update" else "pending",
                raw_input={**raw, "ToolName": "delete"} if case == "changed_update" else None,
            ),
        )
    request = {**raw}
    if case == "mismatch":
        request["ToolName"] = "delete"
    if case == "changed_args":
        request["Arguments"] = {"path": "other"}
    params = {
        "session_id": "other" if case == "wrong_session" else "s",
        "tool_call": acp.schema.ToolCallUpdate(
            tool_call_id="other" if case == "other_call" else "id",
            raw_input=None if case == "id_only" else request,
            kind={"shell": "execute", "read_kind": "read", "execute_mcp": "execute"}.get(
                case, "other"
            ),
            title={
                "conflicting_title": "Shell",
                "mcp_title": "MCP Tool ls",
                "tool_title": "ls",
                "different_tool_title": "MCP Tool delete",
            }.get(case),
            status="completed" if case == "finished_request" else "pending",
        ),
        "options": [NS(kind="allow_always", option_id="always")],
    }
    if case == "explicit_false":
        params["is_mcp_tool_approval"] = False
    if case != "remember":
        params["options"].append(NS(kind="allow_once", option_id="once"))
    reply = await client.request_permission(**params)
    if case in {
        "match",
        "id_only",
        "mcp_title",
        "tool_title",
        "read_kind",
        "execute_mcp",
        "fetch_mcp",
    }:
        assert reply.outcome.option_id == "once"
        assert (await client.request_permission(**params)).outcome.outcome == "cancelled"
    else:
        assert reply.outcome.outcome == "cancelled"


@pytest.mark.parametrize(
    ("tool", "args"),
    [
        ("ls", {"path": "."}),
        ("read_file", {"file_path": "start.md"}),
        ("edit_file", {"file_path": "start.md", "old_string": "before", "new_string": "after"}),
    ],
)
async def test_antigravity_workspace_execute_envelope(tmp_path, tool, args):
    """Antigravity 1.6.4 reports even file reads as execute on both ACP events."""
    from unittest.mock import Mock

    from octop.infra.agents.teams.file_target import SERVER_NAME

    client = personal_acp.TextClient(runner="antigravity", state_dir=tmp_path)
    client.session_id = "s"
    client.workspace_calls = set()
    client.file_tools = FILE_TOOLS
    client.turn = Mock()
    fields = {
        "tool_call_id": "id",
        "kind": "execute",
        "name": "call_mcp_tool",
        "title": f"MCP Tool {tool}",
        "raw_input": {"ServerName": SERVER_NAME, "ToolName": tool, "Arguments": args},
    }
    await client.session_update("s", ToolCallStart(session_update="tool_call", **fields))
    reply = await client.request_permission(
        session_id="s",
        tool_call=acp.schema.ToolCallUpdate(**fields),
        options=[NS(kind="allow_once", option_id="once")],
    )
    assert reply.outcome.option_id == "once"


async def test_live_tool_activity_is_scoped_to_running_step(job):
    engines.set_external_execution_engine(job.services.settings_repo, "codex", model="selected")
    disable_direct(job)
    await job.manager.on_execution_engine_changed()
    seen = []

    def inspect_progress(has_workspace):
        if has_workspace:
            [card] = job.tasks.personal_progress(job.owner, job.tid)
            [step] = card.execution_steps
            seen.append(step.model_dump().get("workspace_activity"))

    job.after_response = inspect_progress
    assert (await job.delegate())["accepted"]
    [card] = job.tasks.personal_progress(job.owner, job.tid)
    org = job.tasks.runs.org
    snap = await org.drain(org.principal(job.owner), card.run_id)
    assert snap.status == "completed"
    assert seen == [{"count": 2, "last_tool": "edit_file"}]
    [done] = job.tasks.personal_progress(job.owner, job.tid)
    assert "workspace_activity" not in done.execution_steps[0].model_dump()
