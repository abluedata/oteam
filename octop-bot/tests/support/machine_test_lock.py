"""Machine-wide POSIX flock serializer for multi-worker full pytest/Vitest runs.

Prevents multiple concurrent AI agents, git worktrees, or ``/tmp`` repository
clones from running overlapping multi-worker full test suites and driving macOS
into swap. All serial runs (no ``-n`` / ``-n 0`` / ``-n 1`` / ``--maxWorkers=1``)
and all targeted/focused runs (<=120 backend files, <=100 frontend files) bypass
the lock completely with 0 ms wait.
"""

from __future__ import annotations

import argparse
import atexit
import json
import os
import sys
import time
from contextlib import suppress
from pathlib import Path
from typing import Any

HEAVY_FILE_THRESHOLD = 120


def default_lock_path() -> Path:
    override = os.environ.get("OCTOP_MACHINE_LOCK_PATH", "").strip()
    if override:
        return Path(override)
    uid = os.getuid() if hasattr(os, "getuid") else 0
    # Always use /tmp rather than $TMPDIR because agent harnesses frequently
    # override TMPDIR per task, which would otherwise split the lock namespace.
    return Path(f"/tmp/octop-machine-heavy-test-{uid}.lock")


def _pid_is_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _ancestor_holds_lock() -> bool:
    raw = os.environ.get("OCTOP_HEAVY_LOCK_OWNER_PID", "").strip()
    if not raw.isdigit():
        return False
    owner_pid = int(raw)
    if owner_pid == os.getpid():
        return True
    return _pid_is_alive(owner_pid)


def _is_multi_worker_xdist(opt: Any) -> bool:
    num = getattr(opt, "numprocesses", None)
    if num is None:
        return False
    if isinstance(num, int):
        return num >= 2
    if isinstance(num, str):
        s = num.strip().lower()
        if s in ("", "0", "1"):
            return False
        if s in ("auto", "logical"):
            return True
        if s.isdigit():
            return int(s) >= 2
    return False


def is_heavy_pytest_config(
    config: Any,
    *,
    threshold: int = HEAVY_FILE_THRESHOLD,
) -> bool:
    """Return True ONLY for multi-worker xdist runs targeting >``threshold`` test files."""
    opt = getattr(config, "option", None)
    if getattr(opt, "collectonly", False) or getattr(opt, "help", False):
        return False
    if os.environ.get("OCTOP_FORCE_HEAVY_LOCK") == "1":
        return True
    # Serial single-process pytest runs never spawn worker pools or blow up swap.
    if not _is_multi_worker_xdist(opt):
        return False
    # Narrowed runs (-k, --lf, --testmon) are focused checks, not full regressions.
    if (
        bool(str(getattr(opt, "keyword", "") or "").strip())
        or bool(getattr(opt, "lf", False))
        or bool(getattr(opt, "testmon", False))
        or bool(getattr(opt, "testmon_forceselect", False))
    ):
        return False
    targets = list(getattr(opt, "file_or_dir", None) or ())
    if not targets:
        return True
    inv = getattr(config, "invocation_params", None)
    base_dir = Path(str(getattr(inv, "dir", Path.cwd())))
    count = 0
    for raw in targets:
        path_part = str(raw).split("::", 1)[0]
        if not path_part:
            return True
        candidate = Path(path_part)
        if not candidate.is_absolute():
            candidate = base_dir / candidate
        if candidate.is_dir():
            for _ in candidate.rglob("test_*.py"):
                count += 1
                if count > threshold:
                    return True
        else:
            count += 1
            if count > threshold:
                return True
    return count > threshold


class MachineHeavyLock:
    """Exclusive OS-level ``flock`` released automatically on stop or SIGKILL."""

    def __init__(self, *, tool: str, lock_path: Path | None = None) -> None:
        self.tool = tool
        self.lock_path = lock_path or default_lock_path()
        self._fh: Any | None = None
        self._owned_env = False

    def acquire(self) -> bool:
        if (
            os.name != "posix"
            or os.environ.get("OCTOP_NO_TEST_LOCK") == "1"
            or bool(os.environ.get("CI"))
            or "PYTEST_XDIST_WORKER" in os.environ
            or _ancestor_holds_lock()
        ):
            return False
        import fcntl

        self.lock_path.parent.mkdir(parents=True, exist_ok=True)
        fh = self.lock_path.open("a+", encoding="utf-8")
        try:
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                holder = self._read_holder_summary()
                print(
                    f"[octop-test-lock] Waiting for active heavy test run ({holder}) "
                    f"before starting {self.tool} in {os.getcwd()} ...",
                    file=sys.stderr,
                    flush=True,
                )
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
            self._write_holder_metadata(fh)
            self._fh = fh
            os.environ["OCTOP_HEAVY_LOCK_OWNER_PID"] = str(os.getpid())
            self._owned_env = True
            atexit.register(self.release)
            return True
        except Exception:
            with suppress(Exception):
                fh.close()
            return False

    def _read_holder_summary(self) -> str:
        with suppress(Exception):
            raw = self.lock_path.read_text(encoding="utf-8").strip()
            if raw:
                data = json.loads(raw)
                age = max(0, int(time.time() - float(data.get("started_at", time.time()))))
                return (
                    f"tool={data.get('tool', '?')} pid={data.get('pid', '?')} "
                    f"elapsed={age}s cwd={data.get('cwd', '?')}"
                )
        return str(self.lock_path)

    def _write_holder_metadata(self, fh: Any) -> None:
        with suppress(Exception):
            fh.seek(0)
            fh.truncate()
            fh.write(
                json.dumps(
                    {
                        "pid": os.getpid(),
                        "tool": self.tool,
                        "cwd": os.getcwd(),
                        "started_at": round(time.time(), 1),
                    }
                )
            )
            fh.flush()

    def release(self) -> None:
        fh, self._fh = self._fh, None
        if self._owned_env:
            self._owned_env = False
            if os.environ.get("OCTOP_HEAVY_LOCK_OWNER_PID") == str(os.getpid()):
                os.environ.pop("OCTOP_HEAVY_LOCK_OWNER_PID", None)
        if fh is None:
            return
        import fcntl

        with suppress(Exception):
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        with suppress(Exception):
            fh.close()


def _hold_until_stdin_eof(tool: str) -> int:
    lock = MachineHeavyLock(tool=tool)
    lock.acquire()
    try:
        sys.stdout.write("LOCKED\n")
        sys.stdout.flush()
        while sys.stdin.buffer.read(4096):
            pass
    finally:
        lock.release()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hold-stdin", metavar="TOOL", required=True)
    args = parser.parse_args()
    return _hold_until_stdin_eof(args.hold_stdin)


if __name__ == "__main__":
    raise SystemExit(main())
