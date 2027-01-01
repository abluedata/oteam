"""Execute a single resolved task role with its model, workspace and progress events."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from octop.infra.db.pool import DatabasePool

from .events import task_event_hub
from .external_runner import StageKind
from .pipeline_guards import (
    ExpiredPipelineLeaseError,
    ModelExecutionError,
    current_external_stage_runner,
    current_llm_chat_runner,
)
from .pipeline_launch import FrozenPipelinePlan, ResolvedRoleEngine, build_node_workspace_prompt
from .task_workspace import TaskWorkspace


@dataclass(frozen=True, slots=True)
class RoleStageRunner:
    db: DatabasePool
    group_id: str
    request_id: str
    caller_user_id: int
    runtime: Any | None
    caller_user: Any | None
    plan: FrozenPipelinePlan
    task_ws: TaskWorkspace | None
    cancel_event: threading.Event | None = None
    register_cancel_hook: Callable[[Callable[[], None]], Callable[[], None]] | None = None

    def paused(self) -> bool:
        return self.cancel_event is not None and self.cancel_event.is_set()

    def ensure_active(self) -> None:
        if self.paused():
            raise ExpiredPipelineLeaseError

    async def ask(
        self,
        role: dict[str, Any],
        instruction: str,
        user_prompt: str,
        *,
        node_key: str,
        stream: bool = False,
        stage: StageKind = "executing",
    ) -> tuple[str, ResolvedRoleEngine]:
        self.ensure_active()
        eng = self.plan.engine_for(role)
        ws_note = build_node_workspace_prompt(self.task_ws, stage=stage, engine_kind=eng.kind)
        full_user_prompt = f"{ws_note}\n\n{user_prompt}"

        def on_delta(piece: str) -> None:
            if self.paused():
                return
            task_event_hub.publish(
                self.group_id,
                "draft_delta",
                {
                    "request_id": self.request_id,
                    "node_key": node_key,
                    "stage": stage,
                    "agent_id": role["agent_id"],
                    "role_name": role["name"],
                    "engine_label": eng.engine_label,
                    "delta": piece,
                },
            )

        def on_event(event_type: str, payload: dict[str, Any]) -> None:
            if self.paused():
                return
            task_event_hub.publish(
                self.group_id,
                event_type,
                {
                    "request_id": self.request_id,
                    "node_key": node_key,
                    "agent_id": role["agent_id"],
                    "role_name": role["name"],
                    "engine_label": eng.engine_label,
                    **payload,
                },
            )

        system = "\n\n".join(filter(None, [str(role.get("system_prompt") or ""), instruction]))
        if eng.kind == "external":
            assert self.task_ws is not None
            stage_prompt = f"{system}\n\n{full_user_prompt}" if system else full_user_prompt
            ext_runner = current_external_stage_runner()
            ext_result = await ext_runner(
                runner=eng.runner,
                stage=stage,
                cwd=self.task_ws.work_dir,
                prompt=stage_prompt,
                model=eng.model,
                thought_level=eng.thought_level,
                strict_options=eng.explicit_options,
                on_delta=on_delta if stream else None,
                on_event=on_event,
                cancel_event=self.cancel_event,
                register_cancel_hook=self.register_cancel_hook,
            )
            self.ensure_active()
            if not ext_result.ok or not ext_result.text or not ext_result.text.strip():
                raise ModelExecutionError(
                    ext_result.error_message or "外部智能体执行失败，请检查状态后重试",
                    error_code=ext_result.error_code or "external_execution_failed",
                )
            return ext_result.text, eng

        on_event(
            "engine_started",
            {
                "runner": "",
                "engine_kind": "model",
                "engine_label": eng.engine_label,
                "model": eng.model,
                "stage": stage,
            },
        )
        llm_runner = current_llm_chat_runner()
        result = await llm_runner(
            self.db,
            [{"role": "system", "content": system}, {"role": "user", "content": full_user_prompt}],
            runtime=self.runtime,
            caller_user=self.caller_user,
            caller_user_id=self.caller_user_id,
            group_id=self.group_id,
            agent_id=role["agent_id"],
            preferred_model=eng.model or None,
            pinned_provider=eng.provider_name or None,
            bypass_gateway=eng.bypass_gateway,
            max_tokens=2800 if stream else 1200,
            on_delta=on_delta if stream else None,
            cancel_event=self.cancel_event,
            register_cancel_hook=self.register_cancel_hook,
        )
        self.ensure_active()
        if not result.text or not result.text.strip():
            raise ModelExecutionError(result.error or "模型返回内容为空，请重试")
        return result.text, eng
