"""Self-upgrade helpers shared by CLI and HTTP update API."""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from dataclasses import dataclass
from email.parser import BytesParser
from pathlib import Path

from packaging.version import InvalidVersion, Version

from octop.i18n import lookup, tr
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.desktop_shell import desktop_shell_enabled
from octop.infra.utils.locale import DEFAULT_LOCALE
from octop.infra.utils.paths import PathLayout

logger = logging.getLogger(__name__)

_PACKAGE_NAME = "octop"
PROJECT_RELEASES_URL = "https://github.com/abluedata/oteam/releases"
_RELEASES_API_URL = "https://api.github.com/repos/abluedata/oteam/releases?per_page=100"
_GREEN_PACKAGES_ENV = "OCTOP_GREEN_PACKAGES"
_STASH_SUFFIX = ".octop-old"
_PROBE_TIMEOUT_S = 8
_PROBE_PREFIX = "__OCTOP_PROBE__"
_INSTALL_TIMEOUT_S = 90
_TARGET_INSTALL_TIMEOUT_S = 900

_COMMON_UV_PATHS = [
    os.path.expanduser("~/.local/bin/uv"),
    os.path.expanduser("~/.cargo/bin/uv"),
    "/usr/local/bin/uv",
    "/opt/homebrew/bin/uv",
]


@dataclass
class UpgradeResult:
    success: bool
    message: str | None = None
    error: str | None = None
    installed_version: str | None = None


@dataclass(frozen=True)
class ProjectRelease:
    version: str
    wheel_url: str
    notes: str | None = None
    prerelease: bool = False


def green_packages_dir() -> Path | None:
    """Return ``--target`` dir for green portable installs, if configured."""
    raw = (os.environ.get(_GREEN_PACKAGES_ENV) or "").strip()
    if not raw:
        return None
    return Path(raw).expanduser()


def resolve_venv_python() -> str:
    """Return the Python executable for the managed ~/.octop/venv install."""
    # Green portable: always the interpreter that launched launch.py, never ~/.octop/venv.
    if green_packages_dir() is not None:
        return sys.executable

    base_prefix = getattr(sys, "base_prefix", sys.prefix)
    if sys.prefix != base_prefix:
        return sys.executable

    virtual_env = os.environ.get("VIRTUAL_ENV", "").strip()
    if virtual_env:
        for rel in ("bin/python", "Scripts/python.exe"):
            candidate = Path(virtual_env) / rel
            if candidate.is_file():
                return str(candidate)

    for rel in ("bin/python", "Scripts/python.exe"):
        candidate = PathLayout.from_env().root / "venv" / rel
        if candidate.is_file():
            return str(candidate)

    return sys.executable


def _bundled_uv_executable() -> str | None:
    target = green_packages_dir()
    if target is None:
        return None
    candidate = target / "bin" / ("uv.exe" if os.name == "nt" else "uv")
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return str(candidate)
    return None


def detect_installer() -> str:
    if _bundled_uv_executable() is not None:
        return "uv"
    if shutil.which("uv"):
        return "uv"
    for candidate in _COMMON_UV_PATHS:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return "uv"
    return "pip"


def find_uv_executable() -> str:
    bundled = _bundled_uv_executable()
    if bundled is not None:
        return bundled
    if shutil.which("uv"):
        return "uv"
    for candidate in _COMMON_UV_PATHS:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return "uv"


def get_local_version() -> str:
    try:
        from importlib.metadata import version

        target = green_packages_dir()
        fpk_target = os.environ.get("OCTOP_FPK_SITE_PACKAGES", "").strip()
        if target is not None or fpk_target:
            found = get_version_in_dir(sys.executable, str(target or fpk_target))
            if found:
                return found
            # Desktop dev shell: the runtime points the green target at an empty
            # ``packages/`` because octop comes from the editable venv instead.
            # Report the install we are actually running rather than claiming an
            # unknown ``0.0.0``; a real green install with a broken target still
            # has no editable metadata and keeps ``0.0.0`` below.
            if get_editable_path() is not None:
                return version(_PACKAGE_NAME)
            return "0.0.0"
        return version(_PACKAGE_NAME)
    except Exception:
        return "0.0.0"


