"""Strict structured results for code review and bounded rework."""

from __future__ import annotations

import json
import re
from typing import Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

REVIEW_FORMAT = (
    '只返回一个 JSON 对象，字段为 verdict（"passed" 或 "needs_fix"）、summary（核对依据）、'
    "fixed_gap（按文件和行号列明具体缺陷、影响及修复要求，通过时为空）、attention（待人工确认项）。"
    "缺少必要依据、遗漏要求或发现阻塞问题时必须返回 needs_fix。不得虚构已执行的验证。"
)


def structured_result(text: str) -> Any:
    def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("duplicate field")
        return result

    block = re.fullmatch(r"\s*\x60{3}(?:json)?\s*(.*?)\s*\x60{3}\s*", text, re.I | re.S)
    try:
        return json.loads(block[1] if block else text, object_pairs_hook=unique)
    except RecursionError as exc:
        raise ValueError("nested result") from exc


class CodeReview(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    verdict: Literal["passed", "needs_fix"]
    fixed_gap: str = Field(default="", max_length=4000)
    summary: str = Field(default="", max_length=2000)
    attention: str = Field(default="", max_length=2000)
    executor: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if (self.verdict == "needs_fix") != bool(self.fixed_gap):
            raise ValueError("inconsistent review")
        if self.verdict == "passed" and self.executor is not None:
            raise ValueError("unexpected rework")
        return self
