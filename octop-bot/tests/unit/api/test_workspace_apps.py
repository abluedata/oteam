"""End-to-end draft, workspace, review and visibility contracts against SQLite."""

import os
import sys

import pytest
from tests.unit.api.test_local_sessions import PATH as SESSIONS
from tests.unit.api.test_local_sessions import hub as hub
from tests.unit.api.test_local_sessions import workspace_server as workspace_server

from octop.api.routers import workspace_apps, workspaces
from octop.infra.users.resource_policy import POLICY_WORKSPACE_ROOT_DIR
from octop.infra.workspaces import local_sessions_cli
from octop.infra.workspaces.app_directory import app_workspace_dir
from octop.infra.workspaces.local_sessions_workspaces import creation_workspace

PATH = "/api/workspace-apps"
HTML = "<h1>draft</h1>"
DRAFT = {
    "title": " Release ",
    "brief": "Private brief",
    "template": "release",
    "audience": "internal",
    "html": HTML,
}


@pytest.fixture
def store(hub):
    hub.app.include_router(workspace_apps.router, prefix="/api")
    hub.app.include_router(workspaces.router, prefix="/api/workspaces")
    hub.sign_in(hub.owner)
    return hub


def create(store, **changes):
    response = store.client.post(PATH, json={**DRAFT, **changes})
    assert response.status_code == 200, response.text
    return response.json()


def change(store, app_id, action, version, **extra):
    return store.client.post(
        f"{PATH}/{app_id}/actions", json=dict(action=action, version=version, **extra)
    )


def test_authoring_registers_private_workspace_but_does_not_start_or_authorize_a_turn(store):
    c = store.client
    app = create(store)
    key = app["workspace_id"]
    assert app["mine"] and app["title"] == "Release" and app["version"] == 0
    assert app["file"] == f"apps/{app['id']}/index.html"
    overview = c.get(SESSIONS).json()
    assert overview["selected_workspace_ids"] == []
    assert not overview["recent"]
    assert [ws["workspace_id"] for ws in overview["workspaces"]] == [key]
    root = creation_workspace(store.services, store.owner, key, None).root
    assert (root / app["file"]).read_bytes() == HTML.encode()
    listed = next(ws for ws in c.get("/api/workspaces").json()["items"] if ws["id"] == key)
    assert listed["can_write"] and not listed["can_delegate"] and not listed["can_remove"]
    workspace_file = f"/api/workspaces/{key}/file"
    params = {"path": app["file"]}
    source = c.get(workspace_file, params=params)
    assert source.text == HTML
    assert "sandbox" in source.headers["Content-Security-Policy"]
    update = {"content": "edited", "expected_content": HTML}
    assert c.put(workspace_file, params=params, json=update).status_code == 200
    assert c.get(f"{PATH}/{app['id']}/page?version=0").json()["html"] == "edited"
    c.post(f"{SESSIONS}/init", json={"reset": True})
    assert c.post(f"{PATH}/{app['id']}/session").status_code == 200
    assert c.get(SESSIONS).json()["workspaces"][0]["workspace_id"] == key
    store.sign_in(store.other)
    relative_path = (root / app["file"]).relative_to(store.services.paths.root)
    default = "/api/workspaces/default"
    assert c.get(default + "/file", params={"path": relative_path.as_posix()}).status_code == 403
    assert c.post("/api/workspaces", json={"location": str(root)}).status_code == 403
    children = c.get(default + "/files").json()["entries"]
    assert relative_path.parts[0] not in {entry["name"] for entry in children}
    assert not c.get(default + "/files", params={"q": app["id"]}).json()["entries"]
    assert c.get(workspace_file, params=params).status_code == 404
    assert c.put(workspace_file, params=params, json=update).status_code == 404
    assert c.get(PATH).json()["apps"] == []
    assert c.get(f"{PATH}/{app['id']}/page?version=0").status_code == 404
    assert c.delete(f"{PATH}/{app['id']}").status_code == 404
    assert all(ws["id"] != key for ws in c.get("/api/workspaces").json()["items"])


