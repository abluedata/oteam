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
    grant(store, path, members="write", ingest=True)
    incoming = {"id": "X1", "title": "同一份合同", "due": "2031-03-01"}
    event = store.client.post(path + "/ingest", json={"version": 1, "data": incoming})
    assert event.is_success
    data = {"title": incoming["title"], "due": incoming["due"], "sourceKey": "events:X1"}
    stamp = call(store, path, "changes").json()["changes"]["stamps"]["events"]

    def track():
        return call(store, path, "insert", data=data, feed_stamp=stamp)

    assert call(store, path, "insert", data=data).status_code == 409
    row = track().json()["rows"][0]
    store.sign_in(store.other)
    assert track().status_code == 409
    assert len(call(store, path).json()["rows"]) == 1
    assert call(
        store, path, "update", id=row["id"], revision=1, data={**data, "done": True}
    ).is_success
    assert call(store, path, "delete", id=row["id"], revision=2).is_success
    assert track().is_success
    store.sign_in(store.owner)
    html_path = publish(store)
    for _ in range(2):
        assert call(store, html_path, "insert", data=data).is_success


def test_tracking_does_not_resurrect_removed_or_superseded_events(store):
    markup = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"Name","blocks":[{"type":"Records","text":"Items"},'
        '{"type":"Events","text":"Alerts"}]}</script>'
    )
    key = create(store, template="tracker", html=markup)["id"]
    path = f"{PATH}/{key}"
    assert change(store, key, "submit", 0, expected=markup).is_success
    grant(store, path, ingest=True)
    assert change(store, key, "approve", 1).is_success

    def receive(owner):
        data = {"id": "E5", "title": "待交接", "due": "2031-03-01", "owner": owner}
        event = store.client.post(path + "/ingest", json={"version": 1, "data": data})
        stamp = call(store, path, "changes").json()["changes"]["stamps"]["events"]
        return event.json()["rows"][0]["id"], stamp, {**data, "sourceKey": "events:E5"}

    first, old, previous = receive("原经办人")
    second, current, latest = receive("新经办人")
    assert call(store, path, "insert", data=previous, feed_stamp=old).status_code == 409
    assert call(store, path, "insert", data=latest, feed_stamp="").status_code == 409
    assert call(store, path, "insert", data=latest, feed_stamp="bad").status_code == 422
    assert not call(store, path).json()["rows"]
    saved = call(store, path, "insert", data=latest, feed_stamp=current).json()["rows"][0]
    for event_id in (first, second):
        assert call(store, path, "delete", table="events", id=event_id, revision=1).is_success
    assert (
        call(store, path, "insert", table="other", data=latest, feed_stamp=current).status_code
        == 409
    )
    assert call(
        store, path, "update", id=saved["id"], revision=1, data={**latest, "done": True}
    ).is_success
    assert (
        call(
            store,
            path,
            "update",
            id=saved["id"],
            revision=2,
            data={**latest, "sourceKey": "events:E6"},
        ).status_code
        == 409
    )
    assert call(store, path).json()["rows"][0]["data"] == {**latest, "done": True}


def test_retried_insert_is_scoped_and_never_overwrites_changes(store):
    path = publish(store)
    data = {"title": "准时配送", "owner": "甲"}
    token = "a7" * 16

    def insert(**kwargs):
        return call(store, path, "insert", request_id=token, data=data, **kwargs)

    first = insert()
    assert first.is_success
    row = first.json()["rows"][0]
    assert insert().json()["rows"] == [row]
    assert len(call(store, path).json()["rows"]) == 1
    conflict = call(store, path, "insert", request_id=token, data={"title": "不同"})
    assert conflict.status_code == 409
    assert conflict.json()["error"]["details"] == {"record_id": row["id"]}
    assert data["title"] not in conflict.text and token not in conflict.text
    assert call(store, path, "insert", request_id="invalid", data=data).status_code == 422
    assert insert(version=0).json()["rows"][0]["id"] != row["id"]
    assert insert(table="archive").json()["rows"][0]["id"] != row["id"]
    grant(store, path, members="write")
    store.sign_in(store.other)
    assert insert().json()["rows"][0]["id"] != row["id"]
    assert call(store, path, "update", id=row["id"], revision=1, data={"title": "交付"}).is_success
    store.sign_in(store.owner)
    assert insert().status_code == 409
    assert len(call(store, path).json()["rows"]) == 2


