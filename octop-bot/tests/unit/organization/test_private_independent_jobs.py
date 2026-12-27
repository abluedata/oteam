"""Separate deliverables have an ordered, immutable association with their own expert."""

import pytest
from tests.unit.organization import test_private_text_turns as turns

env = turns.env
personal_chat = turns.personal_chat
chat = turns.chat

JOBS = ["D1 由质量专家核对37×19", "D2 由功能文档梳理专家写验收标准"]
IDS = ["qa", "doc"]


@pytest.mark.parametrize("prose", [False, True])
def test_each_expert_only_gets_their_own_job_and_common_constraints(chat, prose):
    prefix, suffix = ("请独立派发两项。", "。每人限40字，禁止联网。") if prose else ("", "")
    text = prefix + ("。" if prose else "\n").join(JOBS) + suffix
    response = chat.invoke(text, assignments=JOBS, assistant_ids=IDS)
    assert response["accepted"], response
    assert len(set(response["task_ids"])) == 2
    assert (
        chat.invoke(text, assignments=JOBS, assistant_ids=IDS)["task_ids"] == response["task_ids"]
    )
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == len(chat.reports) == 2
    for idx, agent in enumerate(IDS):
        [msg] = [x for x in chat.inputs if x.tenant_id == agent]
        assert JOBS[idx] in msg.text and JOBS[1 - idx] not in msg.text
        assert prefix in msg.text and suffix in msg.text
        [item] = [row for row in chat.items() if row.group_id == response["task_ids"][idx]]
        assert item.selected_expert_ids == [agent]
        assert item.source_message_id == "current"


def test_changed_later_recipient_conflicts_before_replaying_any_child(chat):
    parts = ["检查格式", "检查内容"]
    text = "\n".join(parts)
    assert chat.invoke(text, assignments=parts, assistant_ids=IDS)["accepted"]
    changed = chat.invoke(text, assignments=parts, assistant_ids=["qa", "git"])
    assert (
        not changed["accepted"] and changed["reason"] == "conflict" and not changed.get("started")
    )
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == 2


@pytest.mark.parametrize(
    "kwargs",
    [
        {"assistant_ids": ["qa", "missing"]},
        {"assistant_ids": ["qa"]},
        {"assistant_ids": ["doc", "qa"]},
        {"assistant_ids": ["qa", "qa"]},
        {"assistant": "qa"},
        {"assistant_ids": IDS, "assistant": "qa"},
    ],
)
def test_bad_recipient_or_shared_fallback_does_not_start_a_sibling(chat, kwargs):
    result = chat.invoke("\n".join(JOBS), assignments=JOBS, **kwargs)
    assert not result["accepted"] and not result.get("started")
    assert not chat.items() and not chat.inputs


@pytest.mark.parametrize(
    "text",
    [
        JOBS[0] + "。不可联网。" + JOBS[1],
        JOBS[1] + "；" + JOBS[0],
        JOBS[0] + "；" + JOBS[0],
    ],
)
def test_cannot_silently_omit_or_reorder_a_clause(chat, text):
    result = chat.invoke(text, assignments=JOBS, assistant_ids=IDS)
    assert not result["accepted"] and not chat.items()


@pytest.mark.parametrize(
    ("ids", "positions"),
    [
        (["qa", "missing"], [2]),
        (["qa", ""], [2]),
        (["doc", "doc"], [1]),
        (["missing", "absent"], [1, 2]),
    ],
)
def test_only_unresolved_positions_are_reported_to_the_coordinator(chat, ids, positions):
    result = chat.invoke("\n".join(JOBS), assignments=JOBS, assistant_ids=ids)
    assert result["accepted"] is False
    assert result["unresolved_assignments"] == positions
    assert not chat.items() and not chat.inputs


def test_team_plus_independent_slices_never_starts_two_joint_deliveries(chat):
    # An automatic grant must never turn an invalid combination into two team orders.
    result = chat.invoke("\n".join(JOBS), assignments=JOBS, assistant_ids=IDS, collaboration="team")
    assert result["accepted"] is False
    assert result["expected_arguments"]["collaboration"] == "team"
    assert not chat.items() and not chat.inputs


OLD = ["第一项交给质量专家算 23×17", "第二项交给蓝鲸验收专员把撤回后可修改写成验收标准"]
PRIOR = "两项分别交付。" + "，".join(OLD) + "。每人限40字，不联网。"
CORRECTION = "第二项改交给功能文档梳理专家。其他要求沿用上一条，现在两项分别派出。"


def test_punctuation_inside_last_slice_does_not_join_counts_to_shared_limits():
    from octop.infra.organization.personal_intent import distinct_jobs

    first, second = distinct_jobs(PRIOR, [OLD[0], OLD[1] + "。"], paired=True)
    assert "23×17\n每人限40字，不联网。" in first
    assert OLD[1] + "。每人限40字，不联网。" in second


