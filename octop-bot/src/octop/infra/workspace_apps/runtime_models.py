"""Validated, bounded inputs for the internal app bridge."""

import json
from datetime import date
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    Field,
    JsonValue,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)

from octop.infra.utils.ssrf_guard import is_private_or_local_host, validate_https_url
from octop.infra.workspace_apps.models import AppInput, SubmissionId

TableName = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
RecordId = Annotated[str, StringConstraints(pattern=r"^[0-9a-z]{26}$")]
Revision = Annotated[int, Field(ge=0, le=2147483646, strict=True)]
MemberAccess = Literal["none", "read", "write"]
Account = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
MAX_ROWS = 1000
MAX_TOTAL = 5000


class BoardBlock(AppInput):
    type: Literal["Heading", "Note", "Summary", "Records", "Source", "Events"]
    text: str = Field(max_length=500)


class BoardDefinition(AppInput):
    table: TableName
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    blocks: list[BoardBlock] = Field(min_length=1, max_length=20)

    @field_validator("table")
    @classmethod
    def editable_table(cls, value: str) -> str:
        if value in ("source", "events"):
            raise ValueError("reserved table")
        return value


class AppPolicy(AppInput):
    members: MemberAccess = "read"
    readers: list[int] = Field(default_factory=list)
    writers: list[int] = Field(default_factory=list)
    agent: bool = False
    ingest: bool = False
    source: bool = False

    def role(self, user_id: int) -> MemberAccess:
        if user_id in self.writers:
            return "write"
        if user_id in self.readers:
            return "read"
        return self.members


class AppAccess(AppInput):
    revision: Revision
    members: MemberAccess = "read"
    readers: list[Account] = Field(default_factory=list, max_length=100)
    writers: list[Account] = Field(default_factory=list, max_length=100)
    agent: bool = False
    ingest: bool = False
    url: str = Field(default="", max_length=1024)
    interval_minutes: Literal[0, 10, 30, 60, 360, 1440] = 0

    @field_validator("url")
    @classmethod
    def approved_url(cls, value: str) -> str:
        if value:
            parsed = urlsplit(value)
            if (
                is_private_or_local_host(parsed.hostname or "")
                or parsed.username is not None
                or parsed.query
                or parsed.fragment
                or parsed.port not in (None, 443)
                or not value.isascii()
                or "\\" in value
                or any(ord(c) <= 32 or ord(c) == 127 for c in value)
            ):
                raise ValueError("invalid endpoint")
            validate_https_url(value)
        return value


class ConfigureAppAccess(AppAccess):
    # Omitted keeps the credential for an unchanged endpoint. Empty revokes it.
    token: SecretStr | None = None


class AppAccessInfo(AppAccess):
    has_token: bool = False
    token_unavailable: bool = False
    last_run: int = 0
    last_status: str = ""


def record_json(data: dict[str, JsonValue]) -> str:
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if not data or len(raw.encode("utf-8")) > 8192 or "\\u0000" in raw:
        raise ValueError("invalid record")
    return raw


class RecordData(AppInput):
    data: dict[str, JsonValue]

    @field_validator("data")
    @classmethod
    def check_data(cls, data: dict[str, JsonValue]) -> dict[str, JsonValue]:
        record_json(data)
        return data


class RecordRef(AppInput):
    id: RecordId
    revision: Revision = Field(gt=0)


class AppRecordView(RecordRef, RecordData):
    updated_at: int


class ListRecords(AppInput):
    op: Literal["list"]
    table: TableName
    after: RecordId | None = None
    limit: int = Field(default=100, ge=1, le=100)


class CheckApp(AppInput):
    op: Literal["check"]


BoardStamp = Annotated[str, StringConstraints(pattern=r"^([0-9a-f]{64})?$")]


class BoardChanges(AppInput):
    op: Literal["changes"]
    table: TableName
    known: dict[TableName, BoardStamp] | None = Field(default=None, max_length=3)

    @model_validator(mode="after")
    def board_tables(self) -> Self:
        if self.known is not None and (
            self.table not in self.known or self.known.keys() - {self.table, "source", "events"}
        ):
            raise ValueError("invalid board tables")
        return self


class BoardSyncInfo(AppInput):
    status: str
    last_run: int


class BoardChangeInfo(AppInput):
    checked_at: int
    stamps: dict[str, str] = Field(default_factory=dict)
    sync: BoardSyncInfo | None = None
    tables: dict[str, list[AppRecordView]] | None = None


class BoardEntry(AppInput):
    title: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=140, pattern=r"^[^\x00\r\n\t]+$"
        ),
    ]
    owner: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=80, pattern=r"^[^\x00\r\n\t]*$")
    ] = ""
    due: str = Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    done: bool = Field(default=False, strict=True)

    @field_validator("due")
    @classmethod
    def valid_date(cls, value: str) -> str:
        return date.fromisoformat(value).isoformat()


class ImportBoardEntries(AppInput):
    op: Literal["import"]
    table: TableName
    stamp: BoardStamp
    feed_stamps: dict[Literal["source", "events"], BoardStamp] = Field(default_factory=dict)
    records: list[BoardEntry] = Field(min_length=1, max_length=200)


class InsertRecord(RecordData):
    op: Literal["insert"]
    table: TableName
    feed_stamp: BoardStamp | None = None
    request_id: SubmissionId | None = None
    recover_only: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def validate_recovery(self) -> Self:
        if self.recover_only and not self.request_id:
            raise ValueError("request_id required for recovery")
        return self


class UpdateRecord(RecordRef, RecordData):
    op: Literal["update"]
    table: TableName


class DeleteRecord(RecordRef):
    op: Literal["delete"]
    table: TableName


class SummarizeRecords(AppInput):
    op: Literal["summary"]
    table: TableName
    field: str = Field(min_length=1, max_length=100)


class AppRuntimeRequest(AppInput):
    version: Revision
    action: (
        BoardChanges
        | CheckApp
        | ImportBoardEntries
        | ListRecords
        | InsertRecord
        | UpdateRecord
        | DeleteRecord
        | SummarizeRecords
    ) = Field(discriminator="op")


class AppRuntimeResult(AppInput):
    writable: bool
    agent: bool
    rows: list[AppRecordView] = Field(default_factory=list)
    cursor: str | None = None
    summary: dict[str, float] | None = None
    changes: BoardChangeInfo | None = None


class AppIngest(RecordData):
    version: Revision = Field(gt=0)


class AppLiveRequest(AppInput):
    version: Revision = Field(gt=0)


class AppAsk(AppLiveRequest):
    agent_id: str = Field(min_length=1, max_length=128)
    prompt: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=4000, pattern=r"^[^\x00]+$"
        ),
    ]


class AppExpert(AppInput):
    id: str
    name: str


class AppAnswer(AppInput):
    text: str
