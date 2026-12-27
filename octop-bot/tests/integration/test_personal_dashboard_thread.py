"""One ordinary dashboard DM per owned OTeam assistant. Preserve explicit histories."""

import asyncio

import pytest

from octop.api.routers.chat.turn import resolve_thread_id
from octop.infra.db.repos.thread_messages import ThreadMessageInput
from octop.infra.gateway.slash import BufferSink, SlashCommand, build_default_dispatcher
from octop.infra.gateway.slash.ctx import SlashCtx
from tests.integration import test_chief_handoffs as handoffs
from tests.support.auth import create_agent, create_user

chief = handoffs.chief


@pytest.fixture
def dm(chief):
    client, server, auth, _, row, _ = chief
    registry = server.app_runtime.gateway.thread_registry
    key = registry.dashboard_key(agent_id=row.agent_id, user_id=row.user_id)
    return client, auth, server, registry, row, key, f"/api/agents/{row.agent_id}"


def history(dm, *, active=0, key=None, contributed=False):
    _, _, server, registry, row, sk, _ = dm
    tid = registry.create_thread(
        agent_id=row.agent_id,
        user_id=row.user_id,
        channel_type="dashboard",
        session_key=key or sk,
        last_active=active,
    )
    if active:
        server.services.thread_message_repo.append_if_ready(
            tid, [ThreadMessageInput("q", "human", '{"content":"old"}', active)]
        )
    if contributed:
        registry.set_contributed(tid, True)
    return tid


async def test_atomic_personal_first_open_and_expert_control(dm):
    client, auth, _, registry, row, sk, base = dm
    responses = await asyncio.gather(
        *(
            client.put(f"{base}/personal-thread", headers=auth)
            if i % 2
            else client.post(f"{base}/threads", headers=auth)
            for i in range(8)
        )
    )
    assert [r.status_code for r in responses] == [201, 200] * 4
    tid = responses[0].json()["thread_id"]
    assert responses[1].json() == {"thread_id": tid}
    assert all(r.json()["thread_id"] == tid for r in responses)
    assert registry.get_bound_thread_id(sk) == tid
    assert [r.thread_id for r in registry.list_threads_for_session(session_key=sk)] == [tid]
    expert = await create_agent(client, auth, name="普通专家")
    other = f"/api/agents/{expert}"
    opened = await client.put(f"{other}/personal-thread", headers=auth)
    assert opened.status_code == 200
    first = await client.post(f"{other}/threads", headers=auth)
    second = await client.post(f"{other}/threads", headers=auth)
    assert first.json()["thread_id"] == second.json()["thread_id"] == opened.json()["thread_id"]
    assert first.json()["thread_id"] != tid


@pytest.mark.parametrize("active_bound", [False, True])
async def test_migrate_existing_once_and_preserve_explicit_legacy_dm(dm, active_bound):
    client, auth, _, registry, row, sk, base = dm
    bound = history(dm, active=10 if active_bound else 0)
    registry.update_title(bound, "有标题也未必有消息")
    latest = history(dm, active=20)
    history(dm, active=40, contributed=True)
    history(dm, active=50, key=sk.removesuffix("dm") + "assignment-123")
    await registry.rebind(session_key=sk, agent_id=row.agent_id, thread_id=bound)
    expected, legacy = (bound, latest) if active_bound else (latest, bound)
    args = {
        "agent_id": row.agent_id,
        "user_id": row.user_id,
        "thread_registry": registry,
        "session_key": None,
    }
    assert await resolve_thread_id(**args, thread_id=None, bot_browser=True) == (expected, sk)
    opened = await client.put(f"{base}/personal-thread", headers=auth)
    assert opened.json() == {"thread_id": expected}
    assert await resolve_thread_id(**args, thread_id=legacy, bot_browser=True) == (legacy, sk)
    registry.touch_last_active(legacy)
    assert (
        await client.patch(f"{base}/session", headers=auth, json={"thread_id": legacy})
    ).is_success
    assert registry.get_bound_thread_id(sk) == expected
    assert (await client.post(f"{base}/threads", headers=auth)).json() == {
        "thread_id": expected,
        "session_key": sk,
    }
    assert registry.get_thread(legacy) is not None


