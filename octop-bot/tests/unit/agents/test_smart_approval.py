import sys
from types import SimpleNamespace as NS

import pytest

from octop.infra.agents.acp import smart_approval as smart
from octop.infra.agents.acp.turn import attach_managed_turn
from octop.infra.agents.security.hitl_session import parse_hitl_session_policy


def test_smart_is_never_a_blanket_approval():
    policy = parse_hitl_session_policy('{"mode":"smart","tools":["execute"]}')
    assert policy.to_dict() == {"mode": "smart"}
    assert not policy.allows("execute")


@pytest.mark.parametrize(
    "cmd",
    [
        "touch marker",
        "/bin/ls; touch marker",
        "/bin/ls > marker",
        "/bin/ls $(touch marker)",
        "/bin/ls\ntouch marker",
        "python3 -c 'print(1)'",
        "/usr/bin/head ../secret.md",
        "/usr/bin/head .env",
        "/usr/bin/head /etc/passwd",
        "/bin/ls -la && curl example.org",
        smart._PREFIX + " agy 5; exit",
    ],
)
def test_unknown_commands_wait(cmd, tmp_path):
    call = NS(kind="execute", title="/bin/ls", raw_input={"CommandLine": cmd})
    assert not smart.safe_read(call, str(tmp_path))


def test_read_scope(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    file = docs / "file.md"
    file.write_text("ok")
    link = tmp_path / "link.md"
    try:
        link.symlink_to(file)
    except OSError as exc:
        if sys.platform != "win32" or exc.winerror != 1314:
            raise
        import _winapi

        _winapi.CreateJunction(str(docs), str(tmp_path / "alias"))
        link = tmp_path / "alias" / file.name
    assert link.samefile(file)
    for cmd, expected in [
        ("/bin/ls -la", True),
        ("/usr/bin/head docs/file.md", True),
        (f"/usr/bin/head {link.relative_to(tmp_path).as_posix()}", False),
    ]:
        call = NS(kind="execute", raw_input={"CommandLine": cmd})
        assert smart.safe_read(call, str(tmp_path)) is expected
        call.raw_input["Cwd"] = "/"
        assert not smart.safe_read(call, str(tmp_path))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("policy", "user", "expected"),
    [
        ("smart", 1, True),
        ("smart", 2, False),
        ("ask", 1, False),
        ("allow_all", 1, False),
    ],
)
async def test_private_turn(policy, user, expected):
    thread = NS(
        user_id=1,
        agent_id="chief",
        channel_type="dashboard",
        hitl_policy='{"mode":"' + policy + '"}',
    )
    manager = NS(
        _config=NS(
            bind_host="127.0.0.1", port=8000, tls=NS(enabled=False, cert_file="", key_file="")
        ),
        get_row=lambda _: NS(kind="expert"),
        effective_managed_runner=lambda _: "antigravity",
        _hitl_session_store=NS(_repo=NS(get=lambda _: thread)),
        _repos=NS(settings_repo=NS(get=lambda _: "chief")),
        _user_is_admin=lambda _: True,
    )
    request = {"user": str(user), "thread_id": "test-smart-private"}
    await attach_managed_turn(manager, "chief", request)
    cfg = request["configurable"]
    assert smart.consume(request["thread_id"]) is expected
    assert not smart.consume(request["thread_id"])
    assert ("智能审批" in cfg.get("acp_prompt_note", "")) is expected
    assert cfg["acp_permission_mode"] == ("yolo" if policy == "allow_all" else "ask")


def test_guarded_profile_is_separate_and_refuses_changed_settings(tmp_path):
    import json

    from octop_harness.acp.models import ACPRunnerConfig

    root = tmp_path / "antigravity"
    original = ACPRunnerConfig(args=["acp", "--gemini-dir", str(root)])
    guarded = smart.guarded_runner(original)
    assert original.args[-1] == str(root)
    assert guarded.args[-1] != str(root)
    settings = tmp_path / "antigravity-smart/antigravity-cli/settings.json"
    rules = json.loads(settings.read_text())["permissions"]["ask"]
    assert {"command(*)", "write_file(*)", "mcp(*)"} <= set(rules)
    assert smart.guarded_runner(original).args == guarded.args
    settings.write_text("{}")
    with pytest.raises(ValueError, match="settings changed"):
        smart.guarded_runner(original)


@pytest.mark.asyncio
async def test_read_only_uses_single_approval_and_edit_waits(tmp_path):
    import asyncio

    from acp.schema import ToolCallUpdate
    from octop_harness.acp.client import ACPHostedClient
    from octop_harness.acp.models import ACPRunnerConfig

    from octop.infra.agents.acp.permissions import install_acp_permission_queue

    install_acp_permission_queue()
    client = ACPHostedClient(
        runner_name="antigravity", runner_config=ACPRunnerConfig(), cwd=str(tmp_path)
    )

    async def on_message(*args):
        pass

    client.start_prompt(on_message)
    client._octop_smart = True
    options = [
        {"kind": "allow_always", "optionId": "always"},
        {"kind": "allow_once", "optionId": "once"},
        {"kind": "reject_once", "optionId": "reject"},
    ]
    call = ToolCallUpdate(tool_call_id="r", kind="execute", raw_input={"CommandLine": "/bin/ls"})
    result = await asyncio.wait_for(client.request_permission(options, "s", call), 1)
    assert result.outcome.option_id == "once"
    edit = ToolCallUpdate(tool_call_id="w", kind="edit", title="/bin/ls")
    task = asyncio.create_task(client.request_permission(options, "s", edit))
    await asyncio.sleep(0)
    assert client.pending_permission is not None
    client.resolve_permission("reject")
    await task