def test_tracker_change_checks_cover_all_pages_and_recheck_access(store, monkeypatch):
    from octop.infra.workspace_apps import runtime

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
    grant(store, path, url="https://api.example.org/private", token="hidden", ingest=True)

    def watch(version=1):
        return call(store, path, "changes", version=version)

    monkeypatch.setattr(runtime, "time", lambda: 1798602423.6)
    empty = watch()
    assert empty.is_success
    assert empty.json()["changes"]["checked_at"] == 1798602423
    assert empty.json()["changes"]["stamps"] == {}
    assert empty.json()["changes"]["sync"] == {"status": "", "last_run": 0}
    assert "hidden" not in empty.text and "private" not in empty.text
    assert call(store, path, "changes", table="events").status_code == 403
    assert watch(0).status_code == 403
    store.sign_in(store.owner)
    assert watch(0).json()["changes"]["sync"] is None
    assert call(store, path, "insert", version=0, data={"test": 1}).is_success
    assert watch().json()["changes"]["stamps"] == {}
    for i in range(101):
        assert call(store, path, "insert", data={"n": i}).is_success
    initial = watch().json()
    assert initial["rows"] == [] and initial["writable"]
    assert set(initial["changes"]["stamps"]) == {"contracts"}
    first = call(store, path).json()
    last = call(store, path, after=first["cursor"]).json()["rows"][0]
    assert call(store, path, "update", id=last["id"], revision=1, data={"n": 900}).is_success
    updated = watch().json()["changes"]["stamps"]
    assert updated != initial["changes"]["stamps"]
    assert call(store, path, "delete", id=last["id"], revision=2).is_success
    assert call(store, path, "insert", data={"n": 101}).is_success
    assert watch().json()["changes"]["stamps"] not in (updated, initial["changes"]["stamps"])
    assert store.client.post(path + "/ingest", json={"version": 1, "data": {"a": 1}}).is_success
    store.sign_in(store.other)
    reader = watch().json()
    assert not reader["writable"]
    assert set(reader["changes"]["stamps"]) == {"contracts", "events"}
    assert reader == watch().json()
    store.sign_in(store.admin)
    assert store.client.put(path + "/access", json={"revision": 1, "members": "none"}).is_success
    store.sign_in(store.other)
    assert watch().status_code == 404
    store.sign_in(store.admin)
    assert change(store, key, "pause", 1).is_success
    assert watch().status_code == 409