async def test_personal_panels_slash_new_and_fork(dm):
    client, auth, _, registry, row, sk, base = dm
    panel = await client.post(f"{base}/threads?rebind=false", headers=auth)
    pid = panel.json()["thread_id"]
    assert registry.get_bound_thread_id(sk) is None
    registry.touch_last_active(pid)
    primary = (await client.post(f"{base}/threads", headers=auth)).json()["thread_id"]
    assert primary != pid
    ctx = SlashCtx(
        agent_id=row.agent_id,
        user_id=row.user_id,
        channel_type="dashboard",
        session_key=sk,
        thread_registry=registry,
    )
    sink = BufferSink()
    await build_default_dispatcher().handle(SlashCommand("new", "不可覆盖"), ctx, sink)
    assert registry.get_bound_thread_id(sk) == primary
    assert registry.get_thread(primary).title is None
    assert sink.lines
    fork = await client.post(
        f"{base}/threads/{primary}/fork", headers=auth, json={"message_id": "q"}
    )
    assert fork.status_code == 403
    assert [r.thread_id for r in registry.list_threads_for_session(session_key=sk)] == [primary]


async def test_shared_or_deleted_canonical_is_replaced_without_resurrecting(dm):
    client, auth, _, registry, _, sk, base = dm

    async def get():
        response = await client.put(f"{base}/personal-thread", headers=auth)
        assert response.status_code == 200
        return response.json()["thread_id"]

    a = await get()
    registry.set_contributed(a, True)
    b = await get()
    assert a != b and registry.get_thread(a).contributed
    registry.delete_thread(b)
    c = await get()
    assert len({a, b, c}) == 3
    assert registry.get_thread(b) is None and registry.get_bound_thread_id(sk) == c


async def test_independent_connections_share_one_first_open(dm):
    from octop.infra.db.pool import SqlitePool
    from octop.infra.gateway.personal_threads import resolve_personal_thread

    _, _, server, registry, row, sk, _ = dm
    connections = [SqlitePool(server.services.db.path) for _ in range(4)]
    try:
        ids = await asyncio.gather(
            *(
                asyncio.to_thread(resolve_personal_thread, db, row.agent_id, row.user_id, sk)
                for db in connections
            )
        )
        assert len(set(ids)) == 1 and ids[0]
        assert registry.get_bound_thread_id(sk) == ids[0]
        assert len(registry.list_threads_for_session(session_key=sk)) == 1
        assert server.services.thread_message_repo.projection_status(ids[0]) == "ready"
    finally:
        for db in connections:
            db.close()


async def test_failed_binding_rolls_back_then_recovers(dm, monkeypatch):
    from octop.infra.db.repos.sessions import SessionRepo

    _, _, _, registry, row, sk, _ = dm

    def failed_upsert(*args, **kwargs):
        raise RuntimeError("binding failed")

    with monkeypatch.context() as patch:
        patch.setattr(SessionRepo, "upsert", failed_upsert)
        with pytest.raises(RuntimeError, match="binding failed"):
            await registry.personal_thread(row.agent_id, row.user_id, sk)
    assert not registry.list_threads_for_session(session_key=sk)
    tid = await registry.personal_thread(row.agent_id, row.user_id, sk)
    assert tid and tid == registry.get_bound_thread_id(sk)


async def test_unbound_auto_approved_legacy_panel_is_not_adopted(dm):
    client, auth, server, registry, _, sk, base = dm
    good = history(dm, active=1)
    for i, policy in enumerate(
        ('{"mode":"allow_all"}', '{"mode":"allow_tools","tools":["execute"]}')
    ):
        panel = history(dm, active=10 + i)
        server.services.thread_repo.update_composer(panel, hitl_policy=policy)
    response = await client.put(f"{base}/personal-thread", headers=auth)
    assert response.json() == {"thread_id": good}
    assert registry.get_bound_thread_id(sk) == good


