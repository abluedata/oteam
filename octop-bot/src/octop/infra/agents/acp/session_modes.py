"""Session modes a managed expert can pin, keyed by the underlying agent.

These are the mode ids each agent documents for ``session/set_mode``. A live
session still only switches to an id that agent actually advertises.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

# Same markers as octop-harness ``is_unattended_mode``. Kept here so this
# package does not import a harness module newer than the pinned release.
_UNATTENDED_MARKERS = (
    "yolo",
    "bypass",
    "full-access",
    "fullaccess",
    "auto-accept",
    "autoaccept",
    "unrestricted",
    "danger",
)


def is_unattended_mode(value: object) -> bool:
    """True when a session mode id means the agent should run without asking."""
    folded = str(value or "").lower()
    return any(marker in folded for marker in _UNATTENDED_MARKERS)


# ``ask`` and ``craft`` are Octop's own conversation modes. ``plan`` is also an
# ACP mode id (CodeBuddy, OpenCode), so a stored ``plan`` is kept.
_NATIVE = frozenset({"ask", "craft"})


@dataclass(frozen=True)
class AcpSessionMode:
    id: str
    name_zh: str
    name_en: str
    hint_zh: str
    hint_en: str

    def to_dict(self) -> dict[str, str]:
        return asdict(self)


def _mode(mode_id: str, name_zh: str, name_en: str, hint_zh: str, hint_en: str) -> AcpSessionMode:
    return AcpSessionMode(mode_id, name_zh, name_en, hint_zh, hint_en)


_CODEBUDDY = (
    _mode(
        "default",
        "默认",
        "Default",
        "危险操作需要确认。",
        "Asks before dangerous actions.",
    ),
    _mode(
        "acceptEdits",
        "接受编辑",
        "Accept edits",
        "信任目录里的改文件不再询问。",
        "Auto-approves file edits in trusted directories.",
    ),
    _mode(
        "plan",
        "规划",
        "Plan",
        "先规划，基本只读。",
        "Plan first. Mostly read-only.",
    ),
    _mode(
        "auto",
        "自动",
        "Auto",
        "安全操作自动通过，有风险的仍会询问。",
        "Approves safe actions automatically. Risky ones still ask.",
    ),
    _mode(
        "bypassPermissions",
        "YOLO",
        "YOLO",
        "跳过大部分审批，包括改文件和运行命令。",
        "Skips most approvals, including file edits and commands.",
    ),
)

_CATALOG: dict[str, tuple[AcpSessionMode, ...]] = {
    "codebuddy": _CODEBUDDY,
    "claude_code": _CODEBUDDY,
    "opencode": (
        _mode(
            "build",
            "构建",
            "Build",
            "默认可改代码。敏感操作仍可能询问。",
            "Default coding agent. Sensitive actions may still ask.",
        ),
        _mode(
            "plan",
            "规划",
            "Plan",
            "分析为主，少改项目文件。",
            "Explore and plan, with few project edits.",
        ),
    ),
    "kimi_code": (
        _mode(
            "default",
            "默认",
            "Default",
            "按 Kimi 自己的规则确认操作。",
            "Kimi asks under its own rules.",
        ),
        _mode(
            "yolo",
            "YOLO",
            "YOLO",
            "不再弹出审批。",
            "Runs without approval prompts.",
        ),
    ),
    # Ids from ``@agentclientprotocol/codex-acp``, the adapter Octop launches.
    "codex": (
        _mode(
            "read-only",
            "先询问",
            "Ask first",
            "改文件或联网前先询问。",
            "Asks before editing files or using the network.",
        ),
        _mode(
            "workspace-write",
            "工作区可写",
            "Workspace access",
            "可在工作区里改文件，越出工作区或联网前先询问。",
            "Edits workspace files. Asks before leaving the workspace or using the network.",
        ),
        _mode(
            "agent",
            "自动审核",
            "Auto review",
            "可在工作区里改文件，只有可能不安全的操作才询问。",
            "Edits workspace files. Only asks for actions that may be unsafe.",
        ),
        _mode(
            "agent-full-access",
            "完全访问",
            "Full access",
            "关闭沙箱，相当于 YOLO。",
            "Turns the sandbox off. This is the YOLO mode.",
        ),
    ),
    # Ids advertised by ``agy acp`` session/new.
    "antigravity": (
        _mode(
            "plan",
            "规划",
            "Plan",
            "只读分析，不改文件、不执行命令。",
            "Read-only analysis. Does not edit files or run commands.",
        ),
        _mode(
            "default",
            "默认",
            "Default",
            "改文件和运行命令前请求确认。",
            "Asks for confirmation before editing files or running commands.",
        ),
        _mode(
            "auto",
            "自动",
            "Auto",
            "自动放行安全的工作区读写与验证。",
            "Auto-approves safe workspace reads, edits, and checks.",
        ),
    ),
    # Ids advertised by ``qwen --acp`` session/new.
    "qwen_code": (
        _mode(
            "plan",
            "规划",
            "Plan",
            "只分析，不改文件、不执行命令。",
            "Analyze only. No file edits or commands.",
        ),
        _mode(
            "default",
            "默认",
            "Default",
            "改文件和运行命令需要确认。",
            "Asks before file edits and shell commands.",
        ),
        _mode(
            "auto-edit",
            "自动编辑",
            "Auto edit",
            "自动批准文件修改。",
            "Automatically approves file edits.",
        ),
        _mode(
            "auto",
            "自动",
            "Auto",
            "安全操作自动通过，有风险的仍会询问。",
            "Approves safe actions automatically. Risky ones still ask.",
        ),
        _mode(
            "yolo",
            "YOLO",
            "YOLO",
            "跳过全部审批。",
            "Skips all approval prompts.",
        ),
    ),
}


# Mode ids saved while Octop launched the older Codex adapter.
_CODEX_RENAMED_MODES = {"auto": "agent", "full-access": "agent-full-access"}


def current_mode_id(runner: object, mode_id: str) -> str:
    """The id this agent uses today for a mode saved under an older one."""
    return _CODEX_RENAMED_MODES.get(mode_id, mode_id) if runner == "codex" else mode_id


def normalize_pinned_mode(config: dict[str, Any]) -> dict[str, Any]:
    """Expose old Codex pins using the same ids as the mode picker and runtime."""
    mode = config.get("managed_session_mode")
    runner = config.get("managed_runner")
    if isinstance(mode, str) and isinstance(runner, str):
        config["managed_session_mode"] = current_mode_id(runner.strip(), mode.strip())
    return config


def session_modes(runner: str) -> list[AcpSessionMode]:
    return list(_CATALOG.get((runner or "").strip(), ()))


def yolo_session_mode_id(runner: str) -> str:
    for mode in session_modes(runner):
        if is_unattended_mode(mode.id):
            return mode.id
    return ""


def ask_session_mode_id(runner: str) -> str:
    """Mode to pin when the user wants approvals and has not picked a mode.

    An agent otherwise starts in the mode its own settings name. That can be
    full access for Codex, or ``auto`` for Claude Code, which edits files
    without asking.
    """
    if (runner or "").strip() == "codex":
        return "read-only"
    return "default" if any(mode.id == "default" for mode in session_modes(runner)) else ""


def approval_for_session(session_mode: str, permission_mode: str, *, runner: str) -> str:
    """``ask`` or ``yolo`` for this turn.

    An unattended mode id skips approval. When the agent publishes one, every
    other mode asks. Agents with no such mode keep the chat's own setting.
    """
    if is_unattended_mode(session_mode):
        return "yolo"
    if session_mode and yolo_session_mode_id(runner):
        return "ask"
    return "yolo" if permission_mode == "yolo" else "ask"


def resolve_managed_session_mode(
    *,
    explicit: object = None,
    stored: object = None,
    config: dict[str, Any] | None = None,
) -> str:
    """Mode id for this turn.

    Stored ``ask`` and ``craft`` are Octop conversation modes and are ignored.
    ``plan`` is also an ACP mode id, so a stored plan is kept.
    """
    cfg = config if isinstance(config, dict) else {}
    chosen = (
        _acp_mode_id(explicit)
        or _acp_mode_id(stored)
        or _acp_mode_id(cfg.get("managed_session_mode"))
    )
    if chosen:
        return current_mode_id(cfg.get("managed_runner"), chosen)
    if cfg.get("managed_permission_mode") == "yolo":
        runner = cfg.get("managed_runner")
        return yolo_session_mode_id(runner if isinstance(runner, str) else "")
    return ""


def _acp_mode_id(value: object) -> str:
    if not isinstance(value, str):
        return ""
    text = value.strip()
    if not text or text in _NATIVE:
        return ""
    if len(text) > 64 or any(
        ch not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-" for ch in text
    ):
        return ""
    return text
