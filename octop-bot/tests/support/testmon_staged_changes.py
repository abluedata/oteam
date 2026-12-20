"""Make explicit pytest-testmon runs see staged changes.

Match the working-directory-relative keys from ``git ls-files --stage -m``.
For staged and unstaged changes against HEAD, testmon reads the working tree
instead of using the index's cached blob SHA.

This module applies the patch at import time; it is imported from the repo-root
conftest.py so the patch is in place before testmon's ``pytest_configure`` runs.
It is a no-op (safe) when testmon is not installed.
"""

from __future__ import annotations

import subprocess
from collections.abc import Callable

try:
    import testmon.process_code as _pc
except ImportError:  # pragma: no cover - testmon is a dev dependency
    _pc = None


def _changed_vs_head() -> set[str]:
    try:
        result = subprocess.run(
            ["git", "diff", "--relative", "--name-only", "--no-renames", "-z", "HEAD", "--", "."],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
        )
    except (subprocess.CalledProcessError, FileNotFoundError, OSError):
        return set()
    return set(filter(None, result.stdout.split("\0")))


if _pc is not None:
    _ORIG: Callable[[str], dict[str, str]] = _pc.noncached_get_files_shas

    def _staged_aware_get_files_shas(directory: str) -> dict[str, str]:
        all_shas = _ORIG(directory)
        for changed in _changed_vs_head():
            all_shas.pop(changed, None)
        return all_shas

    _pc.noncached_get_files_shas = _staged_aware_get_files_shas
