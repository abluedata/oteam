"""Owner-authenticated turns in an existing private task conversation."""

from __future__ import annotations

import asyncio
import base64
import secrets
import time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from octop.infra.agents.settings.execution_engine import quick_external_agent_snapshot
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.settings import SettingsRepo
from octop.infra.db.repos.thread_messages import ThreadMessageRepo
from octop.infra.run_control import ControlError

from .goals import Goal
from .message_links import LinkedTaskMessage, MessageLinks
from .personal_actions import check_latest, fingerprint
from .personal_continuation import single_text_task
from .personal_experts import assigned_expert, private_task_thread
from .personal_images import PersonalImage, load_task_images, load_task_text, verified_images
from .personal_routing import MAX_PRIVATE_TEXT, RoundModel, TaskOptions
from .task_choices import choice_action


class PanelImageUpload(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    workspace_path: str = Field(min_length=1, max_length=512)
    media_type: str = Field(min_length=1, max_length=100)
    upload_id: str = Field(min_length=1, max_length=128)


class PanelTarget(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)

    source_id: str = Field(min_length=1, max_length=256)
    task_id: str = Field(min_length=1, max_length=256)
    expert_id: str = Field(min_length=1, max_length=256)

    def upload_key(self, owner: int, image: PanelImageUpload) -> str:
        binding = fingerprint(
            owner, self.source_id, self.task_id, self.expert_id, image.model_dump()
        )
        return "private-upload:" + binding

    def issue(self, db: DatabasePool, owner: int, path: str, media_type: str, digest: str) -> str:
        """Only called with the server-generated path from the authenticated upload."""
        upload_id = secrets.token_urlsafe(24)
        image = PanelImageUpload(workspace_path=path, media_type=media_type, upload_id=upload_id)
        now = int(time.time())
        with db.transaction() as conn:
            conn.execute(
                "DELETE FROM settings WHERE key LIKE ? AND value < ?",
                ("private-upload:%", f"{now + 1:012d}"),
            )
            conn.execute(
                "INSERT INTO settings(key,value) VALUES(?,?)",
                (self.upload_key(owner, image), f"{now + 1800:012d}\n{digest}"),
            )
        return upload_id


class ReceiptQuote(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    link_id: int = Field(ge=1)
    message_id: str = Field(min_length=1, max_length=256)


class ContinuePrivateTask(PanelTarget):
    expected_action: Literal["append", "reply", "reopen"] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    command_id: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=MAX_PRIVATE_TEXT)
    run_id: str = Field(min_length=1, max_length=256)
    generation: int = Field(ge=1)
    requirements_version: int = Field(ge=1)
    question_id: str = Field(default="", max_length=256)

    quote: ReceiptQuote | None = Field(default=None, exclude_if=lambda v: v is None)
    round_model: RoundModel | None = Field(default=None, exclude_if=lambda v: v is None)
    attachments: list[PanelImageUpload] = Field(
        default_factory=list, max_length=4, exclude_if=lambda v: not v
    )

    def check_quote(self, db: DatabasePool, owner: int) -> None:
        if not self.quote:
            return
        key = f"handoff:{self.run_id}:{self.generation}:{self.requirements_version}"
        if self.quote.message_id != key:
            raise ControlError("stale")
        with db.connect() as conn:
            linked = conn.execute(
                """SELECT 1 FROM organization_message_links WHERE id=? AND source_id=?
                   AND group_id=? AND created_by=? AND source_kind='chat_thread'""",
                (self.quote.link_id, self.source_id, self.task_id, owner),
            ).fetchone()
        history = ThreadMessageRepo(db)
        if not linked or history.projection_status(self.source_id) != "ready":
            raise ControlError("stale")
        anchor = history.anchored_message(self.source_id, None, key)
        if not anchor or anchor.role not in {"ai", "assistant"}:
            raise ControlError("stale")

    def images(
        self, db: DatabasePool, owner: int, mid: str, *, claim: bool = False
    ) -> list[PersonalImage]:
        repo = SettingsRepo(db)
        images = []
        for upload in self.attachments:
            key = self.upload_key(owner, upload)
            value = repo.get(key) or ""
            expires, _, data = value.partition("\n")
            digest, _, used = data.partition("\n")
            if not expires.isdigit() or int(expires) <= time.time() or (used and used != mid):
                raise ControlError("image_unavailable")
            if claim and not used and not repo.replace_if_current(key, value, value + "\n" + mid):
                raise ControlError("conflict")
            images.append(
                PersonalImage(
                    message_id=mid,
                    expert_id=self.expert_id,
                    workspace_path=upload.workspace_path,
                    mime_type=upload.media_type,
                    sha256=digest,
                )
            )
        return images

    def message_id(self, owner: int) -> str:
        return "panel-" + fingerprint(owner, self.model_dump())

    def receipt_key(self, owner: int) -> str:
        return "private-panel:" + fingerprint(owner, self.command_id)

    def record(self, db: DatabasePool, result: Goal) -> None:
        """Bind the command and the returned task in the same transaction as acceptance."""
        self.check_quote(db, result.owner_id)
        if [ref.agent_id for ref in result.plan.experts] != [self.expert_id]:
            raise ControlError("forbidden")
        if self.attachments:
            frozen = self.images(db, result.owner_id, self.message_id(result.owner_id), claim=True)
            if not result.plan.execution or result.plan.execution.images != frozen:
                raise ControlError("conflict")
        value = fingerprint(self.model_dump()) + ":" + result.group_id
        if SettingsRepo(db).get_or_insert(self.receipt_key(result.owner_id), value) != value:
            raise ControlError("conflict")


def _linked(links: MessageLinks, owner: int, body: PanelTarget, gid: str) -> LinkedTaskMessage:
    chief = private_task_thread(links.db, owner, body.source_id)
    goal = links.runs.org.goals.read(owner, gid)
    if (
        goal.owner_id != owner
        or not single_text_task(goal)
        or goal.plan.experts[0].agent_id != body.expert_id
        or (gid != body.task_id and goal.plan.parent_task_id != body.task_id)
    ):
        raise ControlError("forbidden")
    item = links.read_link(owner, gid, "chat_thread", body.source_id)
    if item.agent_id != chief.agent_id:
        raise ControlError("forbidden")
    return item


def _image_access(
    links: MessageLinks, owner: int, target: PanelTarget, item: LinkedTaskMessage
) -> None:
    if item.status != "completed":
        raise ControlError("image_not_supported")
    with links.db.connect() as conn:
        source = conn.execute(
            "SELECT created_by FROM organization_message_links WHERE id=?", (item.link_id,)
        ).fetchone()
    if not source or source["created_by"] != owner:
        raise ControlError("forbidden")
    goal = links.runs.org.goals.read(owner, target.task_id)
    assigned_expert(links.db, owner, goal.plan.experts[0])


def authorize_upload(
    links: MessageLinks | None,
    owner: int,
    expert: str,
    source: str | None,
    task: str | None,
    as_user: int | None,
) -> PanelTarget:
    if not links or as_user is not None:
        raise ControlError("forbidden")
    if not source or not task or max(len(source), len(task), len(expert)) > 256:
        raise ControlError("invalid")
    target = PanelTarget(source_id=source, task_id=task, expert_id=expert)
    item = _linked(links, owner, target, task)
    _image_access(links, owner, target, item)
    check_latest(links.db, owner, target.source_id, target.task_id)
    return target


def _check_model(links: MessageLinks, owner: int, target: PanelTarget, choice: RoundModel) -> None:
    goal = links.runs.org.goals.read(owner, target.task_id)
    runner = goal.plan.experts[0].runner
    if runner:
        catalog = quick_external_agent_snapshot(runner, settings_repo=SettingsRepo(links.db))
        models = set(catalog["available_models"]) | {o["id"] for o in catalog["model_options"]}
        efforts = {o["id"] for o in catalog["thought_level_options"]}
        if (
            choice.model and (choice.model not in models or "orchestrator" in choice.model.lower())
        ) or (choice.effort and choice.effort not in efforts):
            raise ControlError("model_unavailable")
    else:
        sessions = links.runs.org.sessions
        if (
            not sessions
            or choice.effort
            or not choice.model
            or not sessions.registry.model_ref_allowed_for_user(owner, choice.model)
            or not sessions.registry.is_auto_route_model_available(choice.model)
        ):
            raise ControlError("model_unavailable")


def _prepare(links: MessageLinks, owner: int, body: ContinuePrivateTask) -> str | LinkedTaskMessage:
    if not body.text.strip() or not body.command_id.strip():
        raise ControlError("invalid")
    item = _linked(links, owner, body, body.task_id)
    if body.quote:
        if item.status != "completed" or body.quote.link_id != item.link_id:
            raise ControlError("stale")
        body.check_quote(links.db, owner)
    receipt = SettingsRepo(links.db).get(body.receipt_key(owner))
    if receipt:
        digest, _, gid = receipt.partition(":")
        if digest != fingerprint(body.model_dump()):
            raise ControlError("conflict")
        return item if gid == body.task_id else _linked(links, owner, body, gid)
    if body.expected_action and (
        choice_action(item) != body.expected_action
        or (body.expected_action == "reply") != bool(body.question_id)
        or private_task_thread(links.db, owner, body.source_id).conversation_mode in ("ask", "plan")
    ):
        raise ControlError("stale")
    if (body.run_id, body.generation, body.requirements_version) != (
        item.run_id,
        item.generation,
        item.requirements_version,
    ):
        raise ControlError("stale")
    if body.round_model:
        if item.status != "completed":
            raise ControlError("stale")
        _check_model(links, owner, body, body.round_model)
    if body.attachments:
        _image_access(links, owner, body, item)
    if body.question_id:
        if item.status != "waiting" or body.question_id != item.question_id:
            raise ControlError("stale")
        return "reply"
    if item.status == "completed":
        return "reopen"
    if item.can_guide:
        return "append"
    raise ControlError("blocked")


async def continue_private_task(
    links: MessageLinks, owner: int, body: ContinuePrivateTask
) -> LinkedTaskMessage:
    action = await asyncio.to_thread(_prepare, links, owner, body)
    if isinstance(action, LinkedTaskMessage):
        return action
    mid = body.message_id(owner)
    inputs = None
    images: list[PersonalImage] = []
    if body.attachments:
        sessions = links.runs.org.sessions
        if not sessions:
            raise ControlError("expert_unavailable")
        images = await asyncio.to_thread(body.images, links.db, owner, mid)
        await verified_images(sessions.registry, body.expert_id, images)
    if images or body.round_model:
        inputs = TaskOptions(
            assistant=body.expert_id,
            collaboration="single",
            images=images,
            round_model=body.round_model,
        )
    return await links.continue_turn(
        owner,
        body.source_id,
        body.text,
        mid,
        inputs=inputs,
        task_id=body.task_id,
        expected=body.model_dump(include={"run_id", "generation", "requirements_version"}),
        action=action,
        question_id=body.question_id,
        on_accept=body.record,
    )


async def preview_material(
    links: MessageLinks, owner: int, source_id: str, task_id: str, index: int
) -> tuple[bytes, str]:
    """Serve a frozen input by ordinal only, never a caller-provided workspace path."""

    def check() -> Goal:
        chief = private_task_thread(links.db, owner, source_id)
        item = links.read_link(owner, task_id, "chat_thread", source_id, include_archived=True)
        goal = links.runs.org.goals.read(owner, task_id, include_archived=True)
        if (
            item.agent_id != chief.agent_id
            or goal.revoked
            or goal.owner_id != owner
            or not goal.plan.personal_chat
            or not goal.plan.execution
        ):
            raise ControlError("forbidden")
        return goal

    goal = await asyncio.to_thread(check)
    sessions = links.runs.org.sessions
    inputs = goal.plan.execution
    if not sessions or not inputs or index < 0:
        raise ControlError("forbidden")
    if inputs.text_file and index == 0:
        body = await load_task_text(links.db, sessions.registry, goal, preview=True)
        return body.encode(), "text/plain"
    if index >= len(inputs.images):
        raise ControlError("forbidden")
    images = await load_task_images(links.db, sessions.registry, goal, preview=True)
    image = images[index]
    if not image.data or image.mime_type not in ("image/jpeg", "image/png", "image/webp"):
        raise ControlError("image_unavailable")
    return base64.b64decode(image.data, validate=True), image.mime_type
