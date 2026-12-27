"""Aggregate session metrics from trajectory events."""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass

from octop.infra.db.repos.trajectory_events import TrajectoryEvent, TrajectoryMetricRow


@dataclass(frozen=True)
class TrajectoryMetrics:
    turns: int
    steps: int
    llm_duration_ms: float | None
    tool_duration_ms: float | None
    ttft_avg_ms: float | None
    tok_per_s: float | None
    cache_hit_ratio: float | None
    input_tokens: int | None
    output_tokens: int | None
    cache_read_tokens: int | None


def _numeric(value: object) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _int_value(value: object) -> int | None:
    number = _numeric(value)
    if number is None:
        return None
    return int(number)


@dataclass(slots=True)
class _Average:
    """Streaming compensated float sum, matching Python 3.12+ sum(values)."""

    total: float = 0.0
    correction: float = 0.0
    count: int = 0

    def add(self, raw: object) -> None:
        value = _numeric(raw)
        if value is None:
            return
        updated = self.total + value
        if abs(self.total) >= abs(value):
            self.correction += (self.total - updated) + value
        else:
            self.correction += (value - updated) + self.total
        self.total = updated
        self.count += 1

    def mean(self) -> float | None:
        if not self.count:
            return None
        total = self.total
        if self.correction and math.isfinite(self.correction):
            total += self.correction
        return total / self.count


def aggregate_metrics(events: Iterable[TrajectoryEvent | TrajectoryMetricRow]) -> TrajectoryMetrics:
    """Roll up session metrics from trajectory events.

    Each user event counts as one turn. Lifecycle updates such as retries
    and completion do not add steps. Duration and token fields sum across
    events. ``ttft_avg_ms`` and ``tok_per_s`` average assistant payloads.
    ``cache_hit_ratio`` is ``cache_read / (input + cache_read)`` when both sums
    exist. Missing numeric inputs stay ``None``.
    """
    turns = steps = 0
    llm_duration: float | None = None
    tool_duration: float | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_read_tokens: int | None = None
    ttft = _Average()
    throughput = _Average()
    for event in events:
        kind, payload = event.kind, event.payload
        if kind != "turn":
            steps += 1
        if kind == "user":
            turns += 1
        elif kind == "assistant":
            if (duration := _numeric(payload.get("llm_duration_ms"))) is not None:
                llm_duration = (llm_duration or 0.0) + duration
            ttft.add(payload.get("ttft_ms"))
            throughput.add(payload.get("tok_per_s"))
        elif kind == "tool" and (duration := _numeric(payload.get("tool_duration_ms"))) is not None:
            tool_duration = (tool_duration or 0.0) + duration
        if (tokens := _int_value(payload.get("input_tokens"))) is not None:
            input_tokens = (input_tokens or 0) + tokens
        if (tokens := _int_value(payload.get("output_tokens"))) is not None:
            output_tokens = (output_tokens or 0) + tokens
        if (tokens := _int_value(payload.get("cache_read_tokens"))) is not None:
            cache_read_tokens = (cache_read_tokens or 0) + tokens

    cache_hit_ratio: float | None = None
    if input_tokens is not None and cache_read_tokens is not None:
        denom = input_tokens + cache_read_tokens
        if denom > 0:
            cache_hit_ratio = cache_read_tokens / denom

    return TrajectoryMetrics(
        turns=turns,
        steps=steps,
        llm_duration_ms=llm_duration,
        tool_duration_ms=tool_duration,
        ttft_avg_ms=ttft.mean(),
        tok_per_s=throughput.mean(),
        cache_hit_ratio=cache_hit_ratio,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cache_read_tokens=cache_read_tokens,
    )