def test_board_read_returns_one_consistent_set_and_skips_unchanged_tables(store, monkeypatch):
    from octop.infra.db.repos.app_runtime import RuntimeScope

    markup = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"合同","blocks":[{"type":"Records","text":"清单"}]}'
        "</script>"
    )
    key = create(store, template="tracker", html=markup)["id"]
    path = f"{PATH}/{key}"
    assert call(store, path, "insert", version=0, data={"private": True}).is_success
    assert change(store, key, "submit", 0, expected=markup).is_success
    grant(store, path, ingest=True)
    assert change(store, key, "approve", 1).is_success

    def read(**known):
        return call(store, path, "changes", known=known)

    assert read().status_code == 422
    assert read(contracts="", unrelated="").status_code == 422
    assert read(contracts="invalid").status_code == 422
    assert read(contracts="").json()["changes"]["tables"] == {}
    rows = [{"title": f"合同 {n}", "due": "2030-01-01"} for n in range(200)]
    assert call(store, path, "import", stamp="", records=rows).is_success
    assert store.client.post(path + "/ingest", json={"version": 1, "data": rows[0]}).is_success
    store.sign_in(store.other)
    result = read(contracts="", events="", source="").json()
    assert not result["writable"] and result["rows"] == []
    first = result["changes"]
    assert first["stamps"] == call(store, path, "changes").json()["changes"]["stamps"]
    assert set(first["tables"]) == {"contracts", "events"}
    records = first["tables"]["contracts"]
    assert len(records) == 200
    page = call(store, path).json()
    assert records == page["rows"] + call(store, path, after=page["cursor"]).json()["rows"]
    assert not any("private" in item["data"] for item in records)
    assert read(**first["stamps"]).json()["changes"]["tables"] == {}
    assert set(read(contracts="").json()["changes"]["stamps"]) == {"contracts"}
    store.sign_in(store.owner)
    draft = call(store, path, "changes", version=0, known={"contracts": "", "events": ""})
    assert set(draft.json()["changes"]["tables"]) == {"contracts"}
    assert draft.json()["changes"]["tables"]["contracts"][0]["data"] == {"private": True}
    last = records[-1]
    assert call(store, path, "update", id=last["id"], revision=1, data=rows[0]).is_success
    changed = read(**first["stamps"]).json()["changes"]
    assert set(changed["tables"]) == {"contracts"}
    assert changed["tables"]["contracts"][-1]["revision"] == 2
    assert changed["stamps"] != first["stamps"]
    event = first["tables"]["events"][0]
    assert call(store, path, "delete", table="events", id=event["id"], revision=1).is_success
    cleared = read(**changed["stamps"]).json()["changes"]
    assert cleared["tables"] == {} and "events" not in cleared["stamps"]
    repo = store.services.app_runtime_repo
    original = repo.board_changes

    def revoke(scope, *args, **kwargs):
        assert repo.configure(
            RuntimeScope(scope.app_id, 0, scope.policy_revision), '{"members":"none"}', "", None, 0
        )
        return original(scope, *args, **kwargs)

    monkeypatch.setattr(repo, "board_changes", revoke)
    store.sign_in(store.other)
    denied = read(contracts="")
    assert denied.status_code == 409 and "合同 0" not in denied.text
    assert read(contracts="").status_code == 404


def test_access_feedback_identifies_field_without_echoing_input(store):
    path = publish(store)
    store.sign_in(store.admin)
    body = {
        "revision": 0,
        "url": "https://api.example.org/feed",
        "token": "test-private-token",
        "writers": [store.other.username, "missing-user"],
    }
    response = store.client.put(path + "/access", json=body)
    assert response.status_code == 400
    assert response.json()["error"]["details"] == {"field": "writers", "index": 1}
    assert "missing-user" not in response.text
    assert "test-private-token" not in response.text


def test_changing_grants_keeps_sync_history_and_rate_limit(store, monkeypatch):
    import httpx

    from octop.infra.workspace_apps import sources

    path = publish(store)
    url = "https://api.example.org/shipments"
    grant(store, path, url=url, interval_minutes=30)

    async def fetch(*args, **kwargs):
        return httpx.Response(200, json=[{"id": 932}])

    clock = 2_000_000_000
    monkeypatch.setattr(sources, "safe_request", fetch)
    monkeypatch.setattr(sources, "now_ts", lambda: clock)
    assert store.client.post(path + "/sync", json={"version": 1}).is_success
    repo = store.services.app_runtime_repo
    before = repo.access(path.split("/")[-1])
    saved = grant(store, path, revision=1, members="none", url=url, interval_minutes=30)
    assert saved["last_status"] == "ok" and saved["last_run"] == clock
    assert repo.access(path.split("/")[-1])["next_run"] == before["next_run"]
    assert store.client.post(path + "/sync", json={"version": 1}).status_code == 409
    assert call(store, path, table="source").json()["rows"][0]["data"] == {"id": 932}