def test_app_source_download_keeps_sandbox_and_owner_checks_with_ranges(store):
    app = create(store)
    url = f"/api/workspaces/{app['workspace_id']}/file"
    params = {"path": app["file"], "inline": "false"}
    headers = {"Range": "bytes=4-8"}
    for options, code, expected in [({}, 200, HTML), (headers, 206, "draft")]:
        result = store.client.get(url, params=params, headers=options)
        assert result.status_code == code
        assert result.text == expected
        assert "sandbox" in result.headers["Content-Security-Policy"]
        assert result.headers["X-Content-Type-Options"] == "nosniff"
        assert result.headers["Content-Disposition"].startswith("attachment")
    root = creation_workspace(store.services, store.owner, app["workspace_id"], None).root
    relative = (root / app["file"]).relative_to(store.services.paths.root)
    store.sign_in(store.other)
    assert store.client.get(url, params=params, headers=headers).status_code == 404
    params["path"] = relative.as_posix()
    denied = store.client.get("/api/workspaces/default/file", params=params, headers=headers)
    assert denied.status_code == 403
    assert "content-range" not in denied.headers


def test_explicit_oteam_session_uses_the_authors_draft_directory(store):
    app = create(store)
    root = app_workspace_dir(store.owner.id, store.services.paths.root, None)

    def provision(spec):
        assert spec.user_id == store.owner.id
        assert spec.config["workspace_dir"] == str(root)
        store.agent("app-worker", root)
        return store.services.agent_repo.get("app-worker")

    store.manager.create.side_effect = provision
    body = {"provider": "oteam", "workspace_id": app["workspace_id"], "prompt": "Review"}
    for _ in range(2):
        response = store.client.post(f"{SESSIONS}/create", json=body)
        assert response.status_code == 200, response.text
        session = response.json()["session"]
        assert session["workspace_id"] == app["workspace_id"]
        assert session["agent_id"] == "app-worker"
    store.manager.create.assert_awaited_once()
    assert store.client.get(SESSIONS).json()["selected_workspace_ids"] == []