def _project_release(entry: object) -> ProjectRelease | None:
    if not isinstance(entry, dict) or entry.get("draft") is not False:
        return None
    tag = entry.get("tag_name")
    assets = entry.get("assets")
    if not isinstance(tag, str) or not isinstance(assets, list):
        return None
    try:
        version = Version(tag)
    except InvalidVersion:
        return None
    wheel = f"{_PACKAGE_NAME}-{version}-py3-none-any.whl"
    url = f"{PROJECT_RELEASES_URL}/download/{urllib.parse.quote(tag, safe='')}/{wheel}"
    published = any(
        isinstance(asset, dict)
        and asset.get("state") == "uploaded"
        and asset.get("name") == wheel
        and asset.get("browser_download_url") == url
        for asset in assets
    )
    if not published:
        return None
    notes = entry.get("body")
    return ProjectRelease(
        str(version),
        url,
        notes if isinstance(notes, str) else None,
        prerelease=entry.get("prerelease") is True or version.is_prerelease,
    )


def fetch_project_releases(timeout: int = 10) -> list[ProjectRelease] | None:
    """List Oteam releases that include an installable wheel, newest first."""
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "Oteam-updater/1.0"}
    page = 1
    releases: list[ProjectRelease] = []
    try:
        while True:
            req = urllib.request.Request(f"{_RELEASES_API_URL}&page={page}", headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                entries = json.load(resp)
                has_next = 'rel="next"' in resp.headers.get("Link", "")
            if not isinstance(entries, list):
                raise ValueError("expected a GitHub releases list")
            releases.extend(release for entry in entries if (release := _project_release(entry)))
            if not has_next:
                return sorted(releases, key=lambda release: Version(release.version), reverse=True)
            page += 1
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        logger.warning("failed to fetch Oteam releases: %s", exc)
        return None


# PEP 440 letter ranks: a/alpha < b/beta < rc/c/pre/preview. Final has no pre.
_PRE_RANK = {
    "a": 0,
    "alpha": 0,
    "b": 1,
    "beta": 1,
    "c": 2,
    "rc": 2,
    "pre": 2,
    "preview": 2,
}

_PEP440_RE = re.compile(
    r"""
    ^v?
    (?:(?P<epoch>\d+)!)?
    (?P<release>\d+(?:\.\d+)*)
    (?:
        [-_\.]?
        (?P<pre_l>alpha|a|beta|b|preview|pre|rc|c)
        [-_\.]?
        (?P<pre_n>\d+)?
    )?
    (?:
        (?:[-_\.]?(?P<post_l>post|rev|r)[-_\.]?(?P<post_n>\d+))
        |
        (?:-(?P<post_n1>\d+))
    )?
    (?:
        [-_\.]?
        (?P<dev_l>dev)
        [-_\.]?
        (?P<dev_n>\d+)?
    )?
    (?:\+(?P<local>[a-z0-9]+(?:[-_\.][a-z0-9]+)*))?
    $
    """,
    re.VERBOSE | re.IGNORECASE,
)


def _numeric_release_key(value: str) -> tuple[int, ...]:
    parts: list[int] = []
    for segment in value.split("."):
        numeric = ""
        for ch in segment:
            if ch.isdigit():
                numeric += ch
            else:
                break
        parts.append(int(numeric) if numeric else 0)
    return tuple(parts) or (0,)


VersionKey = tuple[int, tuple[int, ...], tuple[int, ...], int, tuple[int, ...]]


def parse_version(value: str) -> VersionKey:
    """Return a comparable PEP 440 sort key for *value*."""
    match = _PEP440_RE.match(value.strip())
    if match is None:
        # Unknown shape: keep previous numeric-only behaviour.
        numeric = _numeric_release_key(value)
        return (0, numeric + (0,) * max(0, 8 - len(numeric)), (1,), -1, (1,))
    epoch = int(match.group("epoch") or 0)
    release_parts = tuple(int(part) for part in match.group("release").split("."))
    # Pad so 1.0 and 1.0.0 compare equal under tuple ordering.
    release = release_parts + (0,) * max(0, 8 - len(release_parts))
    pre_l = match.group("pre_l")
    if pre_l:
        pre_key: tuple[int, ...] = (
            0,
            _PRE_RANK[pre_l.lower()],
            int(match.group("pre_n") or 0),
        )
    elif match.group("dev_l"):
        # Bare .devN sorts before a/b/rc of the same release.
        pre_key = (-1,)
    else:
        pre_key = (1,)
    post_raw = match.group("post_n") or match.group("post_n1")
    post_key = int(post_raw) if post_raw is not None else -1
    if match.group("dev_l"):
        dev_key: tuple[int, ...] = (0, int(match.group("dev_n") or 0))
    else:
        dev_key = (1,)
    return (epoch, release, pre_key, post_key, dev_key)


def is_prerelease(value: str) -> bool:
    """True when *value* is a PEP 440 pre-release (a/b/rc/dev)."""
    match = _PEP440_RE.match(value.strip())
    if match is None:
        return False
    return match.group("pre_l") is not None or match.group("dev_l") is not None


def is_newer(remote: str, local: str) -> bool:
    return parse_version(remote) > parse_version(local)


def validate_upgrade_target(version: str, local_ver: str) -> None:
    """Reject reinstalls/downgrades before any installer changes the environment."""
    if not is_newer(version, local_ver):
        raise OctopError(
            ErrorCode.UPDATE_TARGET_NOT_NEWER,
            tr("errors.UPDATE_TARGET_NOT_NEWER", "en", target=version, current=local_ver),
            details={"target": version, "current": local_ver},
        )


def get_editable_path() -> str | None:
    try:
        import importlib.metadata as meta

        dist = meta.distribution(_PACKAGE_NAME)
        direct_url = dist.read_text("direct_url.json")
        if direct_url:
            info = json.loads(direct_url)
            if info.get("dir_info", {}).get("editable", False):
                return info.get("url", "").replace("file://", "") or None
    except Exception:
        pass
    return None


def has_pip(python_exe: str) -> bool:
    try:
        result = subprocess.run(
            [python_exe, "-m", "pip", "--version"],
            capture_output=True,
            text=True,
            check=False,
        )
        return result.returncode == 0
    except Exception:
        return False


def find_pip_in_venv(python_exe: str) -> str | None:
    bin_dir = os.path.dirname(os.path.abspath(python_exe))
    for name in ("pip", "pip3"):
        candidate = os.path.join(bin_dir, name)
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def append_prerelease_flags(
    cmd: list[str],
    installer: str,
    *,
    allow_prerelease: bool,
) -> None:
    if not allow_prerelease:
        return
    if installer == "uv":
        cmd.extend(["--prerelease", "allow"])
    else:
        cmd.append("--pre")


def build_upgrade_command(
    installer: str,
    venv_python: str,
    release: ProjectRelease,
    *,
    target: Path | None = None,
) -> list[str] | None:
    target_args = ["--target", str(target)] if target is not None else []
    if installer == "uv":
        cmd = [
            find_uv_executable(),
            "pip",
            "install",
            "--python",
            venv_python,
            *target_args,
            "--upgrade-package",
            _PACKAGE_NAME,
        ]
        append_prerelease_flags(cmd, installer, allow_prerelease=release.prerelease)
        cmd.append(release.wheel_url)
        return cmd

    upgrade_flags = ["--upgrade", "--upgrade-strategy", "only-if-needed"]
    if has_pip(venv_python):
        cmd = [venv_python, "-m", "pip", "install", *upgrade_flags, *target_args]
    else:
        venv_pip = find_pip_in_venv(venv_python)
        if venv_pip:
            cmd = [venv_pip, "install", *upgrade_flags, *target_args]
        else:
            standalone = shutil.which("pip3") or shutil.which("pip")
            if not standalone:
                return None
            cmd = [standalone, "install", *upgrade_flags, *target_args]
    append_prerelease_flags(cmd, installer, allow_prerelease=release.prerelease)
    cmd.append(release.wheel_url)
    return cmd


def _is_windows() -> bool:
    return os.name == "nt"


def stash_console_scripts(python_exe: str) -> list[tuple[Path, Path]]:
    """Rename the ``octop`` launchers next to *python_exe* out of the way.

    Windows refuses to delete or overwrite the executable backing a running
    process (``os error 32``), which makes pip and uv fail while rewriting
    ``Scripts/octop.exe`` during ``octop update``. Renaming the file is still
    permitted, so the installer gets a free path and the running process keeps
    its handle. Returns the ``(original, stash)`` pairs that were moved.
    """
    if not _is_windows():
        return []
    script_dir = Path(python_exe).parent
    _purge_stale_stashes(script_dir)
    moved: list[tuple[Path, Path]] = []
    for script in sorted(script_dir.glob(f"{_PACKAGE_NAME}*.exe")):
        stash = script.with_name(script.name + _STASH_SUFFIX)
        try:
            script.replace(stash)
        except OSError as exc:
            logger.warning("could not move %s aside: %s", script, exc)
            continue
        moved.append((script, stash))
    return moved


def restore_console_scripts(moved: list[tuple[Path, Path]]) -> None:
    """Put stashed launchers back after a failed upgrade."""
    for original, stash in moved:
        if original.exists() or not stash.exists():
            continue
        try:
            stash.replace(original)
        except OSError as exc:
            logger.warning("could not restore %s: %s", original, exc)


def discard_console_script_stashes(moved: list[tuple[Path, Path]]) -> None:
    """Drop stashes after a successful upgrade, ignoring still-locked files."""
    for _original, stash in moved:
        _unlink_quietly(stash)


def _purge_stale_stashes(script_dir: Path) -> None:
    for stale in script_dir.glob(f"*{_STASH_SUFFIX}"):
        _unlink_quietly(stale)


def _unlink_quietly(path: Path) -> None:
    try:
        path.unlink()
    except FileNotFoundError:
        pass
    except OSError as exc:
        # Still held by the running process — the next upgrade purges it.
        logger.debug("could not remove %s: %s", path, exc)


def get_installed_version(python_exe: str) -> str | None:
    try:
        result = subprocess.run(
            [
                python_exe,
                "-c",
                f"from importlib.metadata import version; print(version({_PACKAGE_NAME!r}))",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode == 0:
            return result.stdout.strip() or None
    except Exception:
        pass
    return None


def get_version_in_dir(python_exe: str, target: str, *, check_cli: bool = False) -> str | None:
    """Read the loaded target version, optionally exercising its CLI entry point."""
    try:
        code = (
            "import json, site, sys; from pathlib import Path; "
            "target = Path(sys.argv[1]).resolve(); "
            "sys.path.insert(0, str(target)); site.addsitedir(str(target)); "
            "import octop; "
            "actual = octop.__version__ if "
            "Path(octop.__file__).resolve().is_relative_to(target) else None\n"
            "if actual is not None and sys.argv[2] == '1':\n"
            " import contextlib, io, runpy\n"
            " sys.argv = ['octop', '--version']\n"
            " with contextlib.redirect_stdout(io.StringIO()):\n"
            "  try:\n"
            "   runpy.run_module('octop', run_name='__main__', alter_sys=True)\n"
            "  except SystemExit as exc:\n"
            "   if exc.code not in (None, 0): raise\n"
            f"print('\\n{_PROBE_PREFIX}' + json.dumps(actual))"
        )
        result = subprocess.run(
            [python_exe, "-B", "-c", code, target, "1" if check_cli else "0"],
            capture_output=True,
            text=True,
            check=False,
            timeout=_PROBE_TIMEOUT_S,
        )
        if result.returncode == 0:
            payloads = [
                line.removeprefix(_PROBE_PREFIX)
                for line in result.stdout.splitlines()
                if line.startswith(_PROBE_PREFIX)
            ]
            if len(payloads) != 1:
                return None
            loaded_version = json.loads(payloads[0])
            return loaded_version if isinstance(loaded_version, str) and loaded_version else None
    except Exception:
        pass
    return None


def _target_dependencies_satisfied(
    target: Path, wheel: Path, *, version: str | None = None
) -> bool:
    """Check a downloaded wheel's dependency closure before modifying the target."""
    try:
        from importlib.metadata import Distribution, distributions

        from packaging.requirements import Requirement
        from packaging.specifiers import SpecifierSet
        from packaging.utils import canonicalize_name
        from packaging.version import Version

        with zipfile.ZipFile(wheel) as archive:
            records = [name for name in archive.namelist() if name.endswith(".dist-info/METADATA")]
            if len(records) != 1:
                return False
            release = BytesParser().parsebytes(archive.read(records[0]))
        if (
            len(release.get_all("Name", [])) != 1
            or len(release.get_all("Version", [])) != 1
            or canonicalize_name(release.get("Name", "")) != _PACKAGE_NAME
        ):
            return False
        actual_version = Version(release.get("Version", ""))
        if version is not None and actual_version != Version(version):
            return False

        installed: dict[str, list[Distribution]] = {}
        for dist in distributions(path=[str(target)]):
            name = canonicalize_name(dist.metadata.get("Name", ""))
            installed.setdefault(name, []).append(dist)
        seen: set[tuple[str, frozenset[str]]] = set()

        def satisfied(
            name: str,
            requirements: list[str],
            python_required: str | None,
            extras: frozenset[str],
        ) -> bool:
            key = (name, extras)
            if key in seen:
                return True
            seen.add(key)
            # The portable path uses sys.executable, so this is the target's Python.
            if python_required and not SpecifierSet(python_required).contains(
                ".".join(map(str, sys.version_info[:3])), prereleases=True
            ):
                return False
            for raw in requirements:
                requirement = Requirement(raw)
                if requirement.marker and not any(
                    requirement.marker.evaluate({"extra": extra}) for extra in {"", *extras}
                ):
                    continue
                candidates = installed.get(canonicalize_name(requirement.name), [])
                # Ambiguous metadata or direct URLs cannot establish a safe fast path.
                if requirement.url or len(candidates) != 1:
                    return False
                dependency = candidates[0]
                if not requirement.specifier.contains(dependency.version, prereleases=True):
                    return False
                if not satisfied(
                    canonicalize_name(requirement.name),
                    dependency.requires or [],
                    dependency.metadata.get("Requires-Python"),
                    frozenset(requirement.extras),
                ):
                    return False
            return True

        return satisfied(
            _PACKAGE_NAME,
            release.get_all("Requires-Dist", []),
            release.get("Requires-Python"),
            frozenset(),
        )
    except Exception:
        # Missing packaging, malformed metadata, or unreadable records require resolution.
        return False


def _run_install_cmd(
    cmd: list[str],
    *,
    verbose: bool,
    timeout: float,
) -> tuple[int | None, str]:
    logger.debug("running installer: %s", " ".join(cmd))
    try:
        # NOCA:DangerousSubprocessUseAudit(argv list with shell=False; the app wheel URL is fixed to Oteam Releases)
        result = subprocess.run(
            cmd,
            check=False,
            capture_output=not verbose,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return None, f"timed out after {int(timeout)}s"
    if result.returncode == 0:
        return 0, ""
    snippet = (result.stderr or result.stdout or "")[:300]
    return result.returncode, snippet


def run_upgrade(
    release: ProjectRelease,
    *,
    verbose: bool = False,
    locale: str = DEFAULT_LOCALE,
) -> UpgradeResult:
    if desktop_shell_enabled():
        return UpgradeResult(success=False, error="updates are managed by the desktop shell")
    local_version = get_local_version()
    try:
        validate_upgrade_target(release.version, local_version)
    except OctopError as exc:
        return UpgradeResult(success=False, error=exc.localized_message(locale))
    # Keep the running updater's translations after its package is replaced.
    lookup("update.completed", locale)

    fpk_site = os.environ.get("OCTOP_FPK_SITE_PACKAGES", "").strip()
    target = Path(fpk_site) if fpk_site else green_packages_dir()
    if fpk_site and not Path(fpk_site).is_dir():
        return UpgradeResult(
            success=False,
            error=tr("update.fpk_target_missing", locale, path=fpk_site),
        )
    python = sys.executable if fpk_site else resolve_venv_python()
    # Windows locks a running octop.exe against replacement. The launcher can
    # be renamed until the installer has written and verified the new one.
    stashed = [] if fpk_site else stash_console_scripts(python)
    try:
        result = _run_managed_upgrade(
            release,
            python,
            local_version,
            target=target,
            fpk=bool(fpk_site),
            verbose=verbose,
            locale=locale,
        )
    except BaseException:
        restore_console_scripts(stashed)
        raise
    if result.success:
        discard_console_script_stashes(stashed)
        if fpk_site:
            result.message = tr("update.fpk_completed", locale, version=result.installed_version)
    else:
        restore_console_scripts(stashed)
    return result


def _run_managed_upgrade(
    release: ProjectRelease,
    python: str,
    local_version: str,
    *,
    target: Path | None,
    fpk: bool,
    verbose: bool,
    locale: str,
) -> UpgradeResult:
    installer = detect_installer()
    cmd = build_upgrade_command(installer, python, release, target=target)
    if cmd is None:
        return UpgradeResult(success=False, error="pip is not available for the Oteam environment.")

    def install_and_verify(command: list[str], timeout: float) -> UpgradeResult:
        rc, error = _run_install_cmd(command, verbose=verbose, timeout=timeout)
        if rc != 0:
            return UpgradeResult(success=False, error=error or f"installer exited with status {rc}")
        return _verify_upgrade(
            local_version, python, version=release.version, locale=locale, target=target
        )

    if installer != "pip" or target is None or fpk:
        timeout = _TARGET_INSTALL_TIMEOUT_S if fpk else _INSTALL_TIMEOUT_S
        return install_and_verify(cmd, timeout)

    # Portable pip installs can reuse their bundled dependencies when the
    # wheel's full dependency closure is already satisfied.
    pip_cmd = cmd[: cmd.index("install")]
    with tempfile.TemporaryDirectory(prefix="oteam-upgrade-") as download_dir:
        download_cmd = [
            *pip_cmd,
            "download",
            "--no-deps",
            "--only-binary=:all:",
            "--dest",
            download_dir,
            release.wheel_url,
        ]
        rc, error = _run_install_cmd(download_cmd, verbose=verbose, timeout=_INSTALL_TIMEOUT_S)
        if rc != 0:
            return UpgradeResult(success=False, error=error or f"wheel download failed ({rc})")
        wheels = list(Path(download_dir).glob("*.whl"))
        if len(wheels) != 1:
            return UpgradeResult(
                success=False, error="Oteam wheel download did not produce a wheel"
            )
        wheel = wheels[0]
        if _target_dependencies_satisfied(target, wheel, version=release.version):
            result = install_and_verify(
                [
                    *pip_cmd,
                    "install",
                    "--no-index",
                    "--no-deps",
                    "--upgrade",
                    "--target",
                    str(target),
                    str(wheel),
                ],
                _INSTALL_TIMEOUT_S,
            )
            if result.success:
                return result
        return install_and_verify([*cmd[:-1], str(wheel)], _TARGET_INSTALL_TIMEOUT_S)


def _verify_upgrade(
    local_ver: str,
    venv_python: str,
    *,
    version: str,
    locale: str,
    target: Path | None,
) -> UpgradeResult:
    actual_ver: str | None = None
    for attempt in range(3):
        actual_ver = (
            get_version_in_dir(venv_python, str(target), check_cli=True)
            if target is not None
            else get_installed_version(venv_python)
        )
        if (
            actual_ver
            and is_newer(actual_ver, local_ver)
            and parse_version(actual_ver) == parse_version(version)
        ):
            return UpgradeResult(
                success=True,
                message=tr("update.completed", locale, version=actual_ver),
                installed_version=actual_ver,
            )
        if attempt < 2:
            time.sleep(0.5)

    if actual_ver is None:
        error = tr("update.version_unavailable", locale)
    elif parse_version(actual_ver) != parse_version(version):
        error = tr("update.version_mismatch", locale, actual=actual_ver, expected=version)
    else:
        error = tr("update.version_not_newer", locale, actual=actual_ver, previous=local_ver)
    return UpgradeResult(
        success=False,
        error=error,
        installed_version=actual_ver,
    )
