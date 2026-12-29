"""App-scoped capabilities using real permissions, transactions and release snapshots."""

import pytest
from tests.unit.api.test_workspace_apps import (
    HTML,
    PATH,
    change,
    create,
)
from tests.unit.api.test_workspace_apps import (
    hub as hub,
)
from tests.unit.api.test_workspace_apps import (
    store as store,
)
from tests.unit.api.test_workspace_apps import (
    workspace_server as workspace_server,
)


def publish(store, **kwargs):
    key = create(store, **kwargs)["id"]
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    store.sign_in(store.owner)
    return f"{PATH}/{key}"


def call(store, path, op="list", table="contracts", version=1, **kwargs):
    return store.client.post(
        path + "/runtime", json={"version": version, "action": {"op": op, "table": table, **kwargs}}
    )


def grant(store, path, **kwargs):
    store.sign_in(store.admin)
    response = store.client.put(path + "/access", json={"revision": 0, **kwargs})
    assert response.is_success, response.text
    return response.json()


def test_shared_data_lifecycle_permissions_and_stale_updates(store):
    path = publish(store)
    created = call(store, path, "insert", data={"title": "待交付", "amount": 3})
    assert created.status_code == 200, created.text
    row = created.json()["rows"][0]
    ref = {"id": row["id"], "revision": 1}
    assert row["data"]["amount"] == 3
    assert not call(store, publish(store)).json()["rows"]
    store.sign_in(store.other)
    assert call(store, path).json()["rows"] == [row]
    assert call(store, path, "delete", **ref).status_code == 403
    assert store.client.get(path + "/access").status_code == 403
    assert store.client.put(path + "/access", json={"revision": 0}).status_code == 403
    assert grant(store, path, members="none", writers=[store.other.username])["revision"] == 1
    assert store.client.put(path + "/access", json={"revision": 0}).status_code == 409
    store.sign_in(store.other)
    updated = call(store, path, "update", data={"title": "已交付"}, **ref)
    assert updated.json()["rows"][0]["revision"] == 2
    assert call(store, path, "update", data={"title": "冲突"}, **ref).status_code == 409
    assert call(store, path, "delete", **ref).status_code == 409
    assert call(store, path, "delete", id=row["id"], revision=2).is_success
    assert not call(store, path).json()["rows"]
    grant(store, path, members="none", revision=1)
    store.sign_in(store.other)
    assert path.rsplit("/", 1)[1] not in [x["id"] for x in store.client.get(PATH).json()["apps"]]
    for suffix in ("/page", "/document"):
        assert store.client.get(path + suffix).status_code == 404
    assert call(store, path).status_code == 404


def test_draft_does_not_touch_production_and_old_frames_lose_access(store):
    key = create(store)["id"]
    path = f"{PATH}/{key}"
    assert call(store, path, "insert", version=0, data={"name": "testing"}).is_success
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    assert call(store, path, version=0).status_code == 403
    assert call(store, path).status_code == 409
    assert change(store, key, "approve", 1).is_success
    assert not call(store, path).json()["rows"]
    assert call(store, path, "insert", data={"name": "live"}).is_success
    store.sign_in(store.owner)
    assert call(store, path, version=0).json()["rows"][0]["data"]["name"] == "testing"
    assert change(store, key, "submit", 1, expected=HTML).is_success
    assert call(store, path, version=2).status_code == 409
    store.sign_in(store.admin)
    assert change(store, key, "approve", 2).is_success
    assert call(store, path).status_code == 409
    assert call(store, path, version=2).json()["rows"][0]["data"]["name"] == "live"
    assert change(store, key, "pause", 2).is_success
    assert call(store, path, version=2).status_code == 409


def test_external_cannot_use_internal_runtime_even_as_admin(store):
    path = publish(store, audience="external", template="feedback")
    store.sign_in(store.admin)
    assert call(store, path).status_code == 403
    assert store.client.get(path + "/access").status_code == 403
    assert store.client.put(path + "/access", json={"revision": 0}).status_code == 403


