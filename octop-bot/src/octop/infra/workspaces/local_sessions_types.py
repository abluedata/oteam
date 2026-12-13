"""Wire types shared by the workspace session index and live turn streams."""

from typing import Literal

from pydantic import BaseModel, Field

LocalSessionProvider = Literal["oteam", "codex", "claude_code", "antigravity"]
LocalSessionStatus = Literal["running", "idle", "stopped"]
PROVIDER_LABELS: dict[LocalSessionProvider, str] = {
    "antigravity": "Antigravity",
    "codex": "Codex",
    "claude_code": "Claude Code",
    "oteam": "Oteam",
}
BINARIES = {"antigravity": "agy", "codex": "codex", "claude_code": "claude"}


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
    is_worktree: bool = False
    parent_workspace_id: str | None = None
    running_count: int = 0
    session_count: int = 0
    sessions: list[LocalSessionSummary] = Field(default_factory=list)


class LocalSessionsOverview(BaseModel):
    recent: list[LocalSessionSummary]
    workspaces: list[LocalSessionWorkspaceGroup]
    engines: list[LocalSessionEngineInfo]
    total_sessions: int
    running_sessions: int


class LocalSessionMessage(BaseModel):
    message_id: str
    role: Literal["user", "assistant", "system"]
    content: str
    thinking: str = ""
    tool_summary: str = ""
    model: str = ""
    effort: str = ""
    created_at: int | None = None


class LocalSessionDetail(BaseModel):
    session: LocalSessionSummary
    messages: list[LocalSessionMessage]
    has_more: bool = False


class CreateLocalSessionRequest(BaseModel):
    provider: LocalSessionProvider
    workspace_id: str
    workspace_path: str | None = None
    prompt: str
    model: str | None = None
    effort: str | None = None


class SendLocalSessionRequest(BaseModel):
    session_key: str
    prompt: str
    model: str | None = None
    effort: str | None = None


class CancelLocalSessionRequest(BaseModel):
    session_key: str


class LocalSessionTurnAccepted(BaseModel):
    session_key: str
    turn_id: str
    session: LocalSessionSummary