def test_safe_read_allows_shared_roots(tmp_path):
    own = tmp_path / "own"
    shared = tmp_path / "shared"
    outside = tmp_path / "outside"
    own.mkdir()
    shared.mkdir()
    outside.mkdir()
    (shared / "notes.md").write_text("hi")
    (outside / "secret.md").write_text("no")

    def read_request(path):
        return NS(
            kind="execute",
            raw_input={"CommandLine": f"/usr/bin/head {path}", "Cwd": str(shared)},
        )

    roots = (str(shared),)
    assert not smart.safe_read(read_request("notes.md"), str(own))
    assert smart.safe_read(read_request("notes.md"), str(own), extra_roots=roots)
    assert not smart.safe_read(read_request("../outside/secret.md"), str(own), extra_roots=roots)
    if sys.platform != "win32":
        assert smart.safe_read(read_request(shared / "notes.md"), str(own), extra_roots=roots)
    assert not smart.safe_read(read_request(outside / "secret.md"), str(own), extra_roots=roots)


@pytest.mark.asyncio
async def test_chief_turn_attaches_shared_workspaces(tmp_path):
    own = tmp_path / "chief"
    proj = tmp_path / "proj"
    priv = tmp_path / "priv"
    own.mkdir()
    proj.mkdir()
    priv.mkdir()
    ws_map = {"chief": own, "dev": proj, "secret": priv}
    rows = [
        NS(agent_id="chief", kind="expert", enabled=True, config_json="{}"),
        NS(agent_id="dev", kind="expert", enabled=True, config_json="{}"),
        NS(
            agent_id="secret",
            kind="expert",
            enabled=True,
            config_json='{"octop_bot":{"private":true}}',
        ),
    ]
    manager = NS(
        _config=NS(
            bind_host="127.0.0.1", port=8000, tls=NS(enabled=False, cert_file="", key_file="")
        ),
        get_row=lambda aid: next((r for r in rows if r.agent_id == aid), None),
        effective_managed_runner=lambda _: "antigravity",
        resolve_workspace_dir=lambda aid, persist_if_missing=False: ws_map[aid],
        _hitl_session_store=NS(_repo=NS(get=lambda _: None)),
        _repos=NS(
            settings_repo=NS(get=lambda _: "chief"),
            agent_repo=NS(list_by_user=lambda _uid, include_disabled=False: rows),
        ),
        _user_is_admin=lambda _: True,
    )
    request = {"user": "1", "thread_id": "test-chief-shared"}
    await attach_managed_turn(manager, "chief", request)
    cfg = request["configurable"]
    assert "octop-team-workspace" in cfg.get("acp_mcp_servers", {})
    note = cfg.get("acp_prompt_note", "")
    assert str(proj.resolve()) in note
    assert str(priv.resolve()) not in note
    assert smart.consume_shared_roots("test-chief-shared") == (str(proj.resolve()),)


@pytest.mark.parametrize(("kind", "expected"), [("expert", True), ("managed", False)])
async def test_smart_pi_only_for_the_forced_builtin_engine(kind, expected):
    from octop.infra.agents.acp.turn_smart_approval import apply_smart_approval

    tid = "private-pi"
    thread = NS(
        user_id=1, agent_id="chief", channel_type="dashboard", hitl_policy='{"mode":"smart"}'
    )
    manager = NS(
        get_row=lambda _: NS(kind=kind),
        _hitl_session_store=NS(_repo=NS(get=lambda _: thread)),
        _repos=NS(settings_repo=NS(get=lambda _: "chief")),
        _user_is_admin=lambda _: True,
    )
    cfg = {}
    apply_smart_approval(manager, "chief", {}, cfg, None, runner="pi", tid=tid, user_id=1)
    assert smart.consume(tid) is expected
    if expected:
        assert cfg == {"acp_session_mode": "default", "acp_permission_mode": "ask"}


def test_pi_smart_file_reads_do_not_approve_secrets_or_commands(tmp_path):
    def check(name, args):
        return smart.pi_safe_read(NS(kind="read", title=name, raw_input=args), str(tmp_path))

    (tmp_path / "demo.py").write_text("ok")
    (tmp_path / ".env").write_text("secret")
    assert check("read", {"path": "demo.py", "limit": 10})
    assert not check("read", {"path": ".env"})
    assert not check("read", {"path": "../demo.py"})
    assert not check("read", {"path": "demo.py", "command": "other"})
    assert not check("bash", {"command": "cat demo.py"})
    assert not check("edit", {"path": "demo.py"})