def test_bounded_table_paging_and_aggregation(store):
    path = publish(store)
    for amount in [5, -3, 8]:
        assert call(store, path, "insert", data={"amount": amount}).is_success
    first = call(store, path, limit=2).json()
    assert len(first["rows"]) == 2 and first["cursor"]
    last = call(store, path, after=first["cursor"]).json()
    assert len(last["rows"]) == 1 and not last["cursor"]
    assert call(store, path, "summary", field="amount").json()["summary"] == {"count": 3, "sum": 10}
    assert call(store, path, "insert", table="source", data={"x": 1}).status_code == 403
    for bad in ["other.table", "a/b", "x" * 60, ""]:
        assert call(store, path, table=bad).status_code == 422
    assert call(store, path, "insert", data={"bad": "合" * 4000}).status_code == 422
    assert call(store, path, "insert", data={"x": "\0"}).status_code == 422
    assert call(store, path, "insert", data={"x": 2}, app_id="other").status_code == 422
    assert call(store, path, "eval").status_code == 422
    assert call(store, path, limit=101).status_code == 422


@pytest.mark.parametrize(
    "url",
    [
        "http://example.com",
        "https://localhost/x",
        "https://127.0.0.1",
        "https://a:b@example.com/x",
        "https://example.com/?token=test",
    ],
)
def test_disallow_unsafe_data_sources(store, url):
    path = publish(store)
    store.sign_in(store.admin)
    assert store.client.put(path + "/access", json={"revision": 0, "url": url}).status_code == 422


def test_opt_in_events_and_protected_source_sync(store, monkeypatch):
    import httpx

    from octop.infra.workspace_apps import sources

    path = publish(store)
    event = {"version": 1, "data": {"number": "X123"}}
    assert store.client.post(path + "/ingest", json=event).status_code == 403
    url = "https://api.example.org/orders"
    result = grant(
        store, path, url=url, token="secret-never-echo", interval_minutes=10, ingest=True
    )
    assert result["has_token"] and "secret-never-echo" not in str(result)
    assert "secret-never-echo" not in store.client.get(path + "/access").text
    assert "secret-never-echo" not in str(
        store.services.app_runtime_repo.access(path.split("/")[-1])
    )
    changed = {"revision": 1, "url": url + "/new"}
    assert store.client.put(path + "/access", json=changed).status_code == 400
    assert store.client.post(path + "/ingest", json=event).is_success
    assert call(store, path, table="events").json()["rows"][0]["data"] == event["data"]
    store.sign_in(store.other)
    assert store.client.post(path + "/ingest", json=event).status_code == 403
    assert store.client.post(path + "/sync", json={"version": 1}).status_code == 403
    store.sign_in(store.admin)
    responses = [[{"id": "C123"}], [{"id": "secret-never-echo"}], [{"id": 1}, "bad"]]

    async def fetch(method, target, **kwargs):
        assert (method, target) == ("GET", url)
        assert kwargs["headers"]["Authorization"] == "Bearer secret-never-echo"
        assert kwargs["max_bytes"] <= 1024 * 1024
        return httpx.Response(200, json=responses.pop(0))

    monkeypatch.setattr(sources, "safe_request", fetch)
    now = [2000000000]
    monkeypatch.setattr(sources, "now_ts", lambda: now[0])

    def sync():
        return store.client.post(path + "/sync", json={"version": 1})

    assert sync().is_success
    assert sync().status_code == 409
    for _ in range(2):
        now[0] += 60
        response = sync()
        assert response.status_code == 502 and "secret-never-echo" not in response.text
        assert call(store, path, table="source").json()["rows"][0]["data"] == {"id": "C123"}
    assert store.client.get(path + "/access").json()["last_status"] == "failed"
    assert not store.client.put(path + "/access", json={**changed, "token": ""}).json()["has_token"]


