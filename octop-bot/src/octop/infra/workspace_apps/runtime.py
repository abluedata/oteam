"""Internal app capability checks shared by the HTTP API and tool bridge."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass

from octop.infra.crypto.fernet import seal_text
from octop.infra.db.repos.app_runtime import AppRecord, RuntimeScope
from octop.infra.db.repos.workspace_apps import WorkspaceAppRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_ulid
from octop.infra.workspace_apps.runtime_models import (
    MAX_ROWS,
    MAX_TOTAL,
    AppAccessInfo,
    AppIngest,
    AppPolicy,
    AppRecordView,
    AppRuntimeRequest,
    AppRuntimeResult,
    ConfigureAppAccess,
    DeleteRecord,
    InsertRecord,
    ListRecords,
    SummarizeRecords,
    UpdateRecord,
    record_json,
)
from octop.infra.workspace_apps.service import WorkspaceApps

APP_SECRET_PURPOSE = "workspace_app_fernet"


@dataclass(frozen=True)
class Grant:
    scope: RuntimeScope
    writable: bool
    agent: bool
    ingest: bool
    source: bool
    managed: bool
    tracker: bool


def _view(row: AppRecord) -> AppRecordView:
    return AppRecordView(
        id=row.id, revision=row.revision, data=json.loads(row.content), updated_at=row.updated_at
    )


class AppCapabilities:
    def __init__(self, apps: WorkspaceApps):
        self.apps = apps
        self.services = apps.services
        self.repo = apps.services.app_runtime_repo

    def _admin(self, user: User, app_id: str) -> WorkspaceAppRow:
        if not user.is_admin:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return self.apps.internal_app(app_id, user)

    def access(self, user: User, app_id: str) -> AppAccessInfo:
        self._admin(user, app_id)
        row = self.repo.access(app_id)
        if not row:
            return AppAccessInfo(revision=0)
        policy = AppPolicy.model_validate_json(row["policy"])

        def names(ids: list[int]) -> list[str]:
            return [item.username for uid in ids if (item := self.services.user_repo.get(uid))]

        return AppAccessInfo(
            revision=row["revision"],
            members=policy.members,
            agent=policy.agent,
            ingest=policy.ingest,
            readers=names(policy.readers),
            writers=names(policy.writers),
            url=row["endpoint"],
            interval_minutes=row["interval_minutes"],
            has_token=bool(row["credential"]),
            last_run=row["last_run"],
            last_status=row["last_status"],
        )

    def configure(self, user: User, app_id: str, body: ConfigureAppAccess) -> AppAccessInfo:
        self._admin(user, app_id)
        # Model-wide validation errors can include the entire original input
        # in a FastAPI 422 response, including an otherwise masked SecretStr.
        value = body.token.get_secret_value() if body.token else ""
        if (
            len(value) > 4096
            or any(not 33 <= ord(c) <= 126 for c in value)
            or (not body.url and (value or body.interval_minutes))
        ):
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_ACCESS)
        old = self.repo.access(app_id)
        credential = old["credential"] if old else None
        if body.token is not None or not body.url:
            credential = seal_text(self.services.secret_repo, APP_SECRET_PURPOSE, value or None)
        elif credential and old and old["endpoint"] != body.url:
            # Never send a saved secret to a different destination.
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_ACCESS)

        def members(names: list[str]) -> list[int]:
            ids = []
            for name in names:
                account = self.services.user_repo.get_by_username(name)
                if not account or account.disabled:
                    raise OctopError.localized(ErrorCode.WORKSPACE_APP_ACCESS)
                ids.append(account.id)
            return list(dict.fromkeys(ids))

        policy = AppPolicy(
            members=body.members,
            agent=body.agent,
            ingest=body.ingest,
            source=bool(body.url),
            readers=members(body.readers),
            writers=members(body.writers),
        )
        if set(policy.readers).intersection(policy.writers):
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_ACCESS)
        if not self.repo.configure(
            RuntimeScope(app_id, 0, body.revision),
            policy.model_dump_json(),
            body.url,
            credential,
            body.interval_minutes,
        ):
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        return self.access(user, app_id)

    def grant(self, user: User, app_id: str, version: int) -> Grant:
        app = self.apps.internal_app(app_id, user)
        owner = app.owner_id == user.id
        if version == 0:
            if not owner:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
        elif app.version != version or app.paused:
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        policy = AppPolicy.model_validate_json(app.policy)
        return Grant(
            RuntimeScope(app_id, version, app.policy_revision),
            owner or user.is_admin or policy.role(user.id) == "write",
            bool(version and policy.agent and user_has_permission(user, "chat")),
            bool(version and policy.ingest),
            bool(version and policy.source),
            owner or user.is_admin,
            app.template == "tracker",
        )

    def ingest(self, user: User, app_id: str, event: AppIngest) -> AppRuntimeResult:
        grant = self.grant(user, app_id, event.version)
        if not grant.writable or not grant.ingest:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return self._mutate(user, grant, InsertRecord(op="insert", table="events", data=event.data))

    def execute(self, user: User, app_id: str, body: AppRuntimeRequest) -> AppRuntimeResult:
        grant = self.grant(user, app_id, body.version)
        action = body.action
        writable = grant.writable and action.table not in ("source", "events")
        result = AppRuntimeResult(writable=writable, agent=grant.agent)
        if action.table == "source" and not grant.source:
            if isinstance(action, ListRecords):
                return result
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        if isinstance(action, ListRecords):
            rows = self.repo.records(
                grant.scope, action.table, action.after or "", action.limit + 1
            )
            if rows is None:
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
            result.rows = [_view(row) for row in rows[: action.limit]]
            if len(rows) > action.limit:
                result.cursor = result.rows[-1].id
            return result
        if isinstance(action, SummarizeRecords):
            rows = self.repo.records(grant.scope, action.table, "", MAX_ROWS)
            if rows is None:
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
            values = [json.loads(r.content).get(action.field) for r in rows]
            try:
                total = math.fsum(v for v in values if type(v) in (int, float))
            except OverflowError as exc:
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_LIMIT) from exc
            result.summary = {"count": len(rows), "sum": total}
            return result
        if not writable and not (
            grant.managed and isinstance(action, DeleteRecord) and action.table == "events"
        ):
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        return self._mutate(user, grant, action)

    def _mutate(
        self, user: User, grant: Grant, action: InsertRecord | UpdateRecord | DeleteRecord
    ) -> AppRuntimeResult:
        tracking_key = None
        if grant.tracker and action.table != "events" and not isinstance(action, DeleteRecord):
            origin = action.data.get("sourceKey")
            if isinstance(origin, str):
                tracking_key = origin
        row = self.repo.mutate(
            grant.scope,
            action.table,
            user.id,
            new_ulid().lower() if isinstance(action, InsertRecord) else action.id,
            0 if isinstance(action, InsertRecord) else action.revision,
            record_json(action.data) if isinstance(action, (InsertRecord, UpdateRecord)) else None,
            tracking_key=tracking_key,
            max_rows=MAX_ROWS,
            max_total=MAX_TOTAL,
        )
        if row == "changed":
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
        if row == "full":
            raise OctopError.localized(ErrorCode.WORKSPACE_APP_LIMIT)
        return AppRuntimeResult(
            writable=grant.writable,
            agent=grant.agent,
            rows=[_view(row)] if isinstance(row, AppRecord) else [],
        )