async def test_explicit_history_and_implicit_dm_deliver_to_separate_origins(dm, monkeypatch):
    from langchain_core.messages import AIMessage

    from tests.support.http import chat_ws_path, ws_connect

    client, auth, server, registry, row, sk, base = dm
    primary = (await client.put(f"{base}/personal-thread", headers=auth)).json()["thread_id"]
    old = history(dm)
    seen = []

    async def stream(request):
        seen.append(request["thread_id"])
        yield {"type": "token", "node": "agent", "content": "OK"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="OK")]}}

    manager = server.app_runtime.agent_registry
    monkeypatch.setattr(manager.get_agent(row.agent_id), "stream", stream)
    for target in ({"thread_id": old}, {}):
        async with ws_connect(client._octop_app, chat_ws_path(row.agent_id, auth)) as ws:
            await ws.send_json(
                {
                    "type": "user_turn",
                    "model": "openai/gpt-4o",
                    "bot_browser": True,
                    "text": "只回答",
                    **target,
                }
            )
            frames = await ws.drain_turn()
            assert not [f for f in frames if f["type"] == "error"]
    assert seen == [old, primary]
    assert registry.get_bound_thread_id(sk) == primary


async def test_bound_personal_turn_needs_no_write_transaction(dm, monkeypatch):
    client, auth, server, registry, row, sk, base = dm
    tid = (await client.put(f"{base}/personal-thread", headers=auth)).json()["thread_id"]
    with monkeypatch.context() as patch:
        patch.setattr(server.services.db, "transaction", lambda: pytest.fail("must be read only"))
        assert await registry.personal_thread(row.agent_id, row.user_id, sk) == tid
    server.services.settings_repo.set(f"octop_bot:chief:{row.user_id}", "someone-else")
    assert (await client.put(f"{base}/personal-thread", headers=auth)).status_code == 403


@pytest.mark.parametrize("kind", ["expert", "managed"])
async def test_owned_stopped_expert_has_one_dm_and_independent_assignments(dm, kind):
    client, auth, server, registry, row, _, _ = dm
    aid = f"stopped-{kind}"
    server.services.agent_repo.create(agent_id=aid, name=aid, user_id=row.user_id, kind=kind)
    server.services.agent_repo.set_shared(aid, True)
    server.services.agent_repo.set_state(aid, "stopped")
    base = f"/api/agents/{aid}"
    key = registry.dashboard_key(agent_id=aid, user_id=row.user_id)
    assignments = []
    for n in range(2):
        tid = f"thr_assignment_{n}"
        assignment_key = registry.make_key(
            agent_id=aid,
            channel_type="dashboard",
            channel_subject_id=str(row.user_id),
            channel_chat_type=f"assignment-{tid}",
        )
        registry.create_thread(
            thread_id=tid,
            agent_id=aid,
            user_id=row.user_id,
            channel_type="dashboard",
            session_key=assignment_key,
            last_active=100 + n,
        )
        server.services.thread_message_repo.append_if_ready(
            tid, [ThreadMessageInput(f"report-{n}", "ai", '{"content":"report"}', 100 + n)]
        )
        assignments.append(tid)
    panel = (await client.post(f"{base}/threads?rebind=false", headers=auth)).json()
    assert panel["session_key"] != key
    results = await asyncio.gather(
        *(client.put(f"{base}/personal-thread", headers=auth) for _ in range(4))
    )
    assert all(r.status_code == 200 for r in results)
    [primary] = {r.json()["thread_id"] for r in results}
    assert primary not in [panel["thread_id"], *assignments]
    assert registry.get_bound_thread_id(key) == primary
    for n, tid in enumerate(assignments):
        assert registry.get_thread(tid).session_key.endswith(f":assignment-{tid}")
        assert server.services.thread_message_repo.anchored_message(tid, None, f"report-{n}")
    assert [r.thread_id for r in registry.list_threads_for_session(session_key=key)] == [primary]


