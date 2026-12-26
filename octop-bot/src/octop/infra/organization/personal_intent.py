"""Conservative checks on the original chief turn, before model-selected tool arguments."""

import re

from octop.infra.run_control import ControlError

NO_DISPATCH = re.compile(
    r"只(?:需)?回答|仅回答|(?:不(?:要|用|必|得|允许)?|禁止|别|无需|勿|严禁)\s*"
    r"(?:再|向任何人)?(?:派发|派活|分派|委派|派给|指派|委托|安排|(?:让|找|调用)(?:任何|其他|其它|一位)?(?:助手|专家|智能体)|创建任务|转交|交给)"
    r"|\b(?:do not|don't|never) (?:delegate|dispatch|assign)|\banswer only\b",
    re.I,
)
READ_ONLY = re.compile(
    r"只读|纯文字|(?:只|仅)(?:在当前会话)?(?:返回|输出)(?:纯)?(?:文字|文本)|"
    r"(?:禁止|勿|别|不(?:要|得)?)\s*(?:写|改|修改|删除|发布|发送|外发|执行)|read.only|text only|do not write",
    re.I,
)
FOLLOW = re.compile(
    r"继续(?:做|任务|执行|处理)|刚才那个|补充要求|续接|\bcontinue (?:that|task)\b", re.I
)
EXECUTE = re.compile(
    r"比较|汇总|整理|列出|分析|生成|撰写|实现|安排|交给|派给|指派|委托|分工|找.+专家|\b(?:compare|summarize|delegate|assign)\b",
    re.I,
)


def decide(text: str) -> str:
    if NO_DISPATCH.search(text):
        return "restricted"
    if FOLLOW.search(text):
        return "follow_up"
    if re.search(r"^(?:请问)?(?:如何|怎么|能否|能不能|可以吗|你能)|是什么意思", text):
        return "question"
    if EXECUTE.search(text):
        return "execute"
    if re.search(r"是什么|什么意思|怎么用|如何|[?？]\s*$", text):
        return "question"
    return "unspecified"


def check_target(text: str, ids: list[str]) -> str:
    matches = [
        gid
        for gid in ids
        if re.search(r"(?<![a-zA-Z0-9_-])" + re.escape(gid) + r"(?![a-zA-Z0-9_-])", text)
    ]
    if len(matches) != 1 or not re.match(
        r"^\s*(?:请)?(?:继续任务|续接|continue task)\s*[：:#]?\s*" + re.escape(matches[0]),
        text,
        re.I,
    ):
        raise ControlError("clarification_required")
    return matches[0]


PAIR = re.compile(r"(?<![a-z])A\s*(?:[/／、和与]|and)\s*B(?![a-z])", re.I)


def missing_pair(text: str) -> bool:
    """The private text tool sends only this turn, never implied prior documents."""
    if not PAIR.search(text) or not re.search(r"比较|对比|比对|差异|compare|diff", text, re.I):
        return False
    body = PAIR.sub("", text)
    return not all(
        re.search(
            rf"(?<![a-z0-9]){key}\s*(?:版(?:本)?|v[\d.]+)?\s*[:：]\s*(?![AB]\s*(?:v[\d.]+)?\s*[:：])[^\s。；;，,]",
            body,
            re.I,
        )
        for key in ("A", "B")
    )


def dispatch_block(text: str, *, workspace: bool = False, split: bool = False) -> str | None:
    if NO_DISPATCH.search(text):
        return "not_a_personal_request"
    if (workspace or split) and READ_ONLY.search(text):
        return "readonly_requires_intact_text"
    if not workspace and missing_pair(text):
        return "clarify_missing_material"
    if split and (
        PAIR.search(text)
        or re.search(r"材料|附件|禁止|不得|仅限|不可|不要|请勿|must not|never", text, re.I)
    ):
        return "requires_intact_text"
    return None


def intact_split(omitted: list[str], workspace: str) -> bool:
    """Allow only separators and a separate-report directive outside the verbatim jobs."""
    prefix = omitted[0].strip()
    if workspace:
        prefix = re.sub(r"^in\s+" + re.escape(workspace) + r"\s*[,，]\s*", "", prefix, flags=re.I)
    prefix = re.sub(
        r"^(?:(?:send back )?separate reports|(?:请)?分别(?:处理|汇报|报告|返回))",
        "",
        prefix,
        flags=re.I,
    )
    return not re.search(r"[^\s.,:;，。；：、]", prefix + "".join(omitted[1:]))
