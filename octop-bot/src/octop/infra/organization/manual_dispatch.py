"""Reject conflicting shortcut requests without choosing recipients or changing chat routing."""

from __future__ import annotations

import re

from octop.infra.db.pool import DatabasePool
from octop.infra.run_control import ControlError

from .personal_experts import personal_experts, private_task_thread, resolve_experts
from .personal_routing import TaskOptions

# Limit vetoes to explicit clauses. Text about read-only work or a quoted example
# must not silently change the target, strategy or execution permissions.
_VETO = re.compile(
    r"(?:^|[，,。.!！?？;；:：\n])\s*(?:(?:派活[:：]|/delegate\s+)\s*)?"
    r"(?:(?:现在|这次|本次|请|先|暂时|还是|并|也|小\s*o)\s*)*"
    r"(?:(?:不要|不必|不用|不准|禁止|无需|不再|不|别|勿|暂缓|暂停|停止|取消)\s*"
    r"(?:再|立即|直接|继续|自动|现在|马上|本次|这次|任何)*\s*"
    r"(?:派活|派发|派任务|派单|派给|分派|分配任务|委派|转交(?!付(?:结果|物)(?=$|[，,。.!！?？;；\s]))|下发任务|"
    r"(?P<creation>创建任务|新建任务|建单)|"
    r"执行(?:任务)?(?=$|[，,。.!！?？;；:：\s])|"
    r"(?:安排|调用|让|找|交给)(?:任何|其他|别的|其它|任何一位)?(?:助手|专家|智能体|团队|人))"
    r"|(?:取消|暂停|停止|先等等|等一下)(?=$|[，,。.!！?？;；:：\s])"
    r"|(?:please\s+)?(?:do\s+not|don['’]t|never|stop|cancel)\s+"
    r"(?:delegate|delegating|dispatch|assign|execute|run|the\s+task)\b)",
    re.I,
)
_REASSIGN = re.compile(
    r"(?:^|[，,。.!！?？;；:：\n])\s*(?:请)?(?:改派|改交给|改由|换个专家|换一位助手|reassign\b)",
    re.I,
)
_MATERIAL_LABEL = re.compile(
    r"(?<![a-z])([AB])\s*(?:[（(]?v?\d+[)）]?)?\s*[:：]\s*"
    r"(?!(?:尚未|还没|没有|未|暂未)(?:提供|给出|上传|附上)|缺失|待补充)\S",
    re.I,
)
_COMPARE = re.compile(
    r"(?:比较|对比|比对|compare)\s*(?:已提供的\s*)?A\s*(?:/|／|和|与|、|and)\s*B", re.I
)
_MISSING = re.compile(
    r"(?:只|仅)(?:提供|有|给出|给了)(?:了)?\s*[AB](?![a-z])|"
    r"[AB]\s*(?:尚未|还没|没有|未|暂未)(?:提供|给出|上传|附上)|"
    r"(?:缺少|缺失|还缺)\s*[AB](?![a-z])|(?:only\s+[AB]\s+(?:provided|available)|[AB]\s+is\s+missing)",
    re.I,
)
# Legacy manual requests carry only this text and explicitly mounted workspaces.
# A bare comparison plus output preferences does not provide the two documents.
_EMPTY_COMPARISON = re.compile(
    r"(?:[\s,，。.;；、:：]|需求文档|文档|材料|版本|只读|汇总|差异|和|与|冲突|"
    r"(?:只|仅)(?:返回|输出)(?:文字|文本))*"
)


def declines_dispatch(text: str, *, creating: bool = True) -> bool:
    # "Do not create a new task" is compatible with appending to the same run.
    return any(creating or not match["creation"] for match in _VETO.finditer(text))


def requests_reassignment(text: str) -> bool:
    return bool(_REASSIGN.search(text))


def _clarification(text: str, options: TaskOptions) -> str:
    if declines_dispatch(text):
        return "dispatch_declined"
    if re.fullmatch(r"(?:只读|仅返回文字|只返回文字|read[ -]only)[。.!！]?", text, re.I):
        return "clarification_required"
    if (
        not options.assistant
        and not options.assistant_ids
        and re.match(r"^(?:请)?(?:安排|交给|派给|让)\s*[「“【\"].{1,128}?[」”】\"]", text)
    ):
        return "assistant_required"
    comparison = _COMPARE.search(text)
    if comparison:
        # Exclude the request itself. In "compare A/B: ...", B: is not a source.
        rest = text[comparison.end() :]
        material = text[: comparison.start()] + " " + rest
        labels = set(_MATERIAL_LABEL.findall(material.upper()))
        if len(labels) < 2 and (
            _MISSING.search(material)
            or (not options.has_workspace and (labels or _EMPTY_COMPARISON.fullmatch(rest)))
        ):
            return "clarify_missing_material"
    return ""


def check_manual(
    db: DatabasePool, owner: int, source_id: str, text: str, options: TaskOptions
) -> None:
    # Manual jobs have no model turn or recipient snapshot to validate.
    private_task_thread(db, owner, source_id, chief_only=True)
    reason = _clarification(text, options)
    if reason:
        if options.assistant or options.assistant_ids:
            # Preserve the existing unavailable-target error, even on invalid requests.
            resolve_experts(options, personal_experts(db, owner))
        raise ControlError(reason)