async def test_excludes_other_owners_teams_bridge_and_standalone_accounts(dm):
    client, auth, server, _, row, _, _ = dm
    other = await create_user(client, auth, username="unconfigured")
    standalone = await create_agent(client, other, name="独立助手")
    server.services.agent_repo.set_shared(standalone, True)

    async def multi(agent, headers):
        base = f"/api/agents/{agent}"
        assert (await client.put(f"{base}/personal-thread", headers=headers)).status_code == 403
        created = [await client.post(f"{base}/threads", headers=headers) for _ in range(2)]
        assert all(r.status_code == 201 for r in created)
        assert len({r.json()["thread_id"] for r in created}) == 2

    await multi(standalone, other)
    await multi(standalone, auth)
    for aid, kind in (("team-owned", "team"), ("bridge:external", "expert")):
        server.services.agent_repo.create(agent_id=aid, name=aid, user_id=row.user_id, kind=kind)
        await multi(aid, auth)


async def test_direct_expert_ws_uses_fixed_dm_with_or_without_browser_flag(dm, monkeypatch):
    from langchain_core.messages import AIMessage

    from tests.support.http import chat_ws_path, ws_connect

    client, auth, server, registry, row, _, _ = dm
    agent = await create_agent(client, auth, name="直接对话助手")
    key = registry.dashboard_key(agent_id=agent, user_id=row.user_id)
    seen = []
    gateway = server.app_runtime.gateway
    push = gateway.ws_hub.push_to_thread
    ready = []

    async def capture(thread_id, frame):
        if frame["type"] == "done":
            # A client may reconnect and send the next prompt as soon as it sees done.
            ready.append(
                not gateway.ws_hub.is_turn_active(thread_id)
                and not gateway.steer.is_active(thread_id)
            )
        await push(thread_id, frame)

    monkeypatch.setattr(gateway.ws_hub, "push_to_thread", capture)

    async def stream(request):
        seen.append(request["thread_id"])
        yield {"type": "token", "node": "agent", "content": "OK"}
        yield {"type": "state_snapshot", "data": {"messages": [AIMessage(content="OK")]}}

    monkeypatch.setattr(server.app_runtime.agent_registry.get_agent(agent), "stream", stream)
    for extra in ({"session_key": f"{key}-client-tab"}, {"bot_browser": True}, {}):
        async with ws_connect(client._octop_app, chat_ws_path(agent, auth)) as ws:
            await ws.send_json(
                {"type": "user_turn", "model": "openai/gpt-4o", "text": "你好", **extra}
            )
            frames = await ws.drain_turn()
            assert not [f for f in frames if f["type"] == "error"]
    assert ready == [True, True, True]
    assert len(set(seen)) == 1 and len(seen) == 3
    assert registry.get_bound_thread_id(key) == seen[0]
    opened = await client.put(f"/api/agents/{agent}/personal-thread", headers=auth)
    assert opened.json() == {"thread_id": seen[0]}


async def test_internal_job_can_bind_historical_thread_without_changing_default(dm):
    client, auth, _, registry, row, sk, base = dm
    primary = (await client.put(f"{base}/personal-thread", headers=auth)).json()["thread_id"]
    old = history(dm, active=10)
    # The same method is used for a cron delivery pinned to an existing thread.
    await registry.rebind(
        session_key=sk, thread_id=old, agent_id=row.agent_id, acting_user_id=row.user_id
    )
    assert registry.get_bound_thread_id(sk) == old
    assert (await client.put(f"{base}/personal-thread", headers=auth)).json() == {
        "thread_id": primary
    }
    assert registry.get_bound_thread_id(sk) == primary
