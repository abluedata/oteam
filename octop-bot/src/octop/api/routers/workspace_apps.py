"""Workspace application catalog, private drafts and explicitly released pages."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from octop.api.deps import get_server, require_admin, require_any_permission
from octop.infra.server import OctopServer
from octop.infra.users.identity import User
from octop.infra.workspace_apps.experts import ask, experts
from octop.infra.workspace_apps.models import (
    AppId,
    AppReviewAction,
    CreateWorkspaceApp,
    SaveAppDocument,
    SaveAppDraft,
    WorkspaceAppCatalog,
    WorkspaceAppDocument,
    WorkspaceAppEvent,
    WorkspaceAppEventInput,
    WorkspaceAppEventState,
    WorkspaceAppPage,
    WorkspaceAppPins,
    WorkspaceAppReceipt,
    WorkspaceAppSettings,
    WorkspaceAppSummary,
    WorkspaceAppVersion,
)
from octop.infra.workspace_apps.runtime import AppCapabilities
from octop.infra.workspace_apps.runtime_models import (
    AppAccessInfo,
    AppAnswer,
    AppAsk,
    AppExpert,
    AppIngest,
    AppLiveRequest,
    AppRuntimeRequest,
    AppRuntimeResult,
    ConfigureAppAccess,
)
from octop.infra.workspace_apps.service import WorkspaceApps
from octop.infra.workspace_apps.sources import sync_manual

router = APIRouter(tags=["workspace"])
Member = Annotated[User, Depends(require_any_permission("octop_bot", "chat", "octop_bot_myai"))]
Admin = Annotated[User, Depends(require_admin())]


def app_service(response: Response, server: OctopServer = Depends(get_server)) -> WorkspaceApps:
    assert server.services is not None
    response.headers["Cache-Control"] = "private, no-store"
    return WorkspaceApps(server.services)


Apps = Annotated[WorkspaceApps, Depends(app_service)]


@router.post(
    "/workspace-apps/{app_id}/sync",
    summary="Refresh the approved app source",
    response_model=WorkspaceAppReceipt,
)
async def sync_app_source(
    app_id: AppId, body: AppLiveRequest, user: Admin, apps: Apps
) -> WorkspaceAppReceipt:
    await sync_manual(apps, user, app_id, body.version)
    return WorkspaceAppReceipt()


@router.get(
    "/workspace-apps/{app_id}/experts",
    summary="List eligible personal experts for an app question",
    response_model=list[AppExpert],
)
def app_experts(
    app_id: AppId, user: Member, apps: Apps, version: int = Query(gt=0)
) -> list[AppExpert]:
    return experts(apps, user, app_id, version)


@router.post(
    "/workspace-apps/{app_id}/ask",
    summary="Ask a personal expert from a live app",
    response_model=AppAnswer,
)
async def ask_app_expert(
    app_id: AppId, body: AppAsk, user: Member, apps: Apps, server: OctopServer = Depends(get_server)
) -> AppAnswer:
    return await ask(apps, server.app_runtime, user, app_id, body)


@router.get(
    "/workspace-apps/{app_id}/access",
    summary="Inspect internal app grants without credentials",
    response_model=AppAccessInfo,
)
def app_access(app_id: AppId, user: Admin, apps: Apps) -> AppAccessInfo:
    return AppCapabilities(apps).access(user, app_id)


@router.put(
    "/workspace-apps/{app_id}/access",
    summary="Set member access and approved data source",
    response_model=AppAccessInfo,
)
def configure_app_access(
    app_id: AppId, body: ConfigureAppAccess, user: Admin, apps: Apps
) -> AppAccessInfo:
    return AppCapabilities(apps).configure(user, app_id, body)


@router.post(
    "/workspace-apps/{app_id}/runtime",
    summary="Run a version-bound internal app table operation",
    response_model=AppRuntimeResult,
)
def run_app_operation(
    app_id: AppId, body: AppRuntimeRequest, user: Member, apps: Apps
) -> AppRuntimeResult:
    return AppCapabilities(apps).execute(user, app_id, body)


@router.post(
    "/workspace-apps/{app_id}/ingest",
    summary="Append an authenticated event to a live internal app",
    response_model=AppRuntimeResult,
)
def ingest_app_record(app_id: AppId, body: AppIngest, user: Member, apps: Apps) -> AppRuntimeResult:
    return AppCapabilities(apps).ingest(user, app_id, body)


@router.get(
    "/workspace-apps",
    summary="List available apps, drafts and pins",
    response_model=WorkspaceAppCatalog,
)
def list_apps(user: Member, apps: Apps) -> WorkspaceAppCatalog:
    return apps.catalog(user)


@router.post(
    "/workspace-apps", summary="Start a private app draft", response_model=WorkspaceAppSummary
)
def create_app(body: CreateWorkspaceApp, user: Member, apps: Apps) -> WorkspaceAppSummary:
    return apps.create(user, body)


@router.put(
    "/workspace-apps/settings",
    summary="Configure app creation and default pins",
    response_model=WorkspaceAppCatalog,
)
def configure_apps(body: WorkspaceAppSettings, user: Admin, apps: Apps) -> WorkspaceAppCatalog:
    return apps.configure(user, body)


@router.put(
    "/workspace-apps/pins",
    summary="Set personal app pins or use the defaults",
    response_model=WorkspaceAppCatalog,
)
def pin_apps(body: WorkspaceAppPins, user: Member, apps: Apps) -> WorkspaceAppCatalog:
    return apps.pin(user, body)


@router.get(
    "/workspace-apps/{app_id}/page",
    summary="Read a released page, draft or review snapshot",
    response_model=WorkspaceAppPage,
)
def open_app_page(
    app_id: AppId,
    user: Member,
    apps: Apps,
    version: int | None = Query(
        None, ge=0, description="Omit for live, 0 for draft, positive for a snapshot"
    ),
) -> WorkspaceAppPage:
    return apps.open_page(app_id, user, version)


@router.post(
    "/workspace-apps/{app_id}/session",
    summary="Show the app workspace for an editing session",
    response_model=WorkspaceAppSummary,
)
def prepare_app_session(app_id: AppId, user: Member, apps: Apps) -> WorkspaceAppSummary:
    return apps.prepare_session(user, app_id)


@router.put(
    "/workspace-apps/{app_id}/draft",
    summary="Save an unchanged draft or restore a missing draft",
    response_model=WorkspaceAppPage,
)
def save_app_draft(app_id: AppId, body: SaveAppDraft, user: Member, apps: Apps) -> WorkspaceAppPage:
    return apps.save(user, app_id, body)


@router.get(
    "/workspace-apps/{app_id}/versions",
    summary="List submitted versions and decisions",
    response_model=list[WorkspaceAppVersion],
)
def list_app_versions(app_id: AppId, user: Member, apps: Apps) -> list[WorkspaceAppVersion]:
    return apps.history(user, app_id)


@router.post(
    "/workspace-apps/{app_id}/actions",
    summary="Submit, review, pause or resume an app",
    response_model=WorkspaceAppSummary,
)
def change_app(
    app_id: AppId, body: AppReviewAction, user: Member, apps: Apps
) -> WorkspaceAppSummary:
    return apps.change(user, app_id, body)


@router.delete(
    "/workspace-apps/{app_id}",
    summary="Remove an app and its releases, retaining workspace files",
    response_model=WorkspaceAppReceipt,
)
def remove_app(app_id: AppId, user: Member, apps: Apps) -> WorkspaceAppReceipt:
    apps.remove(user, app_id)
    return WorkspaceAppReceipt()


@router.get(
    "/workspace-apps/{app_id}/document",
    summary="Read personal app data",
    response_model=WorkspaceAppDocument,
)
def read_app_document(
    app_id: AppId,
    user: Member,
    apps: Apps,
    version: int | None = Query(None, gt=0, description="Active release for this page"),
) -> WorkspaceAppDocument:
    return apps.document(user, app_id, version=version)


@router.put(
    "/workspace-apps/{app_id}/document",
    summary="Save personal app data",
    response_model=WorkspaceAppDocument,
)
def save_app_document(
    app_id: AppId, body: SaveAppDocument, user: Member, apps: Apps
) -> WorkspaceAppDocument:
    return apps.document(user, app_id, body)


@router.get(
    "/workspace-apps/{app_id}/events",
    summary="List the latest 100 app submissions in a queue",
    response_model=list[WorkspaceAppEvent],
)
def list_app_events(
    app_id: AppId, user: Member, apps: Apps, resolved: bool = False
) -> list[WorkspaceAppEvent]:
    return apps.events(user, app_id, resolved)


@router.post(
    "/workspace-apps/{app_id}/events",
    summary="Deliver an authenticated event to a published app",
    response_model=WorkspaceAppReceipt,
)
def receive_app_event(
    app_id: AppId, body: WorkspaceAppEventInput, user: Member, apps: Apps
) -> WorkspaceAppReceipt:
    apps.receive(app_id, body, user)
    return WorkspaceAppReceipt()


@router.put(
    "/workspace-apps/{app_id}/events/{event_id}",
    summary="Resolve or reopen an app submission",
    response_model=WorkspaceAppReceipt,
)
def resolve_app_event(
    app_id: AppId, event_id: str, body: WorkspaceAppEventState, user: Member, apps: Apps
) -> WorkspaceAppReceipt:
    apps.resolve(user, app_id, event_id, body.resolved)
    return WorkspaceAppReceipt()


@router.get(
    "/shares/apps/{app_id}",
    summary="Read a published external app page",
    response_model=WorkspaceAppPage,
)
def public_app_page(app_id: AppId, apps: Apps) -> WorkspaceAppPage:
    return apps.open_page(app_id)


@router.post(
    "/shares/apps/{app_id}/feedback",
    summary="Submit feedback to an open public form",
    response_model=WorkspaceAppReceipt,
)
def post_app_feedback(
    app_id: AppId, body: WorkspaceAppEventInput, apps: Apps
) -> WorkspaceAppReceipt:
    apps.receive(app_id, body)
    return WorkspaceAppReceipt()
