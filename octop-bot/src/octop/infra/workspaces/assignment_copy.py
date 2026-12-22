"""Versioned private working copies and three-way publication to the granted folder."""

from __future__ import annotations

import hashlib
import shutil
import stat
import tempfile
from collections.abc import Iterator
from contextlib import AbstractAsyncContextManager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path

from octop_harness.backends.workspace import BackendWorkspace
from pydantic import BaseModel

from octop.i18n import tr
from octop.infra.backend.resolve_backend import resolve_octop_backend
from octop.infra.bot_groups.ai_team_domain.task_workspace_sync import lock_task_workspace_scope
from octop.infra.db.pool import DatabasePool
from octop.infra.db.repos.users import UserRepo
from octop.infra.errors import OctopError
from octop.infra.run_control import ControlError, Snapshot
from octop.infra.utils.locale import resolve_user_locale
from octop.infra.utils.paths import PathLayout

from .delegation import WorkspaceGrant, authorized_root
from .explorer import SKIP_SEARCH_DIRS
from .text_edit import save_workspace_text

FILE_TOOLS = frozenset({"ls", "read_file", "glob", "grep", "write_file", "edit_file", "delete"})
ASSIGNMENT_KEY = "octop_assignment_workspace"


class MergeReceipt(BaseModel):
    report: str
    conflicts: list[str]


def combine_text(base: str, current: str, proposed: str) -> str | None:
    """Accept identical edits once, disjoint lines together, overlapping edits never."""
    if current in (base, proposed):
        return proposed
    if proposed == base:
        return current
    original = base.splitlines(keepends=True)
    edits: list[tuple[int, int, list[str]]] = []
    for version in (current, proposed):
        changed = version.splitlines(keepends=True)
        for tag, start, end, i, j in SequenceMatcher(None, original, changed).get_opcodes():
            if tag == "equal":
                continue
            edit = (start, end, changed[i:j])
            if edit not in edits:
                edits.append(edit)
    result: list[str] = []
    pos = 0
    last = -1
    for start, end, replacement in sorted(edits):
        if start < pos or start == last:
            return None
        result.extend(original[pos:start])
        result.extend(replacement)
        pos, last = end, start
    return "".join(result + original[pos:])


def _link(path: Path) -> bool:
    return path.is_symlink() or path.is_junction()


def _path(root: Path, rel: str) -> Path:
    path = Path(rel)
    if path.anchor or not path.parts or ":" in rel:
        raise ControlError("workspace_forbidden")
    if _link(root) or (root.exists() and root.resolve(strict=True) != root):
        raise ControlError("workspace_forbidden")
    target = root
    for part in path.parts:
        target /= part
        if part.startswith(".") or part in SKIP_SEARCH_DIRS or _link(target):
            raise ControlError("workspace_forbidden")
    # Windows non-strict resolution can lose a path component as another writer
    # creates its parent. Resolve existing nodes only. Check every link above.
    if not target.is_relative_to(root) or (
        target.exists() and target.resolve(strict=True) != target
    ):
        raise ControlError("workspace_forbidden")
    return target


def _read(path: Path) -> bytes | None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode) or info.st_size > 1024 * 1024:
        raise ControlError("workspace_conflict")
    return path.read_bytes()


