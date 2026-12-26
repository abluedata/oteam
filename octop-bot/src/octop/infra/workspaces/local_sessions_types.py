"""Wire types shared by the workspace session index and live turn streams."""

from typing import Literal

from pydantic import BaseModel, Field

from octop.infra.workspaces.local_sessions_images import MAX_IMAGES, LocalSessionImage

LocalSessionProvider = Literal["oteam", "codex", "claude_code", "antigravity", "pi"]
ExternalSessionProvider = Literal["codex", "claude_code", "antigravity", "pi"]
LocalSessionStatus = Literal["running", "idle", "stopped"]
HANDOFF_OPEN = "[oteam session handoff context]"
HANDOFF_CLOSE = "[/oteam session handoff context]"
PROVIDER_LABELS: dict[LocalSessionProvider, str] = {
    "antigravity": "Antigravity",
    "codex": "Codex",
    "claude_code": "Claude Code",
    "pi": "Pi",
    "oteam": "Oteam",
}
BINARIES = {"antigravity": "agy", "codex": "codex", "claude_code": "claude", "pi": "pi"}


class LocalSessionEngineInfo(BaseModel):
    provider: LocalSessionProvider
    label: str
    available: bool
    can_create: bool
    can_resume: bool
    default_model: str = ""
    models: list[str] = Field(default_factory=list)
    efforts: list[str] = Field(default_factory=list)


class LocalSessionSummary(BaseModel):
    session_key: str
    pending_session_key: str | None = None
    provider: LocalSessionProvider
    provider_label: str
    native_id: str
    agent_id: str | None = None
    thread_id: str | None = None
    workspace_id: str
    workspace_name: str
    workspace_path: str
    cwd: str
    branch: str | None = None
    title: str
    preview: str = ""
    model: str = ""
    effort: str = ""
    status: LocalSessionStatus = "idle"
    is_turn_active: bool = False
    live_draft_preview: str = ""
    updated_at: int | None = None
    can_resume: bool = True
    can_cancel: bool = False


class LocalSessionWorkspaceGroup(BaseModel):
    workspace_id: str
    workspace_name: str
    workspace_path: str
    branch: str | None = None
    is_registered: bool = True
    can_write: bool = False
    is_worktree: bool = False
    parent_workspace_id: str | None = None
    running_count: int = 0
    session_count: int = 0
    sessions: list[LocalSessionSummary] = Field(default_factory=list)


class LocalSessionsOverview(BaseModel):
    initialized: bool = True
    selected_providers: list[LocalSessionProvider] = Field(default_factory=list)
    selected_workspace_ids: list[str] = Field(default_factory=list)
    recent: list[LocalSessionSummary]
    workspaces: list[LocalSessionWorkspaceGroup]
    engines: list[LocalSessionEngineInfo]
    total_sessions: int
    running_sessions: int


class LocalSessionInitProviderOption(BaseModel):
    provider: LocalSessionProvider
    label: str
    available: bool
    session_count: int = 0


class LocalSessionInitWorkspaceOption(BaseModel):
    workspace_id: str
    workspace_name: str
    workspace_path: str
    branch: str | None = None
    is_registered: bool = True
    is_worktree: bool = False
    parent_workspace_id: str | None = None
    session_count: int = 0
    providers: list[LocalSessionProvider] = Field(default_factory=list)


class LocalSessionInitOptions(BaseModel):
    initialized: bool = False
    selected_providers: list[LocalSessionProvider] = Field(default_factory=list)
    selected_workspace_ids: list[str] = Field(default_factory=list)
    providers: list[LocalSessionInitProviderOption] = Field(default_factory=list)
    workspaces: list[LocalSessionInitWorkspaceOption] = Field(default_factory=list)


class SaveLocalSessionInitRequest(BaseModel):
    providers: list[LocalSessionProvider] = Field(default_factory=list)
    workspace_ids: list[str] = Field(default_factory=list)
    reset: bool = False


class LocalSessionInitState(BaseModel):
    # Browsing alone does not authorize unattended execution or Pi edits.
    visible_only_ids: list[str] = Field(default_factory=list, exclude=True)
    initialized: bool = False
    selected_providers: list[LocalSessionProvider] = Field(default_factory=list)
    selected_workspace_ids: list[str] = Field(default_factory=list)


class LocalSessionActivity(BaseModel):
    tool_name: str = ""
    id: str
    kind: Literal["text", "thinking", "tool"]
    text: str = ""
    title: str = ""
    category: Literal["command", "file", "web", "tool"] = "tool"
    status: Literal["running", "completed", "failed", "unknown"] = "unknown"
    input: str = ""
    output: str = ""
    files: list[str] = Field(default_factory=list)
    additions: int = 0
    deletions: int = 0


class LocalSessionMessage(BaseModel):
    message_id: str
    role: Literal["user", "assistant", "system"]
    content: str
    provider: LocalSessionProvider | None = None
    activities: list[LocalSessionActivity] = Field(default_factory=list)
    thinking: str = ""
    tool_summary: str = ""
    model: str = ""
    effort: str = ""
    created_at: int | None = None
    duration_ms: int | None = None
    context_tokens: int | None = None
    context_window: int | None = None
    cumulative_tokens: int | None = None
    step_count: int = 0
    command_count: int = 0
    tool_count: int = 0


class LocalSessionDetail(BaseModel):
    session: LocalSessionSummary
    messages: list[LocalSessionMessage]
    has_more: bool = False


class CreateLocalSessionRequest(BaseModel):
    provider: LocalSessionProvider
    workspace_id: str
    workspace_path: str | None = None
    prompt: str
    images: list[LocalSessionImage] = Field(default_factory=list, max_length=MAX_IMAGES)
    model: str | None = None
    effort: str | None = None


class SendLocalSessionRequest(BaseModel):
    session_key: str
    provider: LocalSessionProvider | None = None
    prompt: str
    images: list[LocalSessionImage] = Field(default_factory=list, max_length=MAX_IMAGES)
    model: str | None = None
    effort: str | None = None


class CancelLocalSessionRequest(BaseModel):
    session_key: str


class LocalSessionTurnAccepted(BaseModel):
    session_key: str
    turn_id: str
    session: LocalSessionSummary