def test_pasting_a_board_is_atomic_scoped_and_requires_a_current_preview(store, monkeypatch):
    from octop.infra.workspace_apps import runtime

    markup = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"Name","blocks":[{"type":"Records","text":"Items"}]}'
        "</script>"
    )
    key = create(store, template="tracker", html=markup)["id"]
    path = f"{PATH}/{key}"
    row = {"title": "设备维修", "owner": "李静", "due": "2028-02-29", "done": False}
    other = {**row, "title": "冷链运输", "done": True}

    def paste(records, *, stamp="", version=1, table="contracts"):
        return call(
            store, path, "import", table=table, version=version, records=records, stamp=stamp
        )

    def stamp():
        return call(store, path, "changes").json()["changes"]["stamps"]["contracts"]

    assert paste([row], version=0).is_success
    assert change(store, key, "submit", 0, expected=markup).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    store.sign_in(store.other)
    assert paste([row]).status_code == 403
    grant(store, path, writers=[store.other.username])
    store.sign_in(store.other)
    assert paste([row], table="events").status_code == 403
    assert paste([row], table="source").status_code == 403
    assert paste([row], version=0).status_code == 403
    assert paste([row] * 201).status_code == 422
    assert paste([row, {**other, "due": "2027-02-29"}]).status_code == 422
    assert paste([row, {**other, "done": "false"}]).status_code == 422
    assert paste([row, {**other, "title": "  "}]).status_code == 422
    assert paste([row, {**other, "sourceKey": "source:42"}]).status_code == 422
    assert not call(store, path).json()["rows"]
    assert paste([row, other]).is_success
    assert paste([row, other]).status_code == 409
    before = stamp()
    assert call(store, path, "insert", data={"title": "其他"}).is_success
    assert paste([row], stamp=before).status_code == 409
    monkeypatch.setattr(runtime, "MAX_ROWS", 4)
    assert paste([row, other], stamp=stamp()).status_code == 429
    assert len(call(store, path).json()["rows"]) == 3
    assert paste([{**row, "title": "新增"}], stamp=stamp()).is_success
    assert len(call(store, path).json()["rows"]) == 4
    store.sign_in(store.owner)
    assert len(call(store, path, version=0).json()["rows"]) == 1
    assert call(store, publish(store), "import", records=[row], stamp="").status_code == 403


def test_running_html_checks_visibility_and_agent_grant_without_reading_business_rows(store):
    path = publish(store)
    assert call(store, path, "insert", data={"title": "private record"}).is_success
    store.sign_in(store.other)

    def check():
        return store.client.post(path + "/runtime", json={"version": 1, "action": {"op": "check"}})

    result = check()
    assert result.is_success and not result.json()["agent"] and not result.json()["writable"]
    assert result.json()["rows"] == [] and "private record" not in result.text
    grant(store, path, members="none")
    store.sign_in(store.other)
    assert check().status_code == 404
    store.sign_in(store.admin)
    assert change(store, path.split("/")[-1], "pause", 1).is_success
    assert check().status_code == 409


def test_review_checks_the_displayed_access_revision_before_publish_and_resume(store):
    key = create(store)["id"]
    path = f"{PATH}/{key}"
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    first = store.client.get(path + "/access").json()["revision"]
    current = grant(store, path, members="write")["revision"]
    assert change(store, key, "approve", 1, policy_revision=first).status_code == 409
    assert change(store, key, "approve", 1, policy_revision=current).is_success
    assert change(store, key, "pause", 1).is_success
    later = grant(store, path, revision=current, agent=True)["revision"]
    assert change(store, key, "resume", 1, policy_revision=current).status_code == 409
    store.sign_in(store.other)
    assert store.client.get(path + "/page").status_code == 404
    store.sign_in(store.admin)
    assert change(store, key, "resume", 1, policy_revision=later).is_success


def test_racing_imports_retries_conflicts_and_last_free_slot(store, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from octop.infra.errors import OctopError
    from octop.infra.workspace_apps import runtime
    from octop.infra.workspace_apps.runtime_models import AppRuntimeRequest
    from octop.infra.workspace_apps.service import WorkspaceApps

    markup = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"Name","blocks":[{"type":"Records","text":"Items"}]}'
        "</script>"
    )
    key = create(store, template="tracker", html=markup)["id"]
    path = f"{PATH}/{key}"
    assert change(store, key, "submit", 0, expected=markup).is_success
    assert grant(store, path, members="write")
    assert change(store, key, "approve", 1).is_success
    caps = runtime.AppCapabilities(WorkspaceApps(store.services))
    row = {"title": "服务", "due": "2030-10-23", "done": False}
    participants = 8

    def race(operation, *, same_user=False):
        start = Barrier(participants)

        def run(i):
            user = store.owner if same_user or i % 2 == 0 else store.other
            request = AppRuntimeRequest.model_validate(
                {"version": 1, "action": {"table": "contracts", **operation(i)}}
            )
            start.wait(timeout=15)
            try:
                caps.execute(user, key, request)
            except OctopError as error:
                return error.status
            return 200

        with ThreadPoolExecutor(max_workers=participants) as pool:
            return sorted(pool.map(run, range(participants)))

    pasted = race(
        lambda i: {"op": "import", "stamp": "", "records": [row, {**row, "title": str(i)}]}
    )
    assert pasted == [200] + [409] * 7
    retried = race(lambda i: {"op": "insert", "request_id": "a" * 32, "data": row}, same_user=True)
    assert retried == [200] * 8
    rows = call(store, path).json()["rows"]
    assert len(rows) == 3
    edits = race(
        lambda i: {
            "op": "update",
            "id": rows[0]["id"],
            "revision": 1,
            "data": {**row, "owner": str(i)},
        }
    )
    assert edits == [200] + [409] * 7
    monkeypatch.setattr(runtime, "MAX_ROWS", 4)
    added = race(lambda i: {"op": "insert", "data": {**row, "title": str(i)}})
    assert added == [200] + [429] * 7
    rows = call(store, path).json()["rows"]
    assert len(rows) == 4 and sorted(r["revision"] for r in rows) == [1, 1, 1, 2]


