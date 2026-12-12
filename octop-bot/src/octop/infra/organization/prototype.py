"""A declarative state transition. Model output is always data, never HTML or a program."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from octop.infra.run_control import ControlError, Snapshot

PROMPT = """按已确认的要求设计一个需要本人二次确认的状态操作。只输出一个下列形式的 Markdown 代码块。
```oteam-prototype
{"title":"对象名称","label":"操作按钮名","confirm":"明确二次确认提示","initial":"操作前状态","result":"操作后状态","denied":"状态不允许时的提示","endpoint":"/resource/action"}
```
请替换示例全部字段。endpoint 仅含小写英文、数字、连字符、斜杠，表示拟议接口。不要输出脚本、身份、真实地址、凭据或执行命令。"""

type Label = Annotated[str, Field(min_length=1, max_length=80, pattern=r"^[^<>\x00-\x1f]+$")]


class Prototype(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: Label
    label: Label
    confirm: Label
    initial: Label
    result: Label
    denied: Label
    endpoint: str = Field(max_length=120, pattern=r"^(/[a-z][a-z0-9-]*){1,6}$")

    @model_validator(mode="after")
    def different(self) -> Self:
        if self.initial == self.result:
            raise ValueError("same state")
        return self


class ContractBundle(BaseModel):
    prototype: Prototype
    sha256: str
    files: dict[str, str]
    requirements_version: int


def parse(text: str) -> Prototype:
    block = re.fullmatch(r"\s*```oteam-prototype\s+(\{.*\})\s*```\s*", text, re.DOTALL)
    if block:
        try:
            return Prototype.model_validate_json(block.group(1))
        except ValidationError:
            pass
    raise ControlError("invalid_prototype")


def _files(p: Prototype) -> dict[str, str]:
    # Serialize literals in the target language. No string is interpreted as source or a filename.
    payload = json.dumps(p.model_dump(), ensure_ascii=False, sort_keys=True)
    return {
        "frontend/transition.ts": """// Pass an authenticated client and an explicit user confirmation.
export const spec = """
        + payload
        + """ as const;

export async function apply(
  state: string,
  confirmed: boolean,
  revision: number,
  id: string,
  post: (url: string, body: { id: string, revision: number }) => Promise<string>
): Promise<string> {
  if (!confirmed) return state;
  if (state !== spec.initial) throw new Error(spec.denied);
  return post(spec.endpoint, { id, revision });
}
""",
        "backend/transition.py": '''"""Example pure handler. The caller must authenticate, authorize and commit atomically."""
SPEC = '''
        + payload
        + """


def transition(record, *, actor_id, expected_revision):
    # record is read on the server. Never trust a client-supplied state or owner.
    if not actor_id or record["owner"] != actor_id:
        return 403, record
    if record["revision"] != expected_revision or record["state"] != SPEC["initial"]:
        return 409, record
    return 200, {**record, "state": SPEC["result"], "revision": expected_revision + 1}
""",
        "backend/test_transition.py": '''"""Contract tests for '''
        + p.endpoint
        + '''."""
from transition import SPEC, transition


def test_access_transition_and_duplicate():
    old = {"owner": 1, "state": SPEC["initial"], "revision": 1}
    assert transition(old, actor_id=2, expected_revision=1) == (403, old)
    status, new = transition(old, actor_id=1, expected_revision=1)
    assert status == 200 and new["state"] == SPEC["result"]
    assert transition(new, actor_id=1, expected_revision=1) == (409, new)
    assert transition(new, actor_id=1, expected_revision=2) == (409, new)
''',
    }


def generate(snap: Snapshot) -> ContractBundle:
    version = snap.requirements_version
    step = next(
        (
            s
            for s in snap.steps
            if s.node_id == "prototype-draft"
            and s.status == "completed"
            and s.requirements_version == version
        ),
        None,
    )
    msg = next((m for m in snap.messages if step and m.message_id == step.step_id), None)
    if not msg:
        raise ControlError("blocked")
    digest = hashlib.sha256(msg.text.encode()).hexdigest()
    for kind in ("prototype", "execution"):
        if not any(
            p.kind == kind and p.requirements_version == version and digest in p.summary
            for p in snap.confirmations
        ):
            raise ControlError("stale")
    spec = parse(msg.text)
    files = _files(spec)
    sha = hashlib.sha256(json.dumps(files, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return ContractBundle(prototype=spec, sha256=sha, files=files, requirements_version=version)


def bundle_for(snap: Snapshot) -> ContractBundle:
    step = next(
        (
            s
            for s in snap.steps
            if s.node_id == "contract"
            and s.status == "completed"
            and s.requirements_version == snap.requirements_version
        ),
        None,
    )
    if not step or snap.status not in ("waiting", "running", "accepted", "completed"):
        raise ControlError("blocked")
    bundle = generate(snap)
    if step.evidence != "contract:" + bundle.sha256:
        raise ControlError("stale")
    return bundle
