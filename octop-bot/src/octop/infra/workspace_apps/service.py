"""Access rules and lifecycle of workspace apps."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import cast

from octop.infra.db.repos.workspace_apps import WorkspaceAppRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspace_apps.models import (
    AppReviewAction,
    CreateWorkspaceApp,
    SaveAppDocument,
    SaveAppDraft,
    Template,
    WorkspaceAppCatalog,
    WorkspaceAppDocument,
    WorkspaceAppEvent,
    WorkspaceAppEventInput,
    WorkspaceAppPage,
    WorkspaceAppPins,
    WorkspaceAppSettings,
    WorkspaceAppSummary,
    WorkspaceAppVersion,
)
from octop.infra.workspace_apps.runtime_models import AppPolicy, BoardDefinition
from octop.infra.workspaces.app_directory import (
    app_entry,
    app_workspace_id,
    app_workspace_root,
    create_app_draft,
    read_app_draft,
    validate_app_html,
)
from octop.infra.workspaces.local_sessions_init import show_workspace
from octop.infra.workspaces.text_edit import save_workspace_text

_SETTINGS = "workspace_apps:settings"


def _summary(row: WorkspaceAppRow, user: User) -> WorkspaceAppSummary:
    mine = row.owner_id == user.id
    private = user.is_admin or mine
    return WorkspaceAppSummary(
        id=row.id,
        title=row.title,
        brief=row.brief if private else None,
        author=row.author,
        audience=row.audience,
        template=cast(Template, row.template),
        mine=mine,
        workspace_id=app_workspace_id(user.id) if mine else None,
        file=app_entry(row.id) if private else None,
        version=row.version,
        pending_version=row.pending_version if private else 0,
        paused=row.paused,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _page(row: WorkspaceAppRow, html: str, version: int) -> WorkspaceAppPage:
    return WorkspaceAppPage(
        title=row.title, html=html, version=version, template=cast(Template, row.template)
    )


def _live(row: WorkspaceAppRow) -> bool:
    return row.version > 0 and not row.paused


def _visible(row: WorkspaceAppRow, user: User) -> bool:
    return (
        user.is_admin
        or row.owner_id == user.id
        or (
            _live(row)
            and (
                row.audience == "external"
                or AppPolicy.model_validate_json(row.policy).role(user.id) != "none"
            )
        )
    )


class WorkspaceApps:
    def __init__(self, services: SharedServices) -> None:
        self.services = services
        self.repo = services.workspace_app_repo
        self.settings = services.settings_repo

    def _get(self, app_id: str, user: User | None = None) -> WorkspaceAppRow:
        row = self.repo.get(app_id)
        if row is not None:
            if user is not None and _visible(row, user):
                return row
            if user is None and _live(row) and row.audience == "external":
                return row
        raise OctopError.localized(ErrorCode.NOT_FOUND)

    def internal_app(self, app_id: str, user: User) -> WorkspaceAppRow:
        row = self._get(app_id, user)
        if row.audience != "internal":
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return row

    def _managed(self, app_id: str, user: User, *, author_only: bool = False) -> WorkspaceAppRow:
        row = self._get(app_id, user)
        if row.owner_id != user.id and (author_only or not user.is_admin):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return row

    def _root(self, owner_id: int, *, create: bool = False) -> Path:
        policy = self.services.user_policy_repo.get(owner_id, POLICY_WORKSPACE_ROOT_DIR)
        return app_workspace_root(
            owner_id, self.services.paths.root, effective_workspace_root_dir(policy), create=create
        )

    def _draft(self, row: WorkspaceAppRow) -> str:
        try:
            return read_app_draft(self._root(row.owner_id) / app_entry(row.id))
        except OctopError as exc:
            if exc.code != ErrorCode.NOT_FOUND:
                raise
            raise OctopError.localized(
                ErrorCode.NOT_FOUND,
                details={"draft_missing": True, "last_version": row.last_version},
            ) from exc

    def _settings(self) -> WorkspaceAppSettings:
        return WorkspaceAppSettings.model_validate_json(self.settings.get(_SETTINGS) or "{}")

    def catalog(self, user: User) -> WorkspaceAppCatalog:
        settings = self._settings()
        rows = [
            row
            for row in self.repo.list_visible(user.id, admin=user.is_admin)
            if _visible(row, user)
        ]
        visible = {row.id for row in rows}
        available = {row.id for row in rows if _live(row) and row.audience == "internal"}
        settings.defaults = [key for key in settings.defaults if key in available]
        raw = self.settings.get(f"workspace_apps:pins:{user.id}")
        pins = json.loads(raw) if raw else settings.defaults
        return WorkspaceAppCatalog(
            timezone=self.services.config.default_timezone,
            apps=[_summary(row, user) for row in rows],
            admin=user.is_admin,
            can_create=user.is_admin or settings.who_creates == "members",
            pins=[key for key in pins if key in visible],
            customized=raw is not None,
            settings=settings,
        )

    def configure(self, user: User, settings: WorkspaceAppSettings) -> WorkspaceAppCatalog:
        if not user.is_admin:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        settings.defaults = list(dict.fromkeys(settings.defaults))
        for key in settings.defaults:
            row = self._get(key, user)
            if row.audience != "internal" or not _live(row):
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        self.settings.set(_SETTINGS, settings.model_dump_json())
        return self.catalog(user)

    def pin(self, user: User, body: WorkspaceAppPins) -> WorkspaceAppCatalog:
        key = f"workspace_apps:pins:{user.id}"
        if body.pins is None:
            self.settings.delete(key)
        else:
            pins = list(dict.fromkeys(body.pins))
            for app_id in pins:
                self._get(app_id, user)
            self.settings.set(key, json.dumps(pins))
        return self.catalog(user)

    def create(self, user: User, body: CreateWorkspaceApp) -> WorkspaceAppSummary:
        if not user.is_admin and self._settings().who_creates != "members":
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        app_id = f"app_{new_ulid().lower()}"
        create_app_draft(self._root(user.id, create=True), app_id, body.html)
        self.repo.create(
            app_id=app_id,
            owner_id=user.id,
            title=body.title,
            brief=body.brief,
            audience=body.audience,
            template=body.template,
        )
        show_workspace(self.services, user, app_workspace_id(user.id))
        return _summary(self._get(app_id, user), user)

    def prepare_session(self, user: User, app_id: str) -> WorkspaceAppSummary:
        row = self._managed(app_id, user, author_only=True)
        self._root(user.id)
        show_workspace(self.services, user, app_workspace_id(user.id))
        return _summary(row, user)

    def open_page(
        self, app_id: str, user: User | None = None, version: int | None = None
    ) -> WorkspaceAppPage:
        row = self._get(app_id, user)
        if version is not None:
            if not user or not (row.owner_id == user.id or user.is_admin):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            if version == 0:
                return _page(row, self._draft(row), 0)
        else:
            if not _live(row):
                raise OctopError.localized(ErrorCode.NOT_FOUND)
            version = row.version
        html = self.repo.snapshot(row.id, version)
        if html is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return _page(row, html, version)

    def save(self, user: User, app_id: str, body: SaveAppDraft) -> WorkspaceAppPage:
        row = self._managed(app_id, user, author_only=True)
        if body.expected is None:
            create_app_draft(self._root(user.id, create=True), row.id, body.html)
        else:
            validate_app_html(body.html)
            if not save_workspace_text(
                self._root(user.id),
                path=app_entry(row.id),
                content=body.html,
                expected_content=body.expected,
            ):
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        self.repo.touch(app_id)
        return _page(row, body.html, 0)

    def history(self, user: User, app_id: str) -> list[WorkspaceAppVersion]:
        self._managed(app_id, user)
        return [WorkspaceAppVersion.model_validate(item) for item in self.repo.history(app_id)]

    def change(self, user: User, app_id: str, body: AppReviewAction) -> WorkspaceAppSummary:
        row = self._managed(app_id, user)
        action = body.action
        if action in ("approve", "return", "resume") and not user.is_admin:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if action in ("submit", "withdraw") and row.owner_id != user.id:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if action == "submit":
            html = self._draft(row)
            if row.template == "tracker":
                # Authors can fix malformed files in the draft editor. Only
                # a board the dashboard can actually render may enter review.
                _, _, tail = html.partition('<script type="application/json" id="oteam-board">')
                raw, end, _ = tail.partition("</script>")
                try:
                    BoardDefinition.model_validate_json(raw if end else "")
                except ValueError as exc:
                    raise OctopError.localized(ErrorCode.WORKSPACE_APP_BOARD) from exc
            changed = (
                body.expected == html
                and body.version == row.version
                and self.repo.submit(row.id, row.last_version, html)
            )
        elif action in ("pause", "resume"):
            changed = self.repo.set_paused(
                row.id,
                body.version,
                action == "pause",
                policy_revision=body.policy_revision if action == "resume" else None,
            )
        else:
            decision = {"approve": "approved", "return": "returned", "withdraw": "withdrawn"}[
                action
            ]
            changed = self.repo.decide(
                row.id,
                body.version,
                decision,
                body.note.strip(),
                policy_revision=body.policy_revision if action == "approve" else None,
            )
        if not changed:
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        return _summary(self._get(row.id, user), user)

    def remove(self, user: User, app_id: str) -> None:
        self._managed(app_id, user)
        self.repo.delete(app_id)

    def document(
        self,
        user: User,
        app_id: str,
        body: SaveAppDocument | None = None,
        *,
        version: int | None = None,
    ) -> WorkspaceAppDocument:
        row = self._get(app_id, user)
        if row.audience != "internal" or (not _live(row) and row.owner_id != user.id):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        release = body.version if body is not None else version
        if release is not None and (row.version != release or not _live(row)):
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        if body is None:
            content = self.repo.read_document(row, user.id)
            if content is None:
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
            return WorkspaceAppDocument(content=content)
        if not self.repo.write_document(row, user.id, body.content, expected=body.expected):
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        return WorkspaceAppDocument(content=body.content)

    def receive(self, app_id: str, body: WorkspaceAppEventInput, user: User | None = None) -> None:
        row = self._get(app_id, user)
        if (
            row.audience != "external"
            or not _live(row)
            or row.template != ("feedback" if user is None else "events")
        ):
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        if body.request_id:
            seed = json.dumps((app_id, user.id if user else None, body.request_id))
            event_id = hashlib.sha256(seed.encode()).hexdigest()[:26]
        else:
            event_id = new_ulid()
        result = self.repo.receive(row.id, event_id, body.message, body.version or row.version)
        if result == "missing":
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        if result == "changed":
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        if result == "full":
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_INBOX_FULL)

    def events(self, user: User, app_id: str, resolved: bool) -> list[WorkspaceAppEvent]:
        self._managed(app_id, user)
        return [
            WorkspaceAppEvent.model_validate(event, from_attributes=True)
            for event in self.repo.events(app_id, resolved=resolved)
        ]

    def resolve(self, user: User, app_id: str, event_id: str, resolved: bool) -> None:
        self._managed(app_id, user)
        result = self.repo.resolve(app_id, event_id, resolved)
        if result == "full":
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_INBOX_FULL)
        if result == "missing":
            raise OctopError.localized(ErrorCode.NOT_FOUND)