def test_interrupted_source_run_stops_reporting_active_and_can_be_retried(store, monkeypatch):
    from octop.infra.db.repos.app_runtime import RuntimeScope
    from octop.infra.workspace_apps import runtime

    board = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"Name","blocks":[{"type":"Source","text":"Orders"}]}'
        "</script>"
    )
    key = create(store, template="tracker", html=board)["id"]
    assert change(store, key, "submit", 0, expected=board).is_success
    path = f"{PATH}/{key}"
    grant(store, path, url="https://api.example.org/orders")
    assert change(store, key, "approve", 1).is_success
    repo = store.services.app_runtime_repo
    scope = RuntimeScope(key, 1, 1)
    now = 2000000000
    assert repo.claim_sync(scope, now, scheduled=False)
    monkeypatch.setattr(runtime, "time", lambda: now)

    def statuses():
        return (
            store.client.get(path + "/access").json()["last_status"],
            call(store, path, "changes").json()["changes"]["sync"]["status"],
        )

    assert statuses() == ("running", "running")
    now += 40
    assert statuses() == ("failed", "failed")
    assert repo.claim_sync(scope, now, scheduled=False)
    assert not repo.finish_sync(scope, now - 40, [("a" * 26, '{"outdated":true}')])
    assert repo.finish_sync(scope, now, [])
    assert statuses() == ("ok", "ok")


def test_tracker_import_rechecks_visible_source_and_events_before_writing(store, monkeypatch):
    import httpx

    from octop.infra.workspace_apps import sources

    markup = (
        '<script type="application/json" id="oteam-board">'
        '{"table":"contracts","label":"合同","blocks":[{"type":"Records","text":"清单"},'
        '{"type":"Source","text":"快照"},{"type":"Events","text":"事件"}]}'
        "</script>"
    )
    key = create(store, template="tracker", html=markup)["id"]
    path = f"{PATH}/{key}"
    assert change(store, key, "submit", 0, expected=markup).is_success
    grant(store, path, ingest=True, url="https://api.example.org/contracts")
    assert change(store, key, "approve", 1).is_success
    row = {"title": "维保", "owner": "项目组", "due": "2030-01-02"}

    def paste(feeds):
        return call(store, path, "import", stamp="", feed_stamps=feeds, records=[row])

    def stamps():
        return call(store, path, "changes").json()["changes"]["stamps"]

    assert paste({"other": ""}).status_code == 422
    assert paste({"events": "invalid"}).status_code == 422
    assert store.client.post(path + "/ingest", json={"version": 1, "data": row}).is_success
    assert paste({"events": "", "source": ""}).status_code == 409
    previous = stamps()
    assert previous["events"]

    async def upstream(*args, **kwargs):
        return httpx.Response(200, json=[{"id": "X", "title": "采购", "due": "2030-01-03"}])

    monkeypatch.setattr(sources, "safe_request", upstream)
    assert store.client.post(path + "/sync", json={"version": 1}).is_success
    assert paste({**previous, "source": ""}).status_code == 409
    assert not call(store, path).json()["rows"]
    current = stamps()
    assert current["source"] and current["events"] == previous["events"]
    initial = call(store, path, "changes", known={"contracts": "", "source": "", **previous})
    snapshot = initial.json()["changes"]
    assert snapshot["stamps"] == current
    assert set(snapshot["tables"]) == {"source"}
    assert snapshot["tables"]["source"][0]["data"]["id"] == "X"
    assert "source" not in call(store, path, "changes", known={"contracts": ""}).text
    assert call(
        store, path, "import", stamp="", feed_stamps=current, records=[{**row, "title": "交付"}]
    ).is_success
    assert [r["data"]["title"] for r in call(store, path).json()["rows"]] == ["交付"]


