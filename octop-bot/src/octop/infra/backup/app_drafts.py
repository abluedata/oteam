"""Transfer registered app sources only. Never unpack into an imported host path."""

from __future__ import annotations

import logging
import re
from collections.abc import Iterator
from pathlib import Path

from octop.infra.backup.manifest import BackupManifest
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.user_policies import UserPolicyRepo
from octop.infra.db.repos.workspace_apps import WorkspaceAppRepo
from octop.infra.errors import OctopError
from octop.infra.users.resource_policy import (
    POLICY_WORKSPACE_ROOT_DIR,
    effective_workspace_root_dir,
)
from octop.infra.utils.paths import PathLayout
from octop.infra.workspaces.app_directory import (
    app_entry,
    app_workspace_root,
    create_app_draft,
    read_app_draft,
)

logger = logging.getLogger(__name__)
DRAFTS_DIR = "app-drafts"


def _drafts(pool: DatabasePool) -> Iterator[tuple[int, str, str | None]]:
    policies = UserPolicyRepo(pool)
    last_owner = None
    allowed = None
    for owner, app_id in WorkspaceAppRepo(pool).draft_owners():
        if owner <= 0 or not re.fullmatch(r"app_[0-9a-z]{26}", app_id):
            continue
        if owner != last_owner:
            allowed = effective_workspace_root_dir(policies.get(owner, POLICY_WORKSPACE_ROOT_DIR))
            last_owner = owner
        yield owner, app_id, allowed


def stage_app_drafts(
    root: Path, paths: PathLayout, pool: DatabasePool, manifest: BackupManifest
) -> None:
    """Stage bounded files so counts are known before writing the first tar member."""
    if manifest.schema_version < 43:
        return
    for owner, app_id, allowed in _drafts(pool):
        try:
            workspace = app_workspace_root(owner, paths.root, allowed)
            html = read_app_draft(workspace / app_entry(app_id))
        except (OSError, RuntimeError, OctopError):
            manifest.app_drafts_skipped += 1
            logger.warning("Skipping unavailable draft for %s", app_id)
            continue
        staging = root / DRAFTS_DIR / str(owner) / app_id / "index.html"
        staging.parent.mkdir(parents=True, exist_ok=True)
        staging.write_bytes(html.encode())
        manifest.app_drafts += 1


def restore_app_drafts(
    extracted: Path, paths: PathLayout, pool: DatabasePool, manifest: BackupManifest
) -> tuple[int, int]:
    """Only fill missing files. Existing edits and custom host paths need manual review."""
    if not manifest.app_drafts:
        return 0, manifest.app_drafts_skipped
    count = matched = 0
    base = extracted.resolve() / DRAFTS_DIR
    for owner, app_id, allowed in _drafts(pool):
        source = base / str(owner) / app_id / "index.html"
        try:
            if allowed or not source.is_file():
                continue
            html = read_app_draft(source)
            workspace = app_workspace_root(owner, paths.root, None, create=True)
            target = workspace / app_entry(app_id)
            if target.resolve() != target:
                continue
            if target.exists():
                if read_app_draft(target) == html:
                    matched += 1
                continue
            create_app_draft(workspace, app_id, html)
            count += 1
        except (OSError, RuntimeError, OctopError):
            logger.warning("Cannot restore app draft %s", app_id)
    skipped = manifest.app_drafts_skipped + max(0, manifest.app_drafts - count - matched)
    return count, skipped