def test_background_sync_claims_once_and_rechecks_paused_state(store, monkeypatch):
    import asyncio

    import httpx

    from octop.infra.workspace_apps import sources

    path = publish(store)
    key = path.split("/")[-1]
    grant(store, path, url="https://api.example.org/list", interval_minutes=10)
    monkeypatch.setattr(sources, "now_ts", lambda: 2000000000)
    seen = []

    async def fetch(*args, **kwargs):
        seen.append(args)
        return httpx.Response(200, json=[{"value": 1}])

    monkeypatch.setattr(sources, "safe_request", fetch)

    async def race():
        await asyncio.gather(sources.sync_due(store.services), sources.sync_due(store.services))

    asyncio.run(race())
    assert len(seen) == 1
    assert call(store, path, table="source").json()["rows"][0]["data"] == {"value": 1}
    assert change(store, key, "pause", 1).is_success
    monkeypatch.setattr(sources, "now_ts", lambda: 2000001000)
    asyncio.run(race())
    assert len(seen) == 1


def test_expert_requires_opt_in_own_agent_and_published_version(store, tmp_path):
    from types import SimpleNamespace
    from unittest.mock import Mock

    path = publish(store)
    store.agent("mine", tmp_path)
    store.agent("foreign", tmp_path, user=store.other)
    ask = {"agent_id": "mine", "version": 1, "prompt": "Assess"}
    assert store.client.post(path + "/ask", json=ask).status_code == 403
    grant(store, path, agent=True)
    store.sign_in(store.owner)
    assert store.client.get(path + "/experts?version=1").json() == [{"id": "mine", "name": "mine"}]
    assert store.client.post(path + "/ask", json={**ask, "agent_id": "foreign"}).status_code == 403
    assert store.client.post(path + "/ask", json={**ask, "version": 0}).status_code == 422
    seen = []

    async def chunks(msg):
        seen.append(msg)
        yield {"type": "token", "content": "one"}
        yield {"type": "delta", "text": "two"}

    gateway = store.app.state.octop_server.app_runtime.gateway
    gateway.thread_registry = Mock()
    gateway.thread_registry.create_thread.return_value = "app-thread"
    gateway.processor = SimpleNamespace(iter_turn_chunks=chunks)
    result = store.client.post(path + "/ask", json=ask)
    assert result.json() == {"text": "onetwo"}
    assert seen[0].metadata["thread_id"] == "app-thread"
    assert seen[0].tenant_id == "mine" and seen[0].content[0].text == "Assess"
    assert not seen[0].metadata["user_is_admin"]
    store.sign_in(store.other)
    assert store.client.post(path + "/ask", json=ask).status_code == 403


def test_invalid_access_never_echoes_a_credential(store):
    path = publish(store)
    store.sign_in(store.admin)
    for body in [
        {"token": "never-show-this"},
        {"url": "https://api.example.org", "token": "never-show-this bad"},
    ]:
        response = store.client.put(path + "/access", json={"revision": 0, **body})
        assert response.status_code in (400, 422)
        assert "never-show-this" not in response.text


def test_read_only_ingest_table_can_be_cleared_by_its_manager(store):
    path = publish(store)
    grant(store, path, ingest=True, members="write")
    row = store.client.post(path + "/ingest", json={"version": 1, "data": {"title": "A"}}).json()[
        "rows"
    ][0]
    store.sign_in(store.other)
    ref = {"id": row["id"], "revision": row["revision"]}
    assert call(store, path, "delete", table="events", **ref).status_code == 403
    store.sign_in(store.owner)
    assert call(store, path, "delete", table="events", **ref).is_success
    assert not call(store, path, table="events").json()["rows"]


def test_source_snapshot_has_its_own_quota_and_is_removed_on_reconfiguration(store, monkeypatch):
    import httpx

    from octop.infra.workspace_apps import runtime, sources

    path = publish(store)
    url = "https://api.example.org/items"
    grant(store, path, url=url)

    async def reply(*args, **kwargs):
        return httpx.Response(200, json=[{"title": "deadline"}])

    monkeypatch.setattr(sources, "safe_request", reply)
    monkeypatch.setattr(runtime, "MAX_TOTAL", 1)
    assert store.client.post(path + "/sync", json={"version": 1}).is_success
    assert call(store, path, "insert", data={"title": "local"}).is_success
    assert call(store, path, table="extra", op="insert", data={"title": "other"}).status_code == 429
    assert len(call(store, path, table="source").json()["rows"]) == 1
    grant(store, path, url=url + "/new", revision=1)
    assert not call(store, path, table="source").json()["rows"]
    assert call(store, path).json()["rows"][0]["data"] == {"title": "local"}


