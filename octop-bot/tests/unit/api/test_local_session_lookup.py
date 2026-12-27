"""A keyed lookup must use the same visibility rules as the session list."""

from unittest.mock import patch

from tests.unit.api import test_local_sessions as sessions

from octop.infra.db.repos.threads import ThreadRow

workspace_server = sessions.workspace_server
hub = sessions.hub


def test_keyed_detail_only_decodes_the_matching_visible_thread(hub, tmp_path):
    hub.sign_in(hub.owner)
    hub.agent("worker", tmp_path)
    hub.agent("second", tmp_path)
    for index in range(60):
        hub.thread("worker", f"thread-{index}", hub.owner, last_active=index + 2)
    hub.thread("worker", "id:with:colons", hub.owner, last_active=1)
    hub.thread("second", "wrong-expert", hub.owner, last_active=1)
    hub.thread("worker", "private", hub.other, last_active=1)
    hub.thread("worker", "shared", hub.other, last_active=1)
    repo = hub.services.thread_repo
    repo.set_contributed("shared", True)
    repo.insert(
        thread_id="group",
        agent_id="worker",
        user_id=hub.owner.id,
        channel_type="octop_bot_group",
        session_key="group",
    )
    sessions.init_all_workspaces(hub)

    def detail(thread_id):
        return hub.client.get(
            f"{sessions.PATH}/detail", params={"session_key": f"oteam:worker:{thread_id}"}
        )

    with patch.object(ThreadRow, "from_row", wraps=ThreadRow.from_row) as decode:
        for tid in ("id:with:colons", "shared"):
            decode.reset_mock()
            response = detail(tid)
            assert response.status_code == 200, response.text
            assert response.json()["session"]["thread_id"] == tid
            assert decode.call_count == 1
        for tid in ("private", "group", "missing", "wrong-expert", ""):
            decode.reset_mock()
            assert detail(tid).status_code == 404
            assert decode.call_count == 0

    visible = repo.list_visible(agent_id="worker", user_id=hub.owner.id, limit=2)
    assert [thread.thread_id for thread in visible] == ["thread-59", "thread-58"]
