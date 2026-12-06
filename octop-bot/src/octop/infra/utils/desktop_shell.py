"""Desktop shell ownership for the Octop Python sidecar.

The Electron shell marks the Python process it owns with
``OCTOP_DESKTOP_SHELL=1``. This flag is authoritative for "this process is the
desktop-hosted sidecar" and is intentionally distinct from ``OCTOP_DESKTOP`` /
``OCTOP_GREEN_PACKAGES``: a standalone green portable install may set those
without being shell-owned, and it must keep its self-upgrade ability.

Lives under ``octop.infra.utils`` (stdlib-only leaf) so ``env_file`` and higher
``infra`` / ``cli`` / ``api`` / ``launch`` layers can all import it without
inverting module boundaries.
"""

from __future__ import annotations

import os

_DESKTOP_SHELL_ENV = "OCTOP_DESKTOP_SHELL"

# Shell-owned keys that the ``~/.octop/env`` file and ``/api/envs`` must never
# override: they control process identity, bind address, and update ownership.
SHELL_OWNED_ENV_KEYS = frozenset(
    {
        "OCTOP_DESKTOP_SHELL",
        "OCTOP_DESKTOP_PRODUCT",
        "OCTOP_DESKTOP",
        "OCTOP_GREEN_PACKAGES",
        "OCTOP_BIND_HOST",
        "OCTOP_PORT",
        "OCTOP_HOME",
        "PYTHONNOUSERSITE",
    }
)

# Product decisions the desktop shell makes on the user's behalf.
SHELL_POLICY_ENV_KEYS = frozenset(
    {
        "OCTOP_REQUIRE_SETUP_PASSWORD",
    }
)


def desktop_shell_enabled() -> bool:
    """Return true when this process is the desktop-hosted sidecar."""
    raw = (os.environ.get(_DESKTOP_SHELL_ENV) or "").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def bot_desktop_enabled() -> bool:
    """The standalone Bot client provisions Chief as its first assistant."""
    return desktop_shell_enabled() and os.environ.get("OCTOP_DESKTOP_PRODUCT") == "bot"


def shell_owned_env_key(key: str) -> bool:
    """Return true when ``key`` is pinned by the desktop shell for this process."""
    if key in SHELL_OWNED_ENV_KEYS:
        return True
    return desktop_shell_enabled() and key in SHELL_POLICY_ENV_KEYS