@pytest.mark.parametrize(
    "definition",
    [
        HTML,
        '{"table":"source","label":"合同","blocks":[{"type":"Records","text":"清单"}]}',
        '{"table":"tasks","label":"合同","blocks":[{"type":"Script","text":"隐藏"}]}',
        '{"table":"tasks","label":"合同","blocks":[]}',
    ],
)
def test_reject_invalid_tracker_before_review_without_losing_draft(store, definition):
    markup = '<script type="application/json" id="oteam-board">' + definition + "</script>"
    key = create(store, template="tracker", html=markup)["id"]
    response = change(store, key, "submit", 0, expected=markup)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "WORKSPACE_APP_BOARD"
    assert store.client.get(f"{PATH}/{key}/page?version=0").json()["html"] == markup
    assert not store.client.get(f"{PATH}/{key}/versions").json()


@pytest.mark.parametrize("operation", ["list", "summary", "insert"])
def test_policy_changed_between_authorization_and_record_access(store, monkeypatch, operation):
    from octop.infra.db.repos.app_runtime import RuntimeScope

    path = publish(store)
    assert call(store, path, "insert", data={"title": "hidden", "amount": 9}).is_success
    grant(store, path, members="write")
    store.sign_in(store.other)
    method = "mutate" if operation == "insert" else "records"
    repo = store.services.app_runtime_repo
    original = getattr(repo, method)

    def revoke(scope, *args, **kwargs):
        assert repo.configure(
            RuntimeScope(scope.app_id, 0, scope.policy_revision), '{"members":"none"}', "", None, 0
        )
        return original(scope, *args, **kwargs)

    monkeypatch.setattr(repo, method, revoke)
    extra = {"list": {}, "insert": {"data": {"title": "new"}}, "summary": {"field": "amount"}}
    response = call(store, path, operation, **extra[operation])
    assert response.status_code == 409
    assert "hidden" not in response.text
    assert call(store, path).status_code == 404


def test_source_refresh_cannot_commit_after_reconfiguration(store, monkeypatch):
    import asyncio

    import httpx

    from octop.infra.db.repos.app_runtime import RuntimeScope
    from octop.infra.workspace_apps import sources

    path = publish(store)
    grant(store, path, url="https://api.example.org/old")
    repo = store.services.app_runtime_repo

    async def reply(*args, **kwargs):
        scope = RuntimeScope(path.split("/")[-1], 0, 1)
        assert await asyncio.get_running_loop().run_in_executor(
            None, repo.configure, scope, '{"source":true}', "https://api.example.org/new", None, 0
        )
        return httpx.Response(200, json=[{"title": "stale"}])

    monkeypatch.setattr(sources, "safe_request", reply)
    assert store.client.post(path + "/sync", json={"version": 1}).status_code == 409
    assert not call(store, path, table="source").json()["rows"]
    assert store.client.get(path + "/access").json()["last_run"] == 0


def test_tracking_the_same_incoming_row_twice_is_a_conflict_only_on_boards(store):
    markup = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"Name","blocks":[{"type":"Records","text":"Items"}]}'
        "</script>"
    )
    key = create(store, template="tracker", html=markup)["id"]
    path = f"{PATH}/{key}"
    assert change(store, key, "submit", 0, expected=markup).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    grant(store, path, members="write")
    data = {"title": "同一份合同", "sourceKey": "source:X1"}
    row = call(store, path, "insert", data=data).json()["rows"][0]
    store.sign_in(store.other)
    assert call(store, path, "insert", data=data).status_code == 409
    assert len(call(store, path).json()["rows"]) == 1
    assert call(
        store, path, "update", id=row["id"], revision=1, data={**data, "done": True}
    ).is_success
    assert call(store, path, "delete", id=row["id"], revision=2).is_success
    assert call(store, path, "insert", data=data).is_success
    store.sign_in(store.owner)
    html_path = publish(store)
    for _ in range(2):
        assert call(store, html_path, "insert", data=data).is_success
