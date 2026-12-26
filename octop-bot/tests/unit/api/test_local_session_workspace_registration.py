"""Initialization connects discovered sessions to browsable workspaces."""

from tests.unit.api.test_local_sessions import PATH, codex_log
from tests.unit.api.test_local_sessions import hub as hub
from tests.unit.api.test_local_sessions import workspace_server as workspace_server

from octop.api.routers import workspaces
from octop.infra.workspaces.local_sessions_init import save_init_state


def test_initialization_registers_selected_directory_and_preserves_sessions(hub, tmp_path):
    hub.app.include_router(workspaces.router, prefix="/api/workspaces")
    project = tmp_path / "discovered-project"
    project.mkdir()
    (project / "README.md").write_text("Project content", encoding="utf-8")
    codex_log(tmp_path, "discovered", project)
    unselected = tmp_path / "unselected-project"
    unselected.mkdir()
    codex_log(tmp_path, "unselected", unselected)
    options = hub.client.get(f"{PATH}/init-options").json()
    selected = next(w for w in options["workspaces"] if w["workspace_path"] == project.as_posix())
    assert selected["is_registered"] is False

    response = hub.client.post(f"{PATH}/init", json={"workspace_ids": [selected["workspace_id"]]})
    assert response.status_code == 200
    workspace_id = response.json()["selected_workspace_ids"][0]
    assert not workspace_id.startswith("local-")
    overview = hub.client.get(PATH).json()
    assert overview["total_sessions"] == 1
    group = overview["workspaces"][0]
    assert group["workspace_id"] == workspace_id
    assert group["is_registered"] is True
    assert group["sessions"][0]["session_key"] == "codex:discovered"
    items = hub.client.get("/api/workspaces").json()["items"]
    assert any(item["id"] == workspace_id for item in items)
    assert all(item["root_path"] != unselected.as_posix() for item in items)
    files = hub.client.get(f"/api/workspaces/{workspace_id}/files").json()
    assert any(entry["name"] == "README.md" for entry in files["entries"])
    content = hub.client.get(f"/api/workspaces/{workspace_id}/file", params={"path": "README.md"})
    assert content.text == "Project content"
    search = hub.client.get(f"/api/workspaces/{workspace_id}/files", params={"q": "CONTENT"})
    (hit,) = search.json()["entries"]
    assert hit["path"] == "README.md"
    assert hit["content_match"] == {"line": 1, "preview": "Project content"}

    assert group["can_write"] is True
    endpoint = f"/api/workspaces/{workspace_id}/file"
    params = {"path": "README.md"}
    update = {"content": "保存后", "expected_content": "Project content"}
    assert hub.client.put(endpoint, params=params, json=update).status_code == 200
    assert (project / "README.md").read_text(encoding="utf-8") == "保存后"
    assert hub.client.get(endpoint, params=params).text == "保存后"
    assert hub.client.put(endpoint, params=params, json=update).status_code == 409
    assert (project / "README.md").read_text(encoding="utf-8") == "保存后"
    assert (
        hub.client.put("/api/workspaces/default/file", params=params, json=update).status_code
        == 403
    )
    hub.sign_in(hub.other)
    assert hub.client.put(endpoint, params=params, json=update).status_code in {403, 404}
    hub.sign_in(hub.admin)

    # Retries with the original discovery ID must reuse the registration.
    retry = hub.client.post(f"{PATH}/init", json={"workspace_ids": [selected["workspace_id"]]})
    assert retry.status_code == 200
    assert retry.json()["selected_workspace_ids"] == [workspace_id]
    assert len(hub.client.get("/api/workspaces").json()["items"]) == len(items)


def test_initialization_rejects_unknown_workspace_without_saving(hub):
    response = hub.client.post(f"{PATH}/init", json={"workspace_ids": ["local-unknown"]})
    assert response.status_code == 404
    assert hub.client.get(PATH).json()["initialized"] is False


def test_initialization_cannot_register_another_users_discovered_directory(hub, tmp_path):
    project = tmp_path / "admin-project"
    project.mkdir()
    codex_log(tmp_path, "admin-session", project)
    options = hub.client.get(f"{PATH}/init-options").json()
    key = next(
        w["workspace_id"]
        for w in options["workspaces"]
        if w["workspace_path"] == project.as_posix()
    )
    hub.sign_in(hub.other)
    response = hub.client.post(f"{PATH}/init", json={"workspace_ids": [key]})
    assert response.status_code == 404
    assert hub.client.get(PATH).json()["initialized"] is False


def test_existing_initialization_is_repaired_without_reinitializing(hub, tmp_path):
    hub.app.include_router(workspaces.router, prefix="/api/workspaces")
    project = tmp_path / "already-open"
    project.mkdir()
    (project / "open.txt").write_text("Existing session file", encoding="utf-8")
    codex_log(tmp_path, "already-open", project)
    options = hub.client.get(f"{PATH}/init-options").json()
    old_key = next(
        w["workspace_id"]
        for w in options["workspaces"]
        if w["workspace_path"] == project.as_posix()
    )
    # Simulate a selection persisted before workspace registration was implemented.
    save_init_state(hub.services, hub.admin, providers=[], workspace_ids=[old_key, "local-offline"])
    before = hub.client.get(f"{PATH}/detail", params={"session_key": "codex:already-open"}).json()
    assert before["session"]["workspace_id"] == old_key

    overview = hub.client.get(PATH).json()
    assert overview["total_sessions"] == 1
    session = overview["recent"][0]
    new_key = session["workspace_id"]
    assert not new_key.startswith("local-")
    assert session["session_key"] == before["session"]["session_key"]
    assert overview["selected_workspace_ids"] == [new_key, "local-offline"]
    assert (
        hub.client.get(f"/api/workspaces/{new_key}/file", params={"path": "open.txt"}).text
        == "Existing session file"
    )
    assert (
        hub.client.get(f"{PATH}/detail", params={"session_key": "codex:already-open"}).json()[
            "session"
        ]["workspace_id"]
        == new_key
    )
    saved = hub.client.get(f"{PATH}/init-options").json()
    assert saved["selected_workspace_ids"] == [new_key, "local-offline"]
    assert hub.client.get(PATH).json()["selected_workspace_ids"] == [new_key, "local-offline"]


def test_workspace_addition_shows_sessions_without_granting_execution(hub, tmp_path):
    hub.app.include_router(workspaces.router, prefix="/api/workspaces")
    project = tmp_path / "from-workspaces"
    project.mkdir()
    codex_log(tmp_path, "attached", project)
    response = hub.client.post("/api/workspaces", json={"location": str(project)})
    assert response.status_code == 200
    key = response.json()["id"]
    overview = hub.client.get(PATH).json()
    assert overview["initialized"]
    assert [w["workspace_id"] for w in overview["workspaces"]] == [key]
    assert overview["recent"][0]["session_key"] == "codex:attached"
    assert hub.client.get(f"{PATH}/init-options").json()["selected_workspace_ids"] == []
    hub.client.post(f"{PATH}/init", json={"workspace_ids": ["default"], "providers": ["codex"]})
    other = tmp_path / "empty"
    other.mkdir()
    new_id = hub.client.post("/api/workspaces", json={"location": str(other)}).json()["id"]
    overview = hub.client.get(PATH).json()
    assert {w["workspace_id"] for w in overview["workspaces"]} == {"default", new_id}
    assert overview["selected_workspace_ids"] == ["default"]
    assert overview["selected_providers"] == ["codex"]
