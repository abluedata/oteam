"""Chief's account-scoped team management tools."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import TYPE_CHECKING, Any, Literal

from langchain_core.tools import StructuredTool
from langgraph.config import get_config
from pydantic import BaseModel, ConfigDict, Field

from octop.infra.agents.bot_appearance import Character, bot_appearance, set_character
from octop.infra.agents.bot_dispatch import (
    ProposedQuestion,
    ProposedWorkspace,
    build_dispatch_proposal,
    owned_workspace_candidates,
)
from octop.infra.agents.bot_sections import SectionAction, SectionName, read_layout, section_action
from octop.infra.agents.bot_workspace import chief_key, is_private_bot, list_bot_cards
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.organization.personal_experts import personal_experts, requested_experts
from octop.infra.organization.personal_intent import READ_ONLY, decide, dispatch_block, intact_split
from octop.infra.organization.personal_routing import TaskOptions
from octop.infra.run_control import ControlError
from octop.infra.workspaces.delegation import (
    WorkspaceBinding,
    WorkspaceMode,
    authorized_workspaces,
)

if TYPE_CHECKING:
    from octop.infra.agents.manager import AgentManager
    from octop.infra.db.services import SharedServices


class DelegateWorkspace(BaseModel):
    model_config = ConfigDict(extra="forbid")
    workspace: str = Field(min_length=1, max_length=128)
    alias: str = Field(default="", max_length=64)
    mode: WorkspaceMode = "write"


def chief_tools(
    registry: AgentManager, services: SharedServices, chief_id: str, owner: int
) -> list[StructuredTool]:
    def require_owner() -> None:
        ctx = get_config().get("configurable") or {}
        if (
            ctx.get("octop_bot_browser") is not True
            or str(ctx.get("user")) != str(owner)
            or ctx.get("agent_id") != chief_id
            or services.settings_repo.get(chief_key(owner)) != chief_id
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "chief tools require the owner")

    async def octop_bot_delegate(
        assignments: list[str] | None = None,
        workspace: str = "",
        workspaces: list[DelegateWorkspace] | None = None,
    ) -> dict[str, Any]:
        """Delegate the current concrete request to the owner's private experts, once.

        用户让你派活、找几位专家一起把关、分头处理后汇总时直接调用本工具，无需口令。
        Never split or attach a workspace to a read-only text request. To append constraints
        use this tool without arguments only for an explicit "继续任务 ID" in the original turn.
        For clarification_required ask which task ID, never start another job.
        Normally omit assignments, even for multiple experts. Only if the user wants several
        separate jobs with separate reports, copy each job verbatim in order into assignments.
        For single-repo work on local files, set workspace to an authorized name or ID from
        octop_bot_roster. For multi-repo linked work where all workspaces are already authorized,
        pass workspaces=[{"workspace": "<name|id>", "alias": "<short>", "mode": "read"|"write"}].
        Never pass both workspace and workspaces. Never propose authorizing a common parent folder.
        If any workspace is missing/unauthorized, or multiple turns/images need summarizing, or
        requirements need user choice, call octop_bot_propose_dispatch instead and stop.
        Use this instead of task/call_agent for personal handoffs. The service chooses experts,
        tracks their independent chats and returns the merged answer here automatically.
        Workspace jobs use the global engine and check the model before acceptance. When rejected,
        report the reason (model availability, login, quota or policy) and stop. Never retry using
        another engine or without the requested workspace. A running status includes preparation.
        Acknowledge acceptance briefly. Do not invent assignments, receipts or a final answer.
        Keep a named expert's entire request together, including development and testing.
        For expert_unavailable ask the user to check the requested private experts. Never create them
        without permission. Only the current text is sent, so ask for missing material first.
        Never use for questions about capabilities, quotes, negations, progress or team publishing.
        To publish a team task, direct the user to the 发布任务 button.
        """
        await asyncio.to_thread(require_owner)
        ctx = get_config().get("configurable") or {}
        tasks, tid = registry.personal_tasks, ctx.get("thread_id")
        turn = ctx.get("personal_request") or {}
        text = (turn.get("text") or "").strip()
        if not tasks or not tid or not turn.get("message_id") or not 0 < len(text) <= 4000:
            return {"accepted": False, "reason": "requires_private_text_turn"}
        intent = decide(text)
        log = logging.getLogger(__name__)
        mid = str(turn["message_id"])
        log.info("chief request=%s intent=%s", mid, intent)
        if intent in {"restricted", "question"}:
            return {"accepted": False, "reason": "not_a_personal_request"}
        if intent == "follow_up":
            if workspace or workspaces or assignments:
                return {"accepted": False, "reason": "clarification_required"}
            try:
                linked = await tasks.guide_turn(owner, tid, text, mid)
            except ControlError as exc:
                return {"accepted": False, "reason": exc.code}
            log.info("chief request=%s append=%s status=%s", mid, linked.group_id, linked.status)
            return {
                "accepted": True,
                "task_id": linked.group_id,
                "status": linked.status,
                "route": "append",
            }
        blocked = dispatch_block(
            text, workspace=bool(workspace or workspaces), split=assignments is not None
        )
        if blocked:
            if blocked == "clarify_missing_material":
                roster = await asyncio.to_thread(personal_experts, tasks.db, owner, bound=True)
                try:
                    requested_experts(text, roster)
                except ControlError as exc:
                    blocked = exc.code
            return {"accepted": False, "reason": blocked}
        if workspace and workspaces:
            return {"accepted": False, "reason": "conflicting_workspace_options"}
        parts = [s.strip() for s in assignments] if assignments is not None else [text]
        omitted = []
        cursor = 0
        if assignments is not None and len(parts) < 2:
            return {"accepted": False, "reason": "requires_distinct_requests"}
        for part in parts:
            start = text.find(part, cursor)
            if not part or start < 0:
                return {"accepted": False, "reason": "requires_verbatim_requests"}
            omitted.append(text[cursor:start])
            cursor = start + len(part)
        omitted.append(text[cursor:])
        if any(
            re.match(
                r"^(?:小\s*o[，,：:\s]*)?(?:请|帮我|请帮我)?(?:发布(?:团队)?任务|交给团队|"
                r"不要派活|别派活|(?:please )?publish (?:a |the )?(?:team )?task\b)",
                request,
                re.I,
            )
            for request in [text, *parts]
        ):
            return {"accepted": False, "reason": "not_a_personal_request"}
        workspace_id = ""
        bindings: list[WorkspaceBinding] = []
        if workspaces:
            grants = await asyncio.to_thread(authorized_workspaces, tasks.db, owner)
            seen_ids: set[str] = set()
            for entry in workspaces:
                matches = [g for g in grants if entry.workspace in (g.workspace_id, g.name)]
                if len(matches) != 1 or matches[0].workspace_id in seen_ids:
                    return {"accepted": False, "reason": "workspace_not_authorized"}
                seen_ids.add(matches[0].workspace_id)
                try:
                    bindings.append(
                        WorkspaceBinding(
                            workspace_id=matches[0].workspace_id,
                            alias=entry.alias,
                            mode=entry.mode,
                        )
                    )
                except ValueError:
                    return {"accepted": False, "reason": "invalid_workspace_alias"}
            options = TaskOptions(workspace_bindings=bindings)
        elif workspace:
            grants = await asyncio.to_thread(authorized_workspaces, tasks.db, owner)
            matches = [g for g in grants if workspace in (g.workspace_id, g.name)]
            if len(matches) != 1:
                return {"accepted": False, "reason": "workspace_not_authorized"}
            workspace_id = matches[0].workspace_id
            options = TaskOptions(workspace_id=workspace_id)
        else:
            options = TaskOptions()
        accepted = []
        task_ids = []
        selections = []
        try:
            if assignments is not None:
                # A model-generated list of fragments must not drop the user's addressee.
                roster = await asyncio.to_thread(
                    personal_experts, tasks.db, owner, bound=not options.has_workspace
                )
                if len(requested_experts(text, roster)) == 1:
                    parts = [text]
                elif not intact_split(omitted, workspace):
                    return {"accepted": False, "reason": "requires_intact_text"}
                else:
                    for fragment in parts:
                        requested_experts(fragment, roster)
            for i, part in enumerate(parts):
                item = await tasks.coordinate(
                    owner,
                    tid,
                    part,
                    f"turn-{turn['message_id']}:{i}",
                    options,
                    require_experts=True,
                    source_message_id=str(turn["message_id"]),
                )
                log.info(
                    "chief request=%s task=%s route=%s status=%s",
                    mid,
                    item.group_id,
                    item.strategy,
                    item.status,
                )
                selections.append(
                    {
                        "task_id": item.group_id,
                        "selected": item.selected_experts,
                        "reason": item.selection_reason,
                    }
                )
                task_ids.append(item.group_id)
                accepted.append(item.status)
        except ControlError as exc:
            log.info("chief request=%s rejected=%s", mid, exc.code)
            return {
                "accepted": False,
                "reason": exc.code,
                **(
                    {"started": len(accepted), "task_ids": task_ids, "statuses": accepted}
                    if accepted
                    else {}
                ),
            }
        return {
            "accepted": True,
            "count": len(accepted),
            "selections": selections,
            "statuses": accepted,
            "task_ids": task_ids,
        }

    async def octop_bot_progress() -> dict[str, Any]:
        """查本私聊各项派活的进度和回执。Use for follow-ups. Report actual executors and selection_reason. Never claim delivery if delivery_error or unconfirmed. Never re-dispatch."""
        await asyncio.to_thread(require_owner)
        ctx = get_config().get("configurable") or {}
        tasks, tid = registry.personal_tasks, ctx.get("thread_id")
        if not tasks or not tid or not ctx.get("personal_request"):
            return {"status": "requires_private_chat"}
        items = await asyncio.to_thread(tasks.personal_progress, owner, tid)
        if not items:
            return {"status": "no_personal_task"}
        return {
            "assignments": [
                {
                    "task_id": item.group_id,
                    "title": item.title,
                    "workspace": item.workspace_name,
                    "conflicts": item.workspace_conflicts,
                    "status": item.status,
                    "delivery_status": item.delivery_status,
                    "delivery_error": item.delivery_error,
                    "selection_reason": item.selection_reason,
                    "selected": item.selected_experts,
                    "executors": list(
                        dict.fromkeys(s.expert_name for s in item.execution_steps if s.expert_name)
                    ),
                    "steps": [
                        {
                            "name": s.expert_name,
                            "runner": s.runner,
                            "step": s.node,
                            "task": s.assignment,
                            "status": s.status,
                        }
                        for s in item.execution_steps
                    ],
                    "result": item.result_excerpt,
                }
                for item in items
            ]
        }

    def octop_bot_propose_dispatch(
        title: str,
        summary: str,
        workspaces: list[ProposedWorkspace] | None = None,
        questions: list[ProposedQuestion] | None = None,
        collaboration: Literal["auto", "single", "team"] = "auto",
    ) -> dict[str, Any]:
        """Build a read-only dispatch confirmation card for the user to review and confirm once.

        当派活需要用户授权或登记工作区、绑定多个仓库（read/write）、汇总多轮对话或截图要点、
        或拍板少量关键需求选项时调用本工具。本工具只读、不会自动授权或派活。
        把多轮上下文整理进 summary，把每个仓库作为独立条目放进 workspaces（绝不要合并成共同父目录）。
        调用后简短提示用户在卡片上确认，立即停止，不要继续深挖代码。
        """
        require_owner()
        turn = (get_config().get("configurable") or {}).get("personal_request") or {}
        if decide(turn.get("text") or "") in {"restricted", "question", "follow_up"}:
            return {"accepted": False, "reason": "not_a_personal_request"}
        original_text = (turn.get("text") or "").strip()
        for original in (original_text, summary):
            blocked = dispatch_block(original, workspace=bool(workspaces))
            if blocked:
                return {"accepted": False, "reason": blocked}
        if original_text:
            roster = personal_experts(services.db, owner, bound=not workspaces)
            try:
                named = requested_experts(original_text, roster)
                if named and named != requested_experts(summary[:4000], roster):
                    return {"accepted": False, "reason": "requires_intact_text"}
            except ControlError as exc:
                return {"accepted": False, "reason": exc.code}
            if READ_ONLY.search(original_text) and original_text not in summary.strip()[:4000]:
                return {"accepted": False, "reason": "readonly_requires_intact_text"}
        return build_dispatch_proposal(
            services, owner, title, summary, workspaces, questions, collaboration
        )

    def octop_bot_roster() -> dict[str, Any]:
        """List the owner's bots, group chats, authorized workspaces and owned candidates."""
        from octop.infra.bot_groups.service import list_groups

        require_owner()
        sections = read_layout(services, owner).sections
        memberships = {
            item: s.name for s in sections for item in s.items if item != f"bot:{chief_id}"
        }
        bots = list_bot_cards(services, owner, chief_id, include_private=False)
        groups = list_groups(services, owner)
        cfg = get_config().get("configurable") or {}
        return {
            "workspaces": [
                {"name": g.name, "id": g.workspace_id}
                for g in authorized_workspaces(services.db, owner)
            ]
            if cfg.get("personal_request")
            else [],
            "workspace_candidates": owned_workspace_candidates(services, owner)
            if cfg.get("octop_bot_browser") is True
            else [],
            "bots": [{**b, "section": memberships.get(f"bot:{b['agent_id']}")} for b in bots],
            "groups": [
                {**g.model_dump(), "section": memberships.get(f"group:{g.group_id}")}
                for g in groups
            ],
        }

    def octop_bot_sections(
        action: SectionAction,
        section: SectionName = "",
        bot_ids: list[str] | None = None,
        group_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        """Organize this owner's sidebar by project or role. These sections are folders for existing chats.

        list shows sections and their ordered bot:<id> / group:<id> entries. Use octop_bot_roster
        to resolve names. create finds or creates the named section and can file entries in one step.
        move files the supplied IDs into an existing section; an empty section moves them to Ungrouped.
        dissolve removes the named section and returns its entries to Ungrouped, preserving all chats.
        The Chief always stays at the top. Section names are matched exactly after trimming spaces.
        """
        require_owner()
        layout, changed = section_action(
            services, owner, action, section, bot_ids or [], group_ids or []
        )
        return {
            "action": action,
            "changed": changed,
            "revision": layout.revision,
            "sections": [s.model_dump() for s in layout.sections],
        }

    def file_entry(section: str, *, bot: str | None = None, group: str | None = None) -> None:
        section_action(
            services,
            owner,
            "create" if section.strip() else "move",
            section,
            [bot] if bot else [],
            [group] if group else [],
        )

    def file_new_entry(
        section: str, *, bot: str | None = None, group: str | None = None
    ) -> dict[str, str]:
        # Creation already committed. Return its identity even when filing hits a layout limit.
        try:
            file_entry(section, bot=bot, group=group)
        except OctopError as exc:
            return {"requested_section": section, "section_error": exc.code.value}
        return {}

    async def octop_bot_create(
        name: str,
        instructions: str,
        description: str = "",
        avatar: Character | None = None,
        section: SectionName | None = None,
    ) -> str | dict[str, str]:
        """Create an expert with role instructions and an optional mascot shape and color.

        An omitted avatar gets a stable, role-appropriate character. An optional sidebar section
        is found or created by name. Returns the agent ID. If filing failed, the result includes
        agent_id and section_error; use the existing ID when retrying the section change.
        """
        from octop.infra.agents.manager import AgentCreateSpec

        require_owner()
        if not name.strip() or not instructions.strip():
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "name and instructions are required")
        # A successful tool result makes the new expert immediately selectable in chat.
        row = await registry.create(
            AgentCreateSpec(
                name=name.strip(),
                description=description,
                user_id=owner,
                system_prompt=instructions,
            )
        )
        if avatar is not None:
            await asyncio.to_thread(set_character, services.settings_repo, row, chief_id, avatar)
        else:
            await asyncio.to_thread(bot_appearance, services.settings_repo, row, chief_id)
        if section:
            failure = await asyncio.to_thread(file_new_entry, section, bot=row.agent_id)
            if failure:
                return {"agent_id": row.agent_id, **failure}
        return row.agent_id

    async def octop_bot_update(
        agent_id: str,
        name: str | None = None,
        description: str | None = None,
        avatar: Character | None = None,
        section: SectionName | None = None,
    ) -> str:
        """Update an owned bot. A sidebar section name finds or creates it; an empty string unfiles the bot."""
        require_owner()
        row = registry.get_row(agent_id)
        if row is None or row.user_id != owner or row.kind == "team" or is_private_bot(row):
            raise OctopError(ErrorCode.AGENT_NOT_FOUND, "unknown bot")
        if agent_id == chief_id and section is not None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if name is not None and not name.strip():
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "name is required")
        changes = {}
        if name is not None:
            changes["name"] = name.strip()
        if description is not None:
            changes["description"] = description
        if changes:
            await registry.update(agent_id, **changes)
        if avatar is not None:
            await asyncio.to_thread(set_character, services.settings_repo, row, chief_id, avatar)
        if section is not None:
            await asyncio.to_thread(file_entry, section, bot=agent_id)
        return agent_id

    def octop_bot_list_avatar_photos(offset: int = 0) -> dict[str, Any]:
        """List reusable photos from the owner's avatar library. Pass next as offset for another page."""
        from octop.infra.agents.bot_avatar_library import list_photo_refs

        require_owner()
        return list_photo_refs(services, owner, offset=offset).model_dump()

    async def octop_bot_set_photo(agent_id: str, photo_id: str) -> str:
        """Use an imported avatar photo on an owned bot. Select photo_id from octop_bot_list_avatar_photos."""
        from octop.infra.agents.bot_avatar_library import apply_library_photo

        require_owner()
        row = registry.get_row(agent_id)
        if row is None or row.user_id != owner or row.kind == "team" or is_private_bot(row):
            raise OctopError.localized(ErrorCode.AGENT_NOT_FOUND)
        return await apply_library_photo(services, registry, agent_id, owner, photo_id)

    async def octop_bot_create_group(
        name: str,
        admin_id: str,
        member_ids: list[str],
        reply_mode: Literal["admin_first", "all_members"] = "admin_first",
        section: SectionName | None = None,
    ) -> Any:
        """Create a group chat with a bot administrator and roster; optionally file it in a named sidebar section."""
        from octop.infra.bot_groups.service import create_group

        require_owner()
        group = await asyncio.to_thread(
            create_group,
            services,
            owner,
            name=name,
            admin_id=admin_id,
            member_ids=member_ids,
            reply_mode=reply_mode,
        )
        result = group.model_dump()
        if section:
            result.update(await asyncio.to_thread(file_new_entry, section, group=group.group_id))
        return result

    def octop_bot_update_group(
        group_id: str,
        name: str | None = None,
        admin_id: str | None = None,
        member_ids: list[str] | None = None,
        reply_mode: Literal["admin_first", "all_members"] | None = None,
        section: SectionName | None = None,
    ) -> dict[str, Any]:
        """Update specified group chat fields. A section name finds or creates it; an empty string unfiles the chat."""
        from octop.infra.bot_groups.service import Group, group_row, update_group

        require_owner()
        changes = {
            "name": name,
            "admin_id": admin_id,
            "member_ids": member_ids,
            "reply_mode": reply_mode,
        }
        changes = {key: value for key, value in changes.items() if value is not None}
        group = (
            update_group(services, owner, group_id, changes)
            if changes
            else Group.from_record(group_row(services, owner, group_id))
        )
        if section is not None:
            file_entry(section, group=group_id)
        return group.model_dump()

    def octop_bot_team_memory(text: str) -> str:
        """Replace the owner's shared team notes when explicitly requested. Preserve unrelated notes."""
        require_owner()
        if len(text) > 12000:
            raise OctopError(ErrorCode.SLASH_BAD_ARGS, "team notes too long")
        services.settings_repo.set(f"octop_bot:memory:{owner}", text)
        return text

    async def octop_bot_delete(kind: Literal["bot", "group"], resource_id: str) -> str:
        """Delete a named bot or group after owner approval. Only use for an explicit deletion request."""
        from octop.infra.bot_groups.service import group_row

        require_owner()
        if kind == "group":
            group_row(services, owner, resource_id)
            services.repos.bot_group_repo.delete(resource_id, owner)
        else:
            row = registry.get_row(resource_id)
            if row is None or row.user_id != owner or row.kind == "team" or is_private_bot(row):
                raise OctopError(ErrorCode.FORBIDDEN, "bot cannot be removed")
            await registry.delete(resource_id)
        return resource_id

    return [
        StructuredTool.from_function(coroutine=octop_bot_delegate),
        StructuredTool.from_function(func=octop_bot_propose_dispatch),
        StructuredTool.from_function(coroutine=octop_bot_progress),
        StructuredTool.from_function(func=octop_bot_roster),
        StructuredTool.from_function(func=octop_bot_sections),
        StructuredTool.from_function(coroutine=octop_bot_create),
        StructuredTool.from_function(coroutine=octop_bot_update),
        StructuredTool.from_function(func=octop_bot_list_avatar_photos),
        StructuredTool.from_function(coroutine=octop_bot_set_photo),
        StructuredTool.from_function(coroutine=octop_bot_create_group),
        StructuredTool.from_function(func=octop_bot_update_group),
        StructuredTool.from_function(func=octop_bot_team_memory),
        StructuredTool.from_function(coroutine=octop_bot_delete),
    ]