def test_local_session_edits_the_preview_file_but_not_the_released_page(store, monkeypatch):
    store.sign_in(store.admin)
    app = create(store)
    key = app["id"]
    assert change(store, key, "submit", 0, expected=HTML).status_code == 200
    assert change(store, key, "approve", 1).status_code == 200
    # Run the actual pipe and workspace selection against an offline test worker.
    child = """
import json, sys
from pathlib import Path
entry = Path(sys.stdin.read().strip())
entry.write_text(entry.read_text(encoding="utf8") + "<p>updated</p>", encoding="utf8")
print(json.dumps({"type": "system", "subtype": "init", "session_id": "app-turn"}))
"""
    monkeypatch.setattr(
        local_sessions_cli, "executable", lambda _: [sys.executable, "-u", "-c", child]
    )
    body = {"provider": "claude_code", "workspace_id": app["workspace_id"], "prompt": app["file"]}
    response = store.client.post(f"{SESSIONS}/create", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["session"]["workspace_id"] == app["workspace_id"]
    page = f"{PATH}/{key}/page"
    assert store.client.get(page + "?version=0").json()["html"] == HTML + "<p>updated</p>"
    assert store.client.get(page).json()["html"] == HTML


def test_review_uses_the_submitted_page_not_later_edits_and_never_exposes_a_private_brief(store):
    c = store.client
    app_id = create(store)["id"]
    path = f"{PATH}/{app_id}"
    assert c.get(path + "/page").status_code == 404
    assert change(store, app_id, "approve", 1).status_code == 403
    assert change(store, app_id, "submit", 0, expected="stale").status_code == 409
    assert change(store, app_id, "submit", 0, expected=HTML).json()["pending_version"] == 1
    assert change(store, app_id, "submit", 0, expected=HTML).status_code == 409
    edit = {"html": "work in progress", "expected": HTML}
    assert c.put(path + "/draft", json=edit).status_code == 200
    assert c.put(path + "/draft", json=edit).status_code == 409
    store.sign_in(store.admin)
    assert c.get(path + "/page?version=1").json()["html"] == HTML
    assert c.get(path + "/page?version=0").json()["html"] == edit["html"]
    assert c.put(path + "/draft", json=edit).status_code == 403
    assert change(store, app_id, "approve", 2).status_code == 409
    assert change(store, app_id, "approve", 1).json()["version"] == 1
    assert change(store, app_id, "return", 1).status_code == 409
    store.sign_in(store.owner)
    assert change(store, app_id, "submit", 1, expected=edit["html"]).status_code == 200
    assert c.put(path + "/document", json={"content": '"owner data"'}).status_code == 200
    store.sign_in(store.other)
    row = c.get(PATH).json()["apps"][0]
    assert not row["mine"] and not row["pending_version"]
    assert row["brief"] is row["file"] is row["workspace_id"] is None
    assert c.get(path + "/page").json()["html"] == HTML
    assert c.get(path + "/document").json()["content"] == ""
    for url in ("/page?version=0", "/page?version=2", "/versions", "/events"):
        assert c.get(path + url).status_code == 403
    assert c.post(path + "/session").status_code == 403
    assert c.delete(path).status_code == 403
    assert change(store, app_id, "pause", 1).status_code == 403
    assert c.get(f"/api/shares/apps/{app_id}").status_code == 404
    store.sign_in(store.admin)
    assert change(store, app_id, "return", 2, note="revise").status_code == 200
    store.sign_in(store.owner)
    assert c.get(path + "/versions").json()[0]["note"] == "revise"
    assert c.get(path + "/page").json()["html"] == HTML
    assert c.get(path + "/document").json()["content"] == '"owner data"'
    assert change(store, app_id, "submit", 1, expected=edit["html"]).status_code == 200
    assert change(store, app_id, "withdraw", 3).json()["pending_version"] == 0
    assert [v["decision"] for v in c.get(path + "/versions").json()] == [
        "withdrawn",
        "returned",
        "approved",
    ]


def test_personal_storage_round_trips_json_and_limits_encoded_bytes(store):
    app = create(store)
    path = f"{PATH}/{app['id']}/document"
    content = '"' + "a" * 65534 + '"'
    assert store.client.put(path, json={"content": content}).status_code == 200
    for bad in (
        "not JSON",
        "NaN",
        "[-Infinity]",
        "[" * 30000 + "0" + "]" * 30000,
        '"' + "图" * 24000 + '"',
    ):
        assert store.client.put(path, json={"content": bad}).status_code == 422
    assert store.client.get(path).json()["content"] == content


def test_personal_save_does_not_overwrite_another_window_or_repeat_a_lost_write(store):
    key = create(store)["id"]
    path = f"{PATH}/{key}/document"
    c = store.client
    first = {"content": '[["初次录入"]]', "expected": ""}
    assert c.put(path, json=first).json() == {"content": first["content"]}
    assert c.put(path, json=first).is_success
    assert c.put(path, json={"content": "[]", "expected": ""}).status_code == 409
    changed = {"content": '[["电脑更新"]]', "expected": first["content"]}
    assert c.put(path, json=changed).is_success
    assert c.put(path, json=first).status_code == 409
    assert c.put(path, json={**changed, "content": '[["手机旧稿"]]'}).status_code == 409
    assert c.get(path).json() == {"content": changed["content"]}
    for bad in ("a" * 65537, "图" * 23000, "not json"):
        assert c.put(path, json={"content": "[]", "expected": bad}).status_code == 422
    # Legacy apps can still save without having loaded first.
    assert c.put(path, json={"content": "[]"}).is_success
    assert c.get(path).json() == {"content": "[]"}


def test_personal_document_is_bound_to_the_open_release_until_the_user_switches(store):
    key = create(store)["id"]
    path = f"{PATH}/{key}/document"
    client = store.client
    body = {"content": "[10]", "version": 1, "expected": ""}
    assert client.put(path, json=body).status_code == 409
    for version in (1, 2):
        store.sign_in(store.owner)
        assert change(store, key, "submit", version - 1, expected=HTML).is_success
        store.sign_in(store.admin)
        assert change(store, key, "approve", version).is_success
        store.sign_in(store.other)
        if version == 1:
            assert client.put(path, json=body).is_success
            assert client.get(path + "?version=1").json() == {"content": "[10]"}
    # Even a matching baseline cannot authorize old code after a release.
    assert client.get(path + "?version=1").status_code == 409
    old = {"content": "[20]", "version": 1}
    assert client.put(path, json=old).status_code == 409
    assert client.put(path, json={**old, "expected": "[10]"}).status_code == 409
    assert client.get(path + "?version=2").json() == {"content": "[10]"}
    assert client.put(path, json={**old, "version": 2, "expected": "[10]"}).is_success
    assert client.get(path).json() == {"content": "[20]"}
    assert client.get(path + "?version=0").status_code == 422
    assert client.put(path, json={**old, "version": 0}).status_code == 422
    store.sign_in(store.admin)
    assert change(store, key, "pause", 2).is_success
    store.sign_in(store.owner)
    assert client.get(path + "?version=2").status_code == 409
    assert client.put(path, json={**old, "version": 2}).status_code == 409
    assert client.get(path).is_success  # The author's draft still has personal storage.


def test_personal_first_save_is_atomic_and_rechecks_access(store):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    key = create(store)["id"]
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    repo = store.services.workspace_app_repo
    snapshot = repo.get(key)
    start = Barrier(8)

    def save(i):
        start.wait(timeout=15)
        return repo.write_document(snapshot, store.owner.id, str(i), expected="")

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(save, range(8)))
    assert sum(results) == 1
    assert repo.read_document(snapshot, store.owner.id) == str(results.index(True))
    assert repo.read_document(snapshot, store.other.id) == ""
    policy = {"revision": 0, "members": "none"}
    assert store.client.put(f"{PATH}/{key}/access", json=policy).is_success
    assert repo.read_document(snapshot, store.other.id) is None
    assert not repo.write_document(snapshot, store.other.id, "1", expected="")
    before_pause = repo.get(key)
    assert change(store, key, "pause", 1).is_success
    assert not repo.write_document(before_pause, store.owner.id, "2", expected="")
    assert repo.read_document(before_pause, store.owner.id) is None


