"""Internal app capability checks shared by the HTTP API and tool bridge."""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass
from time import time

from cryptography.fernet import InvalidToken

from octop.infra.crypto.fernet import decrypt_str, seal_text
from octop.infra.db.repos.app_runtime import SYNC_COOLDOWN_SECONDS, AppRecord, RuntimeScope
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
    BoardChangeInfo,
    BoardChanges,
    BoardSyncInfo,
    CheckApp,
    ConfigureAppAccess,
    DeleteRecord,
    ImportBoardEntries,
    InsertRecord,
    ListRecords,
    SummarizeRecords,
    UpdateRecord,
    record_json,
)
from octop.infra.workspace_apps.service import WorkspaceApps

APP_SECRET_PURPOSE = "workspace_app_fernet"


def _sync_status(status: str, started: int) -> str:
    # A stopped worker cannot finish its claim. Once a new run is allowed
    # the previous claim must not keep showing as active indefinitely.
    if status == "running" and started + SYNC_COOLDOWN_SECONDS <= time():
        return "failed"
    return status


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

        # Backups do not carry the instance's encryption key. Only the administrator
        # needs this signal. Do not return a credential or contact the upstream.
        unavailable = False
        if row["credential"]:
            try:
                decrypt_str(
                    self.services.secret_repo, APP_SECRET_PURPOSE, row["credential"].encode("ascii")
                )
            except (InvalidToken, ValueError):
                unavailable = True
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
            token_unavailable=unavailable,
            last_run=row["last_run"],
            last_status=_sync_status(row["last_status"], row["last_run"]),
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

        def members(field: str, names: list[str]) -> list[int]:
            ids = []
            for index, name in enumerate(names):
                account = self.services.user_repo.get_by_username(name)
                if not account or account.disabled:
                    raise OctopError.localized(
                        ErrorCode.WORKSPACE_APP_ACCESS,
                        details={"field": field, "index": index},
                    )
                ids.append(account.id)
            return list(dict.fromkeys(ids))

        policy = AppPolicy(
            members=body.members,
            agent=body.agent,
            ingest=body.ingest,
            source=bool(body.url),
            readers=members("readers", body.readers),
            writers=members("writers", body.writers),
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
        if isinstance(action, CheckApp):
            return AppRuntimeResult(writable=grant.writable, agent=grant.agent)
        writable = grant.writable and action.table not in ("source", "events")
        result = AppRuntimeResult(writable=writable, agent=grant.agent)
        if isinstance(action, BoardChanges):
            if not grant.tracker or action.table in ("source", "events"):
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            snapshot = self.repo.board_changes(
                grant.scope, action.table, source=grant.source, known=action.known
            )
            if snapshot is None:
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
            changes = BoardChangeInfo(checked_at=int(time()), stamps=snapshot.stamps)
            if action.known is not None:
                changes.tables = {
                    name: [_view(row) for row in records]
                    for name, records in snapshot.tables.items()
                }
            if grant.source:
                changes.sync = BoardSyncInfo(
                    status=_sync_status(snapshot.last_status, snapshot.last_run),
                    last_run=snapshot.last_run,
                )
            result.changes = changes
            return result
        if isinstance(action, ImportBoardEntries):
            if not grant.tracker or not writable:
                raise OctopError.localized(ErrorCode.FORBIDDEN)
            expected = {action.table: action.stamp}
            expected.update(action.feed_stamps.items())
            saved = self.repo.import_records(
                grant.scope,
                action.table,
                user.id,
                expected,
                [(new_ulid().lower(), record_json(item.model_dump())) for item in action.records],
                max_rows=MAX_ROWS,
                max_total=MAX_TOTAL,
            )
            if saved == "changed":
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
            if saved == "full":
                raise OctopError.localized(ErrorCode.WORKSPACE_APP_LIMIT)
            return result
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
        expected_feed = None
        if grant.tracker and action.table != "events" and not isinstance(action, DeleteRecord):
            origin = action.data.get("sourceKey")
            if isinstance(origin, str):
                tracking_key = origin
                if isinstance(action, InsertRecord):
                    feed, _, key = origin.partition(":")
                    if (
                        not grant.scope.version
                        or not action.feed_stamp
                        or not key
                        or feed not in ("source", "events")
                        or (feed == "source" and not grant.source)
                    ):
                        raise OctopError.localized(ErrorCode.WORKSPACE_APP_CHANGED)
                    expected_feed = (feed, action.feed_stamp)
        request_id = action.request_id if isinstance(action, InsertRecord) else None
        if request_id:
            # Reuse the public id for a retry by the same user in the same data space.
            seed = json.dumps((*grant.scope.key(action.table), user.id, request_id))
            record_id = hashlib.sha256(seed.encode()).hexdigest()[:26]
        else:
            record_id = new_ulid().lower() if isinstance(action, InsertRecord) else action.id
        row = self.repo.mutate(
            grant.scope,
            action.table,
            user.id,
            record_id,
            0 if isinstance(action, InsertRecord) else action.revision,
            record_json(action.data) if isinstance(action, (InsertRecord, UpdateRecord)) else None,
            tracking_key=tracking_key,
            expected_feed=expected_feed,
            max_rows=MAX_ROWS,
            max_total=MAX_TOTAL,
            retryable=bool(request_id),
            recover_only=isinstance(action, InsertRecord) and action.recover_only,
        )
        if row == "missing":
            raise OctopError.localized(
                ErrorCode.WORKSPACE_APP_CHANGED, details={"record_id": record_id, "missing": True}
            )
        if row == "existing":
            # Let the same author reconcile a lost acknowledgement with an
            # ordinary revision-checked edit. Never echo either payload.
            raise OctopError.localized(
                ErrorCode.WORKSPACE_APP_CHANGED, details={"record_id": record_id}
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
