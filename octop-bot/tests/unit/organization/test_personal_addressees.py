"""Eligibility is scoped to the user addressing a peer, not a guess by the dispatcher."""

from types import SimpleNamespace

import pytest

from octop.infra.organization.personal_addressees import addressed_experts
from octop.infra.organization.personal_experts import ExpertRef

SELF = ExpertRef(agent_id="mine", name="产品专家")
TEST = ExpertRef(agent_id="qa", name="测试专家")
UI = ExpertRef(agent_id="ui", name="UI Designer")
SOURCE = SimpleNamespace(kind="expert", is_shared=False, config_json=None, agent_id=SELF.agent_id)


@pytest.mark.parametrize(
    ("text", "peer"),
    [
        ("请让测试专家复测。", TEST),
        ("分别让测试专家查边界，你自己准备通知。", TEST),
        ("帮我把这条清单交给测试专家验证边界", TEST),
        ("把问题转交给测试专家定位一下", TEST),
        ("测试专家，请你复测一下", TEST),
        ("＠测试专家 单独试一下", TEST),
        ("你自己准备清单，另请测试专家把关", TEST),
        ("@UI-Designer 核对间距", UI),
        ("Please ask UI Designer to review.", UI),
        ("请交给 UI Designer 复查。", UI),
    ],
)
def test_address_only_makes_a_named_peer_available(text, peer):
    assert addressed_experts(SOURCE, [UI, SELF, TEST], text) == [SELF, peer]


@pytest.mark.parametrize(
    "text",
    [
        "测试专家上次做过什么？",
        "我手上有测试专家的例子。",
        "请别让 @测试专家 复测",
        "别 @测试专家 复测了。",
        "先别转给测试专家。",
        "你别把这件事交给测试专家。",
        "不需要找测试专家，自己处理。",
        "@测试专家，先别执行。",
        "请测试专家先不要复测。",
        "不要请测试专家和 UI Designer 确认。",
        "Please do NOT ask UI Designer or 测试专家 to review.",
        "不要把这个交给测试专家",
        "请让测试专家不要执行。",
        "Do not ask UI Designer for help.",
        "Don't involve @UI-Designer here.",
        "解释一下 '@测试专家 复测' 的含义。",
        "他写的是「让测试专家继续」",
        "> @测试专家 这个你处理\n我想知道上面在说什么。",
        "example@测试专家 是邮箱示例",
        "@UI-Designer-Pro please help",
        "请让测试专家助理写清单",
        "谁负责给测试专家的材料？",
    ],
)
def test_negative_mentions_are_not_recipients(text):
    assert addressed_experts(SOURCE, [UI, SELF, TEST], text) == [SELF]


def test_only_complete_unique_names_count_including_picker_tokens():
    twin = ExpertRef(agent_id="qa2", name=TEST.name)
    extended = ExpertRef(agent_id="qa3", name="测试专家小李")
    alias = ExpertRef(agent_id="ui2", name="UI-Designer")
    assert addressed_experts(SOURCE, [SELF, TEST, twin], "让测试专家复测") == [SELF]
    assert addressed_experts(SOURCE, [SELF, UI, alias], "@UI-Designer 复核") == [SELF]
    assert addressed_experts(SOURCE, [SELF, TEST, extended], "请让测试专家小李复测") == [
        SELF,
        extended,
    ]


def test_joint_recipients_require_an_unbroken_list_after_an_address():
    peers = [SELF, TEST, UI]
    assert addressed_experts(SOURCE, peers, "请让测试专家和 UI Designer 一起验收。") == peers
    assert addressed_experts(SOURCE, peers, "请测试专家、UI Designer 一起复查") == peers
    assert addressed_experts(SOURCE, peers, "Ask UI Designer and 测试专家 to check.") == peers
    assert addressed_experts(SOURCE, peers, "让测试专家核对 UI Designer 的反馈") == [SELF, TEST]
    assert addressed_experts(SOURCE, peers, "请测试专家复核，别让 UI Designer 参与") == [SELF, TEST]