@pytest.mark.parametrize("replacement", ["", "account-b"])
def test_same_url_new_credentials_do_not_expose_old_snapshot_to_new_members(
    store, monkeypatch, replacement
):
    import httpx

    from octop.infra.workspace_apps import sources

    path = publish(store)
    url = "https://api.example.org/contracts"
    grant(store, path, url=url, token="account-a", members="none")

    async def data(method, target, **kwargs):
        assert target == url
        scope = kwargs["headers"].get("Authorization", "")
        return httpx.Response(
            200, json=[{"title": "原范围" if scope == "Bearer account-a" else "新范围"}]
        )

    monkeypatch.setattr(sources, "safe_request", data)

    def sync():
        return store.client.post(path + "/sync", json={"version": 1})

    assert sync().is_success
    assert call(store, path, "insert", data={"title": "人工跟进"}).is_success
    unchanged = grant(store, path, url=url, revision=1, members="none", agent=True)
    assert unchanged["last_status"] == "ok"
    assert call(store, path, table="source").json()["rows"][0]["data"]["title"] == "原范围"
    updated = grant(store, path, url=url, token=replacement, revision=2, members="read")
    store.sign_in(store.other)
    assert call(store, path, table="source").json()["rows"] == []
    assert not updated["last_status"] and not updated["last_run"]
    assert call(store, path).json()["rows"][0]["data"]["title"] == "人工跟进"
    store.sign_in(store.admin)
    assert sync().is_success
    store.sign_in(store.other)
    assert call(store, path, table="source").json()["rows"][0]["data"]["title"] == "新范围"


def test_recovery_never_recreates_a_missing_record(store):
    path = publish(store)
    body = {"request_id": "c9" * 16, "data": {"title": "月结物流合同"}}
    assert call(store, path, "insert", recover_only=True, data=body["data"]).status_code == 422
    absent = call(store, path, "insert", recover_only=True, **body)
    assert absent.status_code == 409
    assert absent.json()["error"]["details"]["missing"] is True
    assert not call(store, path).json()["rows"]
    saved = call(store, path, "insert", **body).json()["rows"][0]
    recovered = call(store, path, "insert", recover_only=True, **body)
    assert recovered.json()["rows"] == [saved]
    assert call(store, path, "delete", id=saved["id"], revision=1).is_success
    retry = call(store, path, "insert", recover_only=True, **body)
    assert retry.status_code == 409
    assert retry.json()["error"]["details"] == {"record_id": saved["id"], "missing": True}
    assert call(store, path).json()["rows"] == []


def test_admin_can_identify_and_replace_unavailable_source_token(store, monkeypatch):
    from cryptography.fernet import InvalidToken

    from octop.infra.crypto import fernet

    path = publish(store)
    url = "https://api.example.org/orders"
    configured = grant(store, path, url=url, token="synthetic-before")
    assert configured["has_token"] and not configured["token_unavailable"]

    def unavailable(*_args, **_kwargs):
        raise InvalidToken

    with monkeypatch.context() as m:
        m.setattr(fernet, "decrypt_bytes", unavailable)
        settings = store.client.get(path + "/access")
        assert settings.json()["has_token"] and settings.json()["token_unavailable"]
        assert "synthetic-before" not in settings.text
        store.sign_in(store.other)
        assert store.client.get(path + "/access").status_code == 403
    saved = grant(store, path, revision=1, url=url, token="synthetic-new")
    assert saved["has_token"] and not saved["token_unavailable"]
    assert "synthetic-new" not in str(saved)
