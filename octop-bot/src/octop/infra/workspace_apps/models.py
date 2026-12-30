"""Wire contracts for workspace apps."""

import json
from typing import Annotated, Literal, Never

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

Audience = Literal["internal", "external"]
Template = Literal[
    "blank", "release", "radar", "revenue", "tracker", "showcase", "feedback", "events"
]
AppId = Annotated[str, StringConstraints(pattern=r"^app_[0-9a-z]{26}$")]
SubmissionId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
PageSource = Annotated[str, StringConstraints(min_length=1, max_length=1024 * 1024)]
PlainText = Annotated[str, StringConstraints(pattern=r"^[^\x00]*$")]


class AppInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateWorkspaceApp(AppInput):
    title: Annotated[
        PlainText, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
    ]
    brief: Annotated[
        PlainText, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)
    ]
    audience: Audience
    template: Template
    html: PageSource

    @model_validator(mode="after")
    def validate_template(self) -> "CreateWorkspaceApp":
        external = self.template in ("showcase", "feedback", "events")
        if self.template != "blank" and external != (self.audience == "external"):
            raise ValueError("template and audience do not match")
        return self


class WorkspaceAppSummary(BaseModel):
    id: str
    title: str
    brief: str | None
    author: str
    audience: Audience
    template: Template
    mine: bool
    workspace_id: str | None
    file: str | None
    version: int
    pending_version: int
    paused: bool
    created_at: int
    updated_at: int


class WorkspaceAppSettings(AppInput):
    who_creates: Literal["members", "admins"] = "members"
    defaults: list[AppId] = Field(default_factory=list, max_length=100)


class WorkspaceAppPins(AppInput):
    pins: list[AppId] | None = Field(max_length=100)


class WorkspaceAppCatalog(BaseModel):
    apps: list[WorkspaceAppSummary]
    timezone: str
    admin: bool
    can_create: bool
    pins: list[str]
    customized: bool
    settings: WorkspaceAppSettings


class WorkspaceAppPage(BaseModel):
    title: str
    html: str
    version: int
    template: Template


class SaveAppDraft(AppInput):
    html: PageSource
    expected: PageSource | None = Field(
        description="Current source, or explicit null to recover a missing draft without overwriting a file."
    )


class AppReviewAction(AppInput):
    action: Literal["submit", "approve", "return", "withdraw", "pause", "resume"]
    version: int = Field(ge=0)
    policy_revision: int | None = Field(default=None, ge=0, le=2147483646, strict=True)
    expected: PageSource | None = None
    note: PlainText = Field(default="", max_length=500)


class WorkspaceAppVersion(BaseModel):
    version: int
    decision: Literal["pending", "approved", "returned", "withdrawn"]
    note: str
    created_at: int


def _invalid_json_number(value: str) -> Never:
    raise ValueError(f"{value} is not a JSON number")


class WorkspaceAppDocument(AppInput):
    content: str = Field(max_length=65536)

    @field_validator("content")
    @classmethod
    def validate_content(cls, content: str) -> str:
        if len(content.encode("utf-8")) > 65536:
            raise ValueError("JSON data exceeds 64 KiB")
        if content:
            try:
                json.loads(content, parse_constant=_invalid_json_number)
            except RecursionError as exc:
                raise ValueError("JSON data is nested too deeply") from exc
        return content


class SaveAppDocument(WorkspaceAppDocument):
    # The host binds a running release. Drafts and older clients omit this.
    version: int | None = Field(default=None, gt=0, strict=True)
    # Missing on legacy saves. An empty string means the reader saw no document.
    expected: str | None = Field(default=None, max_length=65536)

    @field_validator("expected")
    @classmethod
    def validate_expected(cls, value: str | None) -> str | None:
        return WorkspaceAppDocument.validate_content(value) if value is not None else None


class WorkspaceAppEventInput(AppInput):
    request_id: SubmissionId | None = None
    version: int | None = Field(default=None, gt=0, strict=True)
    message: Annotated[
        PlainText, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)
    ]


class WorkspaceAppEventState(AppInput):
    resolved: bool


class WorkspaceAppEvent(WorkspaceAppEventState):
    id: str
    message: str
    created_at: int


class WorkspaceAppReceipt(BaseModel):
    ok: bool = True
