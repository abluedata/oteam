"""Manual shortcuts must not override an explicit refusal or invent a missing source."""

import pytest
from tests.unit.organization import test_message_links as links

env = links.env
personal_chat = links.personal_chat
URL = "/api/organization/chat-coordination"


@pytest.fixture
def manual(personal_chat):
    client, runs, _, users = personal_chat
    repo = client.app.state.octop_server.services.agent_repo
    for key in ("first", "selected"):
        repo.create(agent_id=key, name="专家" + key, user_id=users["xiaoli"])
        repo.set_state(key, "running")

    async def execute(*args):
        return "local"

    runs.org.executor = execute

    def send(text, execution=None):
        return client.post(
            URL,
            json={
                "source_id": "chief-thread",
                "command_id": "manual",
                "instruction": text,
                "execution": execution or {},
            },
        )

    yield send
    for item in client.get(links.PERSONAL).json()["items"]:
        client.portal.call(runs.org.drain, runs.org.principal(users["xiaoli"]), item["run_id"])


@pytest.mark.parametrize(
    "text,reason",
    [
        ("请勿派发任务，比较 A/B", "dispatch_declined"),
        ("请不要安排任何助手，直接汇总", "dispatch_declined"),
        ("请勿新建任务，请在当前对话分析。", "dispatch_declined"),
        ("别派任务，直接回答", "dispatch_declined"),
        ("暂时不要安排任何专家，先只回复。", "dispatch_declined"),
        ("请直接回答，不派活。", "dispatch_declined"),
        ("派活：先别执行，等我发完材料", "dispatch_declined"),
        ("/delegate Please do not delegate, just summarize", "dispatch_declined"),
        ("比较 A/B，只提供 A：旧版", "clarify_missing_material"),
        ("比较 A/B：只提供 A：旧版", "clarify_missing_material"),
        ("比较 A/B。A：旧版。B：尚未提供。", "clarify_missing_material"),
        ("比较 A/B，A：旧版", "clarify_missing_material"),
        ("请比较 A/B。A：旧版。B：", "clarify_missing_material"),
        ("比较 A 和 B。B 尚未提供。", "clarify_missing_material"),
        ("请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。", "clarify_missing_material"),
        ("只读", "clarification_required"),
        ("请安排「功能规划助手」整理需求", "assistant_required"),
    ],
)
def test_manual_contradictions_never_fall_back_to_a_default_expert(
    manual, personal_chat, text, reason
):
    response = manual(text)
    assert response.status_code == 409 and reason in response.text, response.text
    assert not personal_chat[1].org.goals.list_for(personal_chat[3]["xiaoli"])


@pytest.mark.parametrize(
    "text",
    [
        "请不要安排任何助手，直接汇总",
        "比较 A/B，只提供 A：旧版",
    ],
)
def test_selected_expert_does_not_override_a_clear_veto_or_missing_material(manual, text):
    assert manual(text, {"assistant": "selected"}).status_code == 409


@pytest.mark.parametrize(
    "text",
    [
        "请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。A v1：管理员。B v2：全员。",
        "A：旧版。B：新版。请比较 A/B。",
        "比较 A/B，A：只有 A 支持导出。B：需要申报。",
        "只读整理需求，禁止写文件。不要修改其他数据。",
        "整理例句「请勿派发任务，比较 A/B」的语法。",
        "请安排「功能规划助手」整理需求",
        "请解释 A/B 测试的流程",
    ],
)
def test_explicit_manual_target_remains_the_only_recipient(manual, text):
    response = manual(text, {"assistant": "selected"})
    assert response.status_code == 200, response.text
    assert response.json()["selected_expert_ids"] == ["selected"]
    assert response.json()["strategy"] == "single"
