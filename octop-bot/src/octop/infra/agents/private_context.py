"""Trusted private dashboard context shared by native and managed chiefs."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any

from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.messages import ToolMessage
from langgraph.config import get_config
from langgraph.prebuilt.tool_node import ToolCallRequest
from langgraph.types import Command
from octop_harness.middleware.conversation_mode import CONFIG_EXTRA_READ_KEY

from octop.i18n import tr
from octop.infra.agents.assignment_turn import is_assignment_turn
from octop.infra.agents.bot_workspace import chief_key
from octop.infra.agents.middleware.team_dispatch import CONFIG_KEY
from octop.infra.agents.settings.execution_engine import get_execution_engine
from octop.infra.agents.teams.file_target import BRIDGE_TARGET_KEY, DIR_KEY, HOST_KEY
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.goals import module_allowed
from octop.infra.organization.personal_actions import fingerprint
from octop.infra.organization.personal_addressees import addressed_experts
from octop.infra.organization.personal_experts import (
    chief_runner,
    is_expert_chat,
    live_expert,
    personal_experts,
)
from octop.infra.organization.personal_materials import matches_source, owned_text
from octop.infra.utils.locale import resolve_user_locale
from octop.infra.workspaces.assignment_copy import FILE_TOOLS

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.db.repos.thread_messages import ThreadMessageRepo
    from octop.infra.organization.message_links import LinkedTaskMessage

_HISTORY_WINDOW = 96
_MAX_REFS = 24
_MAX_TASKS = 12
_MAX_EXPERTS = 48
_READ_TOOLS = ("octop_bot_roster", "octop_bot_progress")
_HANDOFF_BYPASSES = frozenset({"ask_agent", "agent_list", "task", "call_agent", "acp_runner"})


_LOCAL_TOOLS = FILE_TOOLS | {"execute", "shell", "bash", "send_file_to_user"}


def _read_only(cfg: dict[str, Any]) -> bool:
    return (
        cfg.get("octop_bot_read_only") is True
        or cfg.get("conversation_mode") in ("ask", "plan")
        or cfg.get("acp_session_mode") in ("ask", "plan")
        or (cfg.get("personal_request") or {}).get("can_dispatch", True) is not True
    )


def private_tool_allowed(cfg: dict[str, Any], name: str) -> bool:
    name = name.rsplit("/", 1)[-1]
    if cfg.get("octop_bot_text_only") and name in _LOCAL_TOOLS:
        return False
    if (
        cfg.get("octop_bot_attachment")
        and not cfg.get("personal_request")
        and name
        in {
            "octop_bot_delegate",
            "octop_bot_propose_dispatch",
            "octop_bot_tell_task",
            "octop_bot_reply_task",
        }
    ):
        return False
    if name in _HANDOFF_BYPASSES:
        return False
    return not name.startswith("octop_bot_") or name in _READ_TOOLS or not _read_only(cfg)


def _recent_texts(
    repo: ThreadMessageRepo, turn: dict[str, Any], *, resume: bool, locale: str
) -> tuple[list[dict[str, str]], bool]:
    owner, tid, mid = turn["owner_id"], turn["thread_id"], turn["message_id"]
    anchor = repo.anchored_message(tid, None, mid)
    if anchor and not matches_source(anchor, owner, turn):
        raise OctopError.localized(ErrorCode.CHAT_MESSAGE_CONFLICT, locale)
    ready = repo.projection_status(tid) == "ready"
    if not resume:
        turn.update(
            history_ready=ready,
            history_end=anchor.seq - 1 if anchor else repo.head(tid),
            refs={},
        )
    if not ready or not turn["history_ready"]:
        return [], False

    end = turn["history_end"]
    start = max(0, end - _HISTORY_WINDOW)
    visible: list[dict[str, str]] = []
    complete = not start
    for row in reversed(repo.range_rows(tid, start, end)):
        if not row.message_id or row.message_id == mid or (anchor and row.seq >= anchor.seq):
            continue
        text = owned_text(row, owner)
        if not text.strip():
            continue
        digest = hashlib.sha256(text.encode()).hexdigest()
        if resume and turn["refs"].get(row.message_id) != digest:
            complete = False
            continue
        if len(visible) == _MAX_REFS:
            complete = False
            break
        turn["refs"][row.message_id] = digest
        visible.append({"message_id": row.message_id, "preview": text[:160]})
    visible.reverse()
    return visible, complete and len(visible) == len(turn["refs"])


def _task_preview(item: LinkedTaskMessage, can_dispatch: bool) -> dict[str, Any]:
    executors = item.selected_experts or list(
        dict.fromkeys(step.expert_name for step in item.execution_steps if step.expert_name)
    )
    actions = ["progress"]
    preview = {
        "task_id": item.group_id,
        "parent_task_id": item.parent_task_id,
        "title": item.title[:160],
        "status": item.status,
        "executors": executors,
        "actions": actions,
    }
    if can_dispatch and not item.workspace_name and not item.workspace_mounts:
        if item.can_guide:
            actions.append("append")
        elif item.status == "completed" and item.strategy == "single" and item.selected_experts:
            actions.append("reopen")
            preview["result_ref"] = "result:" + item.group_id
            if item.text_filename:
                preview["file_ref"] = "file:" + item.group_id
                preview["text_filename"] = item.text_filename
        elif item.status == "waiting" and item.question_id:
            actions.append("reply")
            preview.update(question_id=item.question_id, question_text=item.question_text[:240])
    return preview


def _snapshot(
    manager: AgentManager, req: dict[str, Any], turn: dict[str, Any], *, locale: str
) -> dict[str, Any]:
    owner, tid = turn["owner_id"], turn["thread_id"]
    repos = manager._repos
    cfg = req["configurable"]
    resume = turn.get("version") == 2
    chief = manager.get_row(turn["chief_id"])
    if not chief or chief.user_id != owner or not chief.enabled:
        raise OctopError.localized(ErrorCode.FORBIDDEN)
    can_dispatch = not _read_only(cfg)
    # Harness configurable values override top-level defaults. Never use the
    # planned model as proof for a different, automatic or managed route.
    model = req.get("model")
    if (
        not isinstance(model, str)
        or cfg.get("model", model) != model
        or cfg.get("octop_auto_route")
        or manager.effective_managed_runner(chief)
        or (resume and turn.get("model") != model)
    ):
        model = ""
    turn.update(can_dispatch=can_dispatch, model=model)
    texts, history_complete = _recent_texts(
        repos.thread_message_repo, turn, resume=resume, locale=locale
    )
    roster = personal_experts(
        repos.db, owner, bound=True, default_runner=chief_runner(repos.db), source_thread=tid
    )
    roster = [e for e in roster if live_expert(manager.get_agent, e.agent_id)]
    identity = {}
    if repos.settings_repo.get(chief_key(owner)) != chief.agent_id:
        roster = addressed_experts(chief, roster, turn["text"])
        identity = {
            "self": {
                "agent_id": chief.agent_id,
                "name": chief.name,
                "description": (chief.description or "")[:240],
            }
        }
    workspace = {e.agent_id for e in personal_experts(repos.db, owner)}
    tasks = (
        manager.personal_tasks.personal_progress(owner, tid, limit=_MAX_TASKS + 1)
        if manager.personal_tasks
        else []
    )
    if not resume:
        turn.update(
            version=2,
            dispatch_engine=fingerprint(get_execution_engine(repos.settings_repo).to_dict()),
            dispatch_targets={e.agent_id: e.model_dump() for e in roster[:_MAX_EXPERTS]},
            assistant_ids=[e.agent_id for e in roster[:_MAX_EXPERTS]],
            assistant_names={e.agent_id: e.name for e in roster[:_MAX_EXPERTS]},
            tasks={item.group_id: item.version_snapshot() for item in tasks[:_MAX_TASKS]},
        )
    experts = [
        {
            "agent_id": e.agent_id,
            "name": e.name,
            "description": e.description[:180],
            "workspace": e.agent_id in workspace,
            "external": bool(e.runner),
        }
        for e in roster
        if e.agent_id in turn["assistant_ids"]
        and turn.get("assistant_names", {}).get(e.agent_id) == e.name
    ]
    superseded = {item.parent_task_id for item in tasks if item.parent_task_id}
    previews = [
        _task_preview(item, can_dispatch and item.group_id not in superseded)
        for item in tasks
        if turn["tasks"].get(item.group_id) == item.version_snapshot()
    ]
    if not resume:
        turn["task_refs"] = {
            item[key]: turn["tasks"][item["task_id"]]
            for item in previews
            for key in ("result_ref", "file_ref")
            if key in item
        }
    return {
        **identity,
        "can_dispatch": can_dispatch,
        **(
            (
                {"text_filename": turn["attachments"][0]["filename"]}
                if turn["attachments"][0].get("kind") == "file"
                else {"image_count": len(turn["attachments"])}
            )
            if turn.get("attachments")
            else {}
        ),
        "experts": experts,
        "experts_complete": len(experts) == len(roster),
        "tasks": previews,
        "tasks_complete": len(previews) == len(tasks),
        "history": texts,
        "history_complete": history_complete,
    }


def _scope_private_files(cfg: dict[str, Any], agent: str, tid: str) -> None:
    # Native image blocks use the same isolated chat as text. Only the legacy
    # file-reader flow, an explicit team binding or a task copy needs file access.
    cfg["octop_bot_private_chat"] = True
    bound = cfg.get(DIR_KEY) and (cfg.get(HOST_KEY) or cfg.get(BRIDGE_TARGET_KEY))
    needs_files = cfg.get("octop_bot_attachment") is True and not (
        cfg.get("personal_request") or {}
    ).get("attachments")
    cfg["octop_bot_text_only"] = not (bound or is_assignment_turn(agent, tid) or needs_files)


def prepare_dashboard_context(manager: AgentManager, agent_id: str, req: dict[str, Any]) -> None:
    cfg = dict(req.get("configurable") or {})
    if cfg.get("octop_bot_browser") is True:
        req["configurable"] = cfg
        prepare_private_context(manager, agent_id, req)
        return
    # A dashboard client can omit the toolbar flag. Verify identity server-side
    # without enabling handoff tools on an entry point which didn't request them.
    uid = str(req.get("user") or "")
    tid = str(req.get("thread_id") or "")
    if not tid or not uid.isdecimal() or req.get("source") == "octop_bot_group/octop-bot":
        return
    repos = manager._repos
    if repos.settings_repo.get(chief_key(int(uid))) != agent_id:
        return
    thread = repos.thread_repo.get(tid)
    if (
        thread
        and thread.user_id == int(uid)
        and thread.agent_id == agent_id
        and not thread.contributed
        and thread.channel_type == "dashboard"
    ):
        _scope_private_files(cfg, agent_id, tid)
        req["configurable"] = cfg


def prepare_private_context(
    manager: AgentManager, agent_id: str, req: dict[str, Any]
) -> dict[str, Any]:
    """Attach a bounded data briefing. Keep the full text and digests out of the prompt."""
    cfg = req["configurable"]
    uid = str(req.get("user") or "")
    tid = str(req.get("thread_id") or "")
    repos = manager._repos
    for key, expected in (("agent_id", agent_id), ("thread_id", tid), ("user", uid)):
        if key in cfg and str(cfg[key]) != expected:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
    thread = repos.thread_repo.get(tid) if tid else None
    if (
        not uid.isdecimal()
        or req.get("agent_id") != agent_id
        or thread is None
        or thread.user_id != int(uid)
        or thread.agent_id != agent_id
        or thread.contributed
        or thread.channel_type != "dashboard"
        or req.get("source") == "octop_bot_group/octop-bot"
        or not module_allowed(repos.db, int(uid))
    ):
        raise OctopError.localized(ErrorCode.FORBIDDEN)

    owner = int(uid)
    locale = resolve_user_locale(user_repo=repos.user_repo, user_id=owner)
    cfg.setdefault("locale", locale)
    briefing = [cfg.get(CONFIG_KEY) or ""]
    data: dict[str, Any] = {}
    chief = repos.settings_repo.get(chief_key(owner))
    is_chief = chief == agent_id
    if is_chief or (chief and is_expert_chat(repos.db, owner, thread)):
        # Also restrict direct ask_agent resolution in the harness, including
        # calls forced by the model without following the advertised schema.
        if is_chief:
            _scope_private_files(cfg, agent_id, tid)
        cfg["team_peers"] = []
        if req.get("conversation_mode") in ("ask", "plan") or _read_only(cfg):
            cfg["octop_bot_read_only"] = True
            extra = cfg.get(CONFIG_EXTRA_READ_KEY) or []
            cfg[CONFIG_EXTRA_READ_KEY] = list(dict.fromkeys([*extra, *_READ_TOOLS]))
        briefing.append(
            tr("octop_bot.handoff_prompt" if is_chief else "octop_bot.expert_handoff", locale)
        )
        raw = cfg.get("personal_request")
        if req.get("messages") == [] and raw and raw.get("version") != 2:
            # Legacy checkpoints never captured the displayed candidates.
            # Resuming must not silently grant access to today's task or history list.
            cfg.pop("personal_request", None)
            raw = None
        if raw and raw.get("message_id") and raw.get("text"):
            identity = {"owner_id": owner, "chief_id": agent_id, "thread_id": tid}
            if any(raw.get(key, value) != value for key, value in identity.items()):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            turn = {**raw, **identity}
            data = _snapshot(manager, req, turn, locale=locale)
            if data.get("tasks") and data.get("can_dispatch"):
                briefing.append(tr("octop_bot.task_choice_prompt", locale))
                briefing.append(tr("octop_bot.task_refs_prompt", locale))
            cfg["personal_request"] = turn
        else:
            data["can_dispatch"] = False
            if cfg.get("octop_bot_attachment") is True:
                data["dispatch_block_reason"] = "attachment"
    if notes := repos.settings_repo.get(f"octop_bot:memory:{owner}"):
        data["notes"] = notes
    if data:
        briefing.append(tr("octop_bot.private_data", locale))
        briefing.append(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    if any(briefing):
        cfg[CONFIG_KEY] = "\n\n".join(filter(None, briefing))
    return data


class PrivateHandoffGuard(AgentMiddleware[Any, Any]):
    """Keep generic delegation off the private chief turn, even for forced tool calls."""

    def _scope(self, request: ModelRequest[Any]) -> ModelRequest[Any]:
        cfg = get_config().get("configurable") or {}
        if not (cfg.get("octop_bot_browser") is True or cfg.get("octop_bot_text_only")):
            return request
        tools = []
        for tool in request.tools:
            name = (
                (tool.get("function") or tool).get("name") if isinstance(tool, dict) else tool.name
            )
            if not name or private_tool_allowed(cfg, name):
                tools.append(tool)
        return request.override(tools=tools)

    def _denied(self, request: ToolCallRequest) -> ToolMessage | None:
        cfg = get_config().get("configurable") or {}
        name = request.tool_call["name"]
        if not (
            cfg.get("octop_bot_browser") is True or cfg.get("octop_bot_text_only")
        ) or private_tool_allowed(cfg, name):
            return None
        key = (
            "octop_bot.private_tool_read_only"
            if _read_only(cfg)
            else "octop_bot.private_tool_denied"
        )
        return ToolMessage(
            content=tr(key, cfg.get("locale") or "en"),
            name=name,
            tool_call_id=str(request.tool_call.get("id") or ""),
            status="error",
        )

    def wrap_model_call(
        self, request: ModelRequest[Any], handler: Callable[[ModelRequest[Any]], ModelResponse[Any]]
    ) -> ModelResponse[Any]:
        return handler(self._scope(request))

    async def awrap_model_call(
        self,
        request: ModelRequest[Any],
        handler: Callable[[ModelRequest[Any]], Awaitable[ModelResponse[Any]]],
    ) -> ModelResponse[Any]:
        return await handler(self._scope(request))

    def wrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]],
    ) -> ToolMessage | Command[Any]:
        return self._denied(request) or handler(request)

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command[Any]]],
    ) -> ToolMessage | Command[Any]:
        return self._denied(request) or await handler(request)