@dataclass(frozen=True)
class AssignmentCopy:
    db: DatabasePool
    owner: int
    grant: WorkspaceGrant
    directory: Path

    @classmethod
    def for_run(
        cls, db: DatabasePool, owner: int, grant: WorkspaceGrant, snap: Snapshot
    ) -> AssignmentCopy:
        version = f"{snap.run_id}:{snap.generation}:{snap.requirements_version}"
        key = hashlib.sha256(version.encode()).hexdigest()
        home = PathLayout.from_env().root.resolve()
        return cls(db, owner, grant, home / "assignments" / str(owner) / key)

    @property
    def work(self) -> Path:
        return self.directory / "work"

    def root(self) -> Path:
        try:
            return authorized_root(self.db, self.owner, self.grant)
        except (OctopError, OSError) as exc:
            raise ControlError("workspace_revoked") from exc

    def scope(self) -> AbstractAsyncContextManager[Path]:
        return lock_task_workspace_scope(
            {"group_id": "assignment-" + self.grant.identity, "user_id": self.owner}
        )

    def prepare(self) -> None:
        root = self.root()
        if self.work.is_dir():
            return
        home = PathLayout.from_env().root.resolve()

        def ignore(parent: str, names: list[str]) -> set[str]:
            skipped: set[str] = set()
            for name in names:
                entry = Path(parent) / name
                if (
                    name.startswith(".")
                    or name in SKIP_SEARCH_DIRS
                    or entry == home
                    or _link(entry)
                    or not (entry.is_file() or entry.is_dir())
                ):
                    skipped.add(name)
            return skipped

        self.directory.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.directory) as temp:
            tree = Path(temp) / "work"
            shutil.copytree(root, tree, ignore=ignore, symlinks=True)
            self.root()
            tree.rename(self.work)

    def before_tool(self, name: str, rel: str) -> None:
        self.root()
        if name not in FILE_TOOLS:
            raise ControlError("workspace_forbidden")
        if name not in {"write_file", "edit_file", "delete"}:
            return
        # Record only the files touched by tools, before their first local mutation.
        path = _path(self.work, rel)
        base = _path(self.directory / "base", rel)
        added = _path(self.directory / "added", rel)
        if base.exists() or added.exists():
            return
        original = _read(path)
        dest = added if original is None else base
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            with dest.open("xb") as out:
                out.write(original or b"")
        except FileExistsError:
            # Two experts can both observe the same untouched file.
            pass

    def _apply(self, root: Path, rel: str, before: bytes | None, after: bytes | None) -> bool:
        path = _path(root, rel)
        current = _read(path)
        if current == after:
            return True
        if after is None:
            if current != before:
                return False
            # Keep the original in the private copy's base for the owner.
            path.unlink()
            return True
        proposed = after.decode("utf-8")
        if b"\0" in after:
            return False
        if current is None:
            if before is not None:
                return False
            path.parent.mkdir(parents=True, exist_ok=True)
            with _path(root, rel).open("xb") as out:
                out.write(after)
            return True
        if before is None:
            return False
        existing = current.decode("utf-8")
        merged = combine_text(before.decode("utf-8"), existing, proposed)
        return merged is not None and save_workspace_text(
            root, path=rel, content=merged, expected_content=existing
        )

    def merge(self) -> str:
        root = self.root()
        applied: list[str] = []
        conflicts: list[str] = []
        for kind in ("base", "added"):
            folder = self.directory / kind
            for source in sorted(folder.rglob("*")):
                if not source.is_file():
                    continue
                rel = source.relative_to(folder).as_posix()
                try:
                    before = _read(source) if kind == "base" else None
                    after = _read(_path(self.work, rel))
                    if before == after:
                        continue
                    ok = self._apply(root, rel, before, after)
                except (OSError, UnicodeError, ControlError, OctopError):
                    ok = False
                (applied if ok else conflicts).append(rel)
        locale = resolve_user_locale(user_repo=UserRepo(self.db), user_id=self.owner)
        report = tr(
            "octop_bot.merged",
            locale,
            name=self.grant.name,
            count=len(applied),
            files=", ".join(applied),
        )
        if conflicts:
            conflict = tr(
                "octop_bot.conflicts",
                locale,
                files=", ".join(conflicts),
                copy=self.work.relative_to(PathLayout.from_env().root.resolve()).as_posix(),
            )
            report = f"{report}\n\n{conflict}"
        receipt = MergeReceipt(report=report, conflicts=conflicts)
        (self.directory / "receipt.json").write_text(receipt.model_dump_json(), encoding="utf-8")
        return report

    def receipt(self) -> MergeReceipt:
        return MergeReceipt.model_validate_json((self.directory / "receipt.json").read_bytes())

    def release_merged_copy(self) -> None:
        """Only the generated working tree can be released. Keep conflict copies and baselines."""
        folder = PathLayout.from_env().root.resolve() / "assignments" / str(self.owner)
        if (
            self.work.resolve() == self.work
            and self.directory.parent == folder
            and not self.receipt().conflicts
        ):
            shutil.rmtree(self.work)


@dataclass(frozen=True)
class AssignmentTarget:
    copy: AssignmentCopy
    thread_id: str
    agent_id: str
    workspace: BackendWorkspace
    write_failures: dict[str, str] = field(default_factory=dict)


_CURRENT: ContextVar[AssignmentTarget | None] = ContextVar("assignment_target", default=None)


def current_target() -> AssignmentTarget | None:
    return _CURRENT.get()


@contextmanager
def bind_assignment(
    copy: AssignmentCopy | None, tid: str, agent_id: str
) -> Iterator[AssignmentTarget | None]:
    if copy is None:
        yield None
        return
    spec = {"type": "filesystem", "virtual_mode": True, "root_dir": str(copy.work)}
    backend = resolve_octop_backend(spec, workspace_dir=copy.work)
    target = AssignmentTarget(copy, tid, agent_id, BackendWorkspace(backend, copy.work))
    token = _CURRENT.set(target)
    try:
        yield target
    finally:
        _CURRENT.reset(token)
