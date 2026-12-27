"""Creating an OTeam workspace session never occupies the expert's private DM."""

from tests.unit.api import test_local_sessions as local

from octop.infra.agents.bot_workspace import chief_key
from octop.infra.db.repos.thread_messages import ThreadMessageInput
from octop.infra.gateway.personal_threads import resolve_personal_thread
from octop.infra.gateway.threads import ThreadRegistry

workspace_server = local.workspace_server
hub = local.hub


def test_new_oteam_workspace_session_stays_out_of_expert_dm(hub, tmp_path):
    cwd = tmp_path / "project"
    key = local.register(hub, cwd, "Project")
    hub.agent("chief", tmp_path / "chief", user=hub.admin)
    hub.agent("worker", cwd, user=hub.admin)
    hub.services.settings_repo.set(chief_key(hub.admin.id), "chief")
    body = {"workspace_id": key, "provider": "oteam", "prompt": "inspect"}
    item = hub.client.post(f"{local.PATH}/create", json=body).json()
    thread_id = item["session"]["thread_id"]
    assert item["session_key"] == f"oteam:worker:{thread_id}"
    hub.services.thread_message_repo.append_if_ready(
        thread_id, [ThreadMessageInput("m", "human", '{"content":"inspect"}', 100)]
    )
    dm_key = ThreadRegistry.dashboard_key(agent_id="worker", user_id=hub.admin.id)
    assert hub.services.thread_repo.get(thread_id).session_key != dm_key
    primary = resolve_personal_thread(hub.services.db, "worker", hub.admin.id, dm_key)
    assert primary and primary != thread_id
    assert hub.client.get(
        f"{local.PATH}/detail", params={"session_key": item["session_key"]}
    ).is_success