def test_personal_pins_default_pins_and_admin_only_creation(store):
    c = store.client
    app = create(store)
    key = app["id"]
    pins = {"pins": [key, key]}
    settings = {"who_creates": "admins", "defaults": [key]}
    assert c.put(PATH + "/pins", json=pins).json()["pins"] == [key]
    assert c.put(PATH + "/settings", json=settings).status_code == 403
    assert change(store, key, "submit", 0, expected=HTML).status_code == 200
    store.sign_in(store.other)
    assert c.put(PATH + "/pins", json=pins).status_code == 404
    store.sign_in(store.admin)
    assert c.put(PATH + "/settings", json=settings).status_code == 409
    assert change(store, key, "approve", 1).status_code == 200
    assert c.put(PATH + "/settings", json=settings).json()["pins"] == [key]
    store.sign_in(store.other)
    catalog = c.get(PATH).json()
    assert catalog["pins"] == [key] and not catalog["can_create"]
    assert c.post(PATH, json=DRAFT).status_code == 403
    assert c.put(PATH + "/pins", json={"pins": []}).json()["pins"] == []
    assert c.get(PATH).json()["customized"]
    assert c.put(PATH + "/pins", json={"pins": None}).json()["pins"] == [key]
    store.sign_in(store.owner)
    assert change(store, key, "pause", 1).status_code == 200
    assert change(store, key, "resume", 1).status_code == 403
    store.sign_in(store.other)
    assert c.get(PATH).json()["pins"] == []
    assert c.get(f"{PATH}/{key}/page").status_code == 404
    store.sign_in(store.admin)
    assert change(store, key, "resume", 1).json()["paused"] is False
    assert c.delete(f"{PATH}/{key}").status_code == 200
    assert c.get(PATH).json()["settings"]["defaults"] == []
    assert store.services.workspace_app_repo.history(key) == []
    assert (
        app_workspace_dir(store.owner.id, store.services.paths.root, None) / app["file"]
    ).is_file()