def test_correct_one_addressee_without_resending_the_batch_or_sharing_other_jobs(chat):
    chat.history(
        ("prior", "human", PRIOR, chat.owner), ("current", "human", CORRECTION, chat.owner)
    )
    args = {"assignments": OLD, "assistant_ids": IDS, "refs": ["prior"]}
    response = chat.invoke(CORRECTION, **args)
    assert response["accepted"], response
    assert chat.invoke(CORRECTION, **args)["task_ids"] == response["task_ids"]
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == len(chat.reports) == 2
    for idx, agent in enumerate(IDS):
        [msg] = [m for m in chat.inputs if m.tenant_id == agent]
        assert CORRECTION in msg.text and "prior" in msg.text
        assert OLD[idx] in msg.text and OLD[1 - idx] not in msg.text
        assert "每人限40字，不联网。" in msg.text
        [item] = [t for t in chat.items() if t.selected_expert_ids == [agent]]
        assert item.source_message_id == "current"
        assert OLD[idx] in item.title
        assert OLD[idx] in item.request_text and OLD[1 - idx] not in item.request_text
        assert CORRECTION in item.request_text
        assert "source_message_id=" not in item.request_text
        assert "Complete only" not in item.request_text
        assignments = [s.assignment for s in item.execution_steps if s.assignment]
        assert assignments == [item.request_text]
    changed = chat.invoke(CORRECTION, **{**args, "assistant_ids": ["qa", "git"]})
    assert not changed["accepted"] and not changed.get("started")
    assert len(chat.items()) == 2


@pytest.mark.parametrize("prior_rejected", [False, True])
def test_only_one_correction_can_claim_an_unstarted_batch(chat, prior_rejected):
    chat.history(("prior", "human", PRIOR, chat.owner))
    if prior_rejected:
        rejected = chat.invoke(PRIOR, "prior", assignments=OLD, assistant_ids=["qa", "missing"])
        assert rejected["unresolved_assignments"] == [2]
    args = {"assignments": OLD, "assistant_ids": IDS, "refs": ["prior"]}
    first = chat.invoke(CORRECTION, **args)
    assert first["accepted"], first
    assert chat.invoke(CORRECTION, **args)["task_ids"] == first["task_ids"]
    repeat = chat.invoke(CORRECTION, "other-turn", **args)
    assert not repeat["accepted"] and repeat["reason"] == "conflict"
    assert not repeat.get("started")
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == 2


def test_replacing_one_missing_recipient_cannot_redirect_both_jobs(chat):
    chat.history(("prior", "human", PRIOR, chat.owner))
    result = chat.invoke(CORRECTION, assignments=OLD, assistant_ids=["doc", "doc"], refs=["prior"])
    assert not result["accepted"] and result["unresolved_assignments"] == [1]
    assert not chat.items() and not chat.inputs


def test_normal_reference_keeps_literal_text_even_if_it_looks_like_a_batch_header(chat):
    from octop.i18n import tr

    literal = tr("octop_bot.referenced_job", "en", index=1, request="literal user text")
    chat.history(("prior", "human", PRIOR, chat.owner), ("current", "human", literal, chat.owner))
    assert chat.invoke(literal, assistant="qa", refs=["prior"])["accepted"]
    chat.drain()
    [item] = chat.items()
    assert item.request_text == literal
    assert item.title == literal.splitlines()[0][:80]


def test_referenced_jobs_cannot_repeat_an_accepted_source(chat):
    chat.history(("prior", "human", PRIOR, chat.owner))
    assert chat.invoke(PRIOR, "prior", assistant="qa")["accepted"]
    result = chat.invoke(CORRECTION, assignments=OLD, assistant_ids=IDS, refs=["prior"])
    assert not result["accepted"] and result["reason"] == "conflict"
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == 1


def test_corrected_batch_revalidates_the_original_before_each_receipt(chat, monkeypatch):
    chat.history(("prior", "human", PRIOR, chat.owner))
    tasks = chat.org.sessions.registry.personal_tasks
    coordinate = tasks.coordinate

    async def retract(*args, **kwargs):
        accepted = await coordinate(*args, **kwargs)
        chat.history(("prior", "human", "已撤回", chat.owner))
        return accepted

    monkeypatch.setattr(tasks, "coordinate", retract)
    result = chat.invoke(CORRECTION, assignments=OLD, assistant_ids=IDS, refs=["prior"])
    assert not result["accepted"] and result["reason"] == "clarify_missing_material"
    assert result["started"] == 1 and len(result["task_ids"]) == 1
    chat.drain()
    assert len(chat.items()) == len(chat.inputs) == 1
    assert OLD[0] in chat.inputs[0].text and OLD[1] not in chat.inputs[0].text


@pytest.mark.parametrize("case", ["absent", "rewritten", "ambiguous", "not_owned", "not_requested"])
def test_a_batch_cannot_fall_back_to_unverified_or_ambiguous_history(chat, case):
    chat.history(
        ("prior", "human", PRIOR, chat.owner + int(case == "not_owned")),
        ("other", "human", PRIOR, chat.owner),
        ("current", "human", CORRECTION, chat.owner),
    )
    refs = [] if case == "absent" else ["prior", "other"] if case == "ambiguous" else ["prior"]
    result = chat.invoke(
        CORRECTION,
        assignments=[OLD[0], "自拟的第二项"] if case == "rewritten" else OLD,
        assistant_ids=IDS,
        refs=refs,
        can_dispatch=case != "not_requested",
    )
    assert not result["accepted"] and not chat.items() and not chat.inputs


def test_preflight_all_and_keep_consent_guards(chat):
    result = chat.invoke("\n".join(JOBS), assignments=JOBS, assistant_ids=IDS, model="unknown")
    assert not result["accepted"] and not chat.items()
    assert "expected_arguments" not in result
    assert not chat.invoke(
        "\n".join(JOBS), "blocked", assignments=JOBS, assistant_ids=IDS, can_dispatch=False
    )["accepted"]
    assert not chat.items()