@pytest.mark.parametrize("template", ["feedback", "events", "showcase"])
def test_external_pages_accept_only_their_own_intake_and_only_while_live(store, template):
    c = store.client
    key = create(store, audience="external", template=template)["id"]
    public = f"/api/shares/apps/{key}"
    path = f"{PATH}/{key}"
    assert c.get(public).status_code == 404
    assert change(store, key, "submit", 0, expected=HTML).status_code == 200
    assert c.get(public).status_code == 404
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).status_code == 200
    assert c.get(public).json() == {
        "title": "Release",
        "template": template,
        "version": 1,
        "html": HTML,
    }
    assert "no-store" in c.get(public).headers["cache-control"]
    assert c.get(path + "/document").status_code == 403
    store.sign_in(store.other)
    body = {"message": "  hello  "}
    assert c.post(public + "/feedback", json=body).status_code == (
        200 if template == "feedback" else 404
    )
    assert c.post(path + "/events", json=body).status_code == (200 if template == "events" else 404)
    assert c.get(path + "/events").status_code == 403
    store.sign_in(store.owner)
    pending = c.get(path + "/events").json()
    if template == "showcase":
        assert not pending
    else:
        assert len(pending) == 1 and pending[0]["message"] == "hello"
        event_id = pending[0]["id"]
        assert c.put(f"{path}/events/{event_id}", json={"resolved": True}).status_code == 200
        assert c.get(path + "/events").json() == []
        assert c.get(path + "/events?resolved=true").json()[0]["resolved"]
    assert change(store, key, "pause", 1).status_code == 200
    assert c.get(public).status_code == 404
    assert c.post(public + "/feedback", json=body).status_code == 404
    assert c.post(path + "/events", json=body).status_code == 404


def test_full_inbox_blocks_new_and_reopened_messages_until_there_is_room(store):
    c = store.client
    key = create(store, audience="external", template="feedback")["id"]
    assert change(store, key, "submit", 0, expected=HTML).status_code == 200
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).status_code == 200
    inbox = f"{PATH}/{key}/events"
    feedback = f"/api/shares/apps/{key}/feedback"
    assert c.post(feedback, json={"message": "prior"}).status_code == 200
    item = inbox + "/" + c.get(inbox).json()[0]["id"]
    assert c.put(item, json={"resolved": True}).status_code == 200
    repo = store.services.workspace_app_repo
    for i in range(100):
        assert repo.receive(key, f"item-{i}", str(i), 1) == "ok"
    assert c.post(feedback, json={"message": "new"}).status_code == 429
    assert c.put(item, json={"resolved": False}).status_code == 429
    assert c.put(inbox + "/missing", json={"resolved": False}).status_code == 404
    assert c.put(inbox + "/item-0", json={"resolved": True}).status_code == 200
    assert c.put(item, json={"resolved": False}).status_code == 200
    entries = c.get(inbox).json()
    assert len(entries) == 100 and entries[-1]["message"] == "prior"


def test_rejects_invalid_sources_and_unexpected_template_pairs(store):
    c = store.client
    for changes in (
        {"brief": " "},
        {"title": " "},
        {"title": "a\x00b"},
        {"template": "events"},
        {"audience": "external"},
        {"html": ""},
    ):
        assert c.post(PATH, json={**DRAFT, **changes}).status_code == 422
    for source in ("\x00", " ", "你" * 350000):
        assert c.post(PATH, json={**DRAFT, "html": source}).status_code == 400
    assert not c.get(PATH).json()["apps"]


def test_app_workspace_obeys_user_root_and_rejects_linked_entry(store, tmp_path):
    root = tmp_path / "author"
    root.mkdir()
    store.services.user_policy_repo.set(store.owner.id, POLICY_WORKSPACE_ROOT_DIR, str(root))
    app = create(store)
    directory = creation_workspace(store.services, store.owner, app["workspace_id"], None).root
    assert directory.is_relative_to(root)
    path = directory / app["file"]
    source = tmp_path / "unrelated"
    source.write_text("not an app", encoding="utf8")
    path.unlink()
    os.link(source, path)
    assert store.client.get(f"{PATH}/{app['id']}/page?version=0").status_code == 403
    assert change(store, app["id"], "submit", 0, expected="not an app").status_code == 403


@pytest.mark.parametrize("template", ["feedback", "events"])
def test_delivery_retry_confirms_the_original_without_reopening_or_overwriting(store, template):
    key = create(store, audience="external", template=template)["id"]
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    inbox = f"{PATH}/{key}/events"
    endpoint = f"/api/shares/apps/{key}/feedback" if template == "feedback" else inbox
    c = store.client
    body = {"message": "one", "request_id": "a" * 32, "version": 1}
    assert c.post(endpoint, json=body).json() == {"ok": True}
    assert c.post(endpoint, json=body).is_success
    entries = c.get(inbox).json()
    assert len(entries) == 1
    assert c.put(inbox + "/" + entries[0]["id"], json={"resolved": True}).is_success
    assert c.post(endpoint, json=body).is_success
    other = {**body, "message": "another"}
    response = c.post(endpoint, json=other)
    assert response.status_code == 409 and "another" not in response.text
    assert not c.get(inbox).json()
    assert c.get(inbox + "?resolved=true").json()[0]["message"] == "one"
    assert c.post(endpoint, json={**other, "request_id": "bad"}).status_code == 422
    assert c.post(endpoint, json={**other, "request_id": "b" * 32, "version": 2}).status_code == 409
    assert c.post(endpoint, json={**other, "request_id": "b" * 32}).is_success
    assert change(store, key, "pause", 1).is_success
    assert c.post(endpoint, json=body).status_code == 404


def test_deliveries_and_reopening_share_the_last_free_inbox_slot(store):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    key = create(store, audience="external", template="feedback")["id"]
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    repo = store.services.workspace_app_repo
    for i in range(4):
        assert repo.receive(key, f"prior-{i}", "old", 1) == "ok"
        assert repo.resolve(key, f"prior-{i}", True) == "ok"
    for i in range(99):
        assert repo.receive(key, f"pending-{i}", "pending", 1) == "ok"
    start = Barrier(8)

    def submit(i):
        # Start with all connections ready. Lazy creation can otherwise serialize the test.
        if store.services.db.dialect == "postgresql":
            with store.services.db.connect():
                start.wait(timeout=15)
        start.wait(timeout=15)
        if i < 4:
            return repo.resolve(key, f"prior-{i}", False) == "ok"
        return repo.receive(key, f"new-{i}", "new", 1) == "ok"

    with ThreadPoolExecutor(max_workers=8) as pool:
        assert sum(pool.map(submit, range(8))) == 1


@pytest.mark.parametrize("move_root", [True, False])
def test_only_author_can_recover_a_missing_draft_without_replacing_existing_edits(
    store, tmp_path, move_root
):
    app = create(store)
    key = app["id"]
    path = f"{PATH}/{key}"
    c = store.client
    assert change(store, key, "submit", 0, expected=HTML).is_success
    store.sign_in(store.admin)
    assert change(store, key, "approve", 1).is_success
    store.sign_in(store.owner)
    workspace = creation_workspace(store.services, store.owner, app["workspace_id"], None).root
    draft = workspace / app["file"]
    displaced = workspace if move_root else draft
    displaced.rename(tmp_path / "separate-copy")
    response = c.get(path + "/page?version=0")
    assert response.status_code == 404
    assert response.json()["error"]["details"] == {"draft_missing": True, "last_version": 1}
    body = {"html": "<h1>Recovered</h1>", "expected": None}
    store.sign_in(store.other)
    assert c.put(path + "/draft", json=body).status_code == 403
    store.sign_in(store.admin)
    assert c.put(path + "/draft", json=body).status_code == 403
    store.sign_in(store.owner)
    assert c.put(path + "/draft", json={"html": HTML}).status_code == 422
    assert not draft.exists()
    assert c.put(path + "/draft", json=body).is_success
    stale = c.put(path + "/draft", json={**body, "html": "other editor"})
    assert stale.status_code == 409
    assert draft.read_text() == body["html"]
    assert c.get(path + "/page?version=0").json()["html"] == body["html"]
    assert c.get(path + "/page").json()["html"] == HTML
    assert c.get(path + "/versions").json()[0]["version"] == 1
