"""Unit tests for connector builder and repo."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

import pytest

from octop.config import OctopConfig
from octop.infra.connectors.builder import (
    build_http_mcp_spec,
    mcp_server_name,
    validate_create_credentials,
)
from octop.infra.connectors.catalog import get_catalog_entry
from octop.infra.connectors.gateway.protocol import handle_mcp_request
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.repos.connectors import ConnectorRepo
from octop.infra.utils.ulid import new_ulid


@pytest.fixture
def db(tmp_path: Path) -> SqlitePool:
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    return pool


def test_mcp_server_name_format():
    iid = new_ulid()
    assert mcp_server_name("github", iid) == f"github__{iid}"


def test_build_notion_remote_spec():
    entry = get_catalog_entry("notion")
    assert entry is not None
    assert entry.oauth_issuer == "https://mcp.notion.com"
    assert entry.mcp_url == "https://mcp.notion.com/mcp"
    spec = build_http_mcp_spec(
        entry=entry,
        instance_id="x",
        creds={"access_token": "ntn_xxx"},
        config=OctopConfig(),
    )
    assert spec["url"] == "https://mcp.notion.com/mcp"
    assert spec["headers"]["Authorization"] == "Bearer ntn_xxx"
    assert spec["headers"]["Accept"] == "application/json, text/event-stream"
    assert spec["headers"]["User-Agent"] == "octop-connector/0.1"


def test_mcp_oauth_remote_catalog_helpers():
    from octop.infra.connectors.catalog import (
        get_mcp_oauth_remote,
        is_mcp_oauth_remote,
        mcp_oauth_remote_kinds,
    )
    from octop.infra.connectors.oauth.mcp import resource_for_kind

    notion = get_catalog_entry("notion")
    assert notion is not None
    assert is_mcp_oauth_remote(notion)
    assert mcp_oauth_remote_kinds() == {"notion"}
    assert get_mcp_oauth_remote("notion") is notion
    assert get_mcp_oauth_remote("github") is None
    assert resource_for_kind("notion") is None


def test_mcp_oauth_scopes_prefer_metadata_then_catalog():
    from octop.infra.connectors.oauth.registry import _scopes_for_kind

    assert _scopes_for_kind("notion", {"scopes_supported": ["a", "b"]}) == "a b"
    assert _scopes_for_kind("notion", {}) is None


def test_oauth2_accepts_token_alias_for_access_token():
    payload = validate_create_credentials("notion", {"token": "paste-tok"})
    assert payload == {"access_token": "paste-tok"}


def test_weknora_catalog_and_credentials():
    from octop.infra.connectors.catalog import catalog_entry_to_dict

    entry = get_catalog_entry("weknora")
    assert entry is not None
    assert entry.mcp_mode == "gateway"
    data = catalog_entry_to_dict(entry)
    fields = {item["key"]: item for item in data["credential_fields"]}
    assert fields["base_url"]["field_type"] == "url"
    assert fields["api_key"]["secret"] is True

    payload = validate_create_credentials(
        "weknora",
        {
            "base_url": "http://127.0.0.1:8080/",
            "api_key": "sk-secret",
            "tenant_id": "tenant-1",
            "knowledge_base_ids": "kb-1, kb-2, kb-1",
        },
    )
    assert payload["base_url"] == "http://127.0.0.1:8080/api/v1"
    assert payload["api_key"] == "sk-secret"
    assert payload["tenant_id"] == "tenant-1"
    assert payload["knowledge_base_ids"] == ["kb-1", "kb-2"]
    assert payload["internal_token"]


def test_obsidian_cli_catalog_and_credentials(tmp_path: Path):
    from octop.infra.connectors.catalog import list_catalog

    entry = get_catalog_entry("obsidian-cli")
    assert entry is not None
    assert entry.mcp_mode == "gateway"
    assert entry.auth_kind == "custom_fields"
    assert entry.category == "knowledge"
    kinds = [item.kind for item in list_catalog()]
    assert kinds.index("obsidian-cli") < kinds.index("weknora")
    assert kinds[-2:] == ["weknora", "github"]

    binary = tmp_path / "obsidian"
    binary.write_text("", encoding="utf-8")
    payload = validate_create_credentials(
        "obsidian-cli",
        {"vault": "My Vault", "binary_path": str(binary)},
    )
    assert payload["vault"] == "My Vault"
    assert payload["binary_path"] == str(binary)
    assert payload["internal_token"]

    bare = validate_create_credentials("obsidian-cli", {"vault": "Notes", "binary_path": "  "})
    assert bare["vault"] == "Notes"
    assert "binary_path" not in bare

    with pytest.raises(ValueError, match="vault is required"):
        validate_create_credentials("obsidian-cli", {"vault": "  "})
    with pytest.raises(ValueError, match="cannot contain newlines"):
        validate_create_credentials("obsidian-cli", {"vault": "A\nB"})
    with pytest.raises(ValueError, match="existing file"):
        validate_create_credentials(
            "obsidian-cli",
            {"vault": "Notes", "binary_path": str(tmp_path / "missing")},
        )


def test_weknora_rejects_non_https_remote_url():
    from octop.infra.errors import ErrorCode, OctopError

    with pytest.raises(OctopError) as exc:
        validate_create_credentials(
            "weknora",
            {"base_url": "http://weknora.example.com", "api_key": "sk-secret"},
        )
    assert exc.value.code is ErrorCode.CONNECTOR_MCP_HTTPS_REQUIRED
    with pytest.raises(ValueError, match="query string or fragment"):
        validate_create_credentials(
            "weknora",
            {"base_url": "https://weknora.example.com?token=secret"},
        )


def test_weknora_allows_lan_http_base_url():
    payload = validate_create_credentials(
        "weknora",
        {
            "base_url": "http://10.0.0.5:8080/",
            "api_key": "sk-secret",
            "tenant_id": "tenant-1",
            "knowledge_base_ids": "kb-1",
        },
    )
    assert payload["base_url"] == "http://10.0.0.5:8080/api/v1"


def test_custom_field_preview_redacts_secrets():
    from octop.api.routers.connectors import _credentials_preview

    weknora = _credentials_preview(
        "weknora",
        {
            "base_url": "https://weknora.example.com/api/v1",
            "api_key": "sk-secret",
            "tenant_id": "tenant-1",
            "knowledge_base_ids": ["kb-1"],
        },
    )
    assert weknora == {
        "base_url": "https://weknora.example.com/api/v1",
        "api_key_configured": True,
        "tenant_id": "tenant-1",
        "knowledge_base_ids": ["kb-1"],
    }


def test_gateway_weknora_tools_and_search(monkeypatch: pytest.MonkeyPatch):
    from octop.infra.connectors.gateway.adapters import weknora

    calls: list[tuple[str, str, dict[str, object] | None]] = []

    def _fake_request(
        _creds: dict[str, object],
        method: str,
        path: str,
        *,
        params: dict[str, object] | None = None,
        body: dict[str, object] | None = None,
    ) -> dict[str, object]:
        calls.append((method, path, body))
        if path == "/knowledge-bases":
            return {"success": True, "data": [{"id": "kb-1", "name": "Docs"}]}
        assert params == {"resource_urls": "handle"}
        return {
            "success": True,
            "data": [
                {
                    "knowledge_id": "doc-1",
                    "knowledge_title": "Guide",
                    "chunk_index": 2,
                    "score": 0.9,
                    "content": "x" * 1300,
                }
            ],
        }

    monkeypatch.setattr(weknora, "_request", _fake_request)
    listed = handle_mcp_request(
        kind="weknora",
        creds={"base_url": "http://127.0.0.1:8080/api/v1"},
        body={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
    )
    assert [tool["name"] for tool in listed["result"]["tools"]] == [
        "list_knowledge_bases",
        "search",
        "read_document",
    ]
    result = json.loads(
        weknora.call_tool(
            {"base_url": "http://127.0.0.1:8080/api/v1"},
            "search",
            {"query": "install"},
        )
    )
    assert result["knowledge_base_ids"] == ["kb-1"]
    assert len(result["passages"][0]["content"]) == 1200
    assert result["passages"][0]["truncated"] is True
    assert calls[-1][2] == {"query": "install", "knowledge_base_ids": ["kb-1"]}


@pytest.mark.asyncio
async def test_detect_local_weknora_uses_fixed_loopback(monkeypatch: pytest.MonkeyPatch):
    import httpx

    from octop.infra.connectors import probe

    seen: list[str] = []
    real_client = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, json={"status": "ok"})

    def client_factory(**kwargs: object) -> httpx.AsyncClient:
        kwargs.pop("trust_env", None)
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(probe.httpx, "AsyncClient", client_factory)
    result = await probe.detect_local_weknora()

    assert result == {
        "found": True,
        "base_url": "http://127.0.0.1:8080/api/v1",
        "console_url": "http://127.0.0.1",
    }
    assert seen == ["http://127.0.0.1:8080/health"]


@pytest.mark.asyncio
async def test_detect_local_weknora_returns_not_found_on_unhealthy_host(
    monkeypatch: pytest.MonkeyPatch,
):
    import httpx

    from octop.infra.connectors import probe

    real_client = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, request=request)

    def client_factory(**kwargs: object) -> httpx.AsyncClient:
        kwargs.pop("trust_env", None)
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(probe.httpx, "AsyncClient", client_factory)
    assert await probe.detect_local_weknora() == {"found": False}


def test_http_error_message_show_msg():
    import httpx

    from octop.infra.connectors.probe import http_error_message

    r = httpx.Response(400, json={"errno": 2003, "show_msg": "auth fail:token fail"})
    assert http_error_message(r) == "auth fail:token fail"


def test_build_gateway_mcp_spec():
    entry = get_catalog_entry("weknora")
    assert entry is not None
    spec = build_http_mcp_spec(
        entry=entry,
        instance_id="inst1",
        creds={"base_url": "http://127.0.0.1:8080/api/v1", "internal_token": "tok"},
        config=OctopConfig(),
    )
    assert spec["transport"] == "http"
    assert "/api/internal/mcp/weknora/inst1" in spec["url"]
    assert "token=" in spec["url"]


def test_build_gateway_langchain_tools():
    from octop.infra.connectors.gateway.langchain import build_gateway_langchain_tools

    entry = get_catalog_entry("weknora")
    assert entry is not None
    tools = build_gateway_langchain_tools(
        entry=entry,
        instance_id="inst1",
        mcp_server_name="weknora__inst1",
        creds={"base_url": "http://127.0.0.1:8080/api/v1"},
    )
    names = {t.name for t in tools}
    assert "weknora__inst1_search" in names
    assert all(len(name) <= 64 for name in names)


def test_build_gateway_langchain_tools_clamps_overlong_prefixed_names():
    from octop.infra.connectors.gateway.langchain import build_gateway_langchain_tools

    entry = get_catalog_entry("weknora")
    assert entry is not None
    tools = build_gateway_langchain_tools(
        entry=entry,
        instance_id="inst1",
        mcp_server_name="x" * 70,
        creds={"base_url": "http://127.0.0.1:8080/api/v1"},
    )
    assert tools
    assert all(len(t.name) <= 64 for t in tools)
    assert all(t.name.replace("_", "").replace("-", "").isalnum() for t in tools)


def test_catalog_entry_dict_has_no_tools():
    from octop.infra.connectors.catalog import catalog_entry_to_dict, get_catalog_entry

    entry = get_catalog_entry("weknora")
    assert entry is not None
    data = catalog_entry_to_dict(entry)
    assert "tools" not in data
    assert data["category"] == "knowledge"


def test_every_catalog_entry_has_category():
    from octop.infra.connectors.catalog import get_catalog_entry, list_catalog

    allowed = {
        "office",
        "knowledge",
        "travel",
        "productivity",
        "media",
        "professional",
        "self_hosted",
    }
    expected = {
        "notion": "knowledge",
        "feishu-cli": "office",
        "wecom-cli": "office",
        "dingtalk-cli": "office",
        "agently-cli": "office",
        "obsidian-cli": "knowledge",
        "weknora": "knowledge",
        "github": "professional",
    }
    catalog = list_catalog()
    assert {entry.kind for entry in catalog} == set(expected)
    for entry in catalog:
        assert entry.category in allowed, entry.kind
    for kind, category in expected.items():
        entry = get_catalog_entry(kind)
        assert entry is not None
        assert entry.category == category


def test_oauth_ready_notion():
    from octop.infra.connectors.oauth import oauth_ready_for_kind

    class _Settings:
        def get(self, _key: str) -> str:
            return ""

    assert oauth_ready_for_kind("notion", _Settings()) is True
    assert oauth_ready_for_kind("github", _Settings()) is False


def test_mcp_args_model_drops_nulls_before_validation():
    from octop_harness.mcp import mcp_args_model

    model = mcp_args_model(
        "search_place",
        {
            "type": "object",
            "required": ["query", "region"],
            "properties": {
                "query": {"type": "string"},
                "region": {"type": "string"},
            },
        },
    )
    # Null region is omitted, then required validation fires clearly.
    with pytest.raises(Exception, match="region"):
        model.model_validate({"query": "天安门附近停车场", "region": None})
    ok = model.model_validate({"query": "天安门附近停车场", "region": "北京"})
    assert ok.model_dump() == {"query": "天安门附近停车场", "region": "北京"}


def test_probe_notion_routes_to_streamable(monkeypatch: pytest.MonkeyPatch):
    from octop.infra.connectors.probe import probe_connector

    captured: dict[str, object] = {}

    async def _fake(url: str, headers: dict[str, str], *, kind: str) -> dict[str, object]:
        captured["url"] = url
        captured["headers"] = headers
        captured["kind"] = kind
        return {
            "ok": True,
            "tool_count": 1,
            "tools": [{"name": "notion-search", "description": "Search"}],
        }

    monkeypatch.setattr("octop.infra.connectors.probe.probe_streamable_http_mcp", _fake)
    entry = get_catalog_entry("notion")
    assert entry is not None

    out = asyncio.run(
        probe_connector(
            entry,
            {"access_token": "ntn_tok"},
            instance_id="probe",
            config=OctopConfig(),
        )
    )
    assert captured["kind"] == "notion"
    assert captured["url"] == "https://mcp.notion.com/mcp"
    assert out["ok"] is True
    assert out["tools"][0]["name"] == "notion-search"


def test_personal_token_github():
    payload = validate_create_credentials(
        "github",
        {"token": "github_pat_example"},
    )
    assert payload["token"] == "github_pat_example"


def test_build_github_remote_spec():
    entry = get_catalog_entry("github")
    assert entry is not None
    assert entry.auth_kind == "personal_token"
    spec = build_http_mcp_spec(
        entry=entry,
        instance_id="x",
        creds={"token": "gh-token"},
        config=OctopConfig(),
    )
    assert spec["transport"] == "http"
    assert spec["url"] == "https://api.githubcopilot.com/mcp/"
    assert spec["headers"]["Authorization"] == "Bearer gh-token"
    assert spec["headers"]["Accept"] == "application/json, text/event-stream"


def test_probe_github_routes_to_streamable(monkeypatch: pytest.MonkeyPatch):
    from octop.infra.connectors.probe import probe_connector

    captured: dict[str, object] = {}

    async def _fake(url: str, headers: dict[str, str], *, kind: str) -> dict[str, object]:
        captured["url"] = url
        captured["headers"] = headers
        captured["kind"] = kind
        return {
            "ok": True,
            "tool_count": 1,
            "tools": [{"name": "search_issues", "description": "Search issues"}],
        }

    monkeypatch.setattr("octop.infra.connectors.probe.probe_streamable_http_mcp", _fake)
    entry = get_catalog_entry("github")
    assert entry is not None

    out = asyncio.run(
        probe_connector(
            entry,
            {"token": "gh-token"},
            instance_id="probe",
            config=OctopConfig(),
        )
    )
    assert captured["kind"] == "github"
    assert captured["url"] == "https://api.githubcopilot.com/mcp/"
    assert captured["headers"]["Authorization"] == "Bearer gh-token"
    assert out["ok"] is True
    assert out["tools"][0]["name"] == "search_issues"


def test_oauth_token_exchange_includes_resource(monkeypatch: pytest.MonkeyPatch):
    from octop.infra.connectors.oauth import mcp as oauth_mcp

    captured: dict[str, object] = {}

    class _Resp:
        status_code = 200
        text = ""

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {
                "access_token": "tok",
                "refresh_token": "ref",
                "expires_in": 3600,
            }

    async def _fake_request(
        method: str,
        url: str,
        *,
        data: dict[str, str] | None = None,
        **_kwargs: object,
    ) -> _Resp:
        del method, url
        captured["data"] = dict(data or {})
        return _Resp()

    async def _fake_ensure(url: str, **_kwargs: object) -> str:
        return url

    monkeypatch.setattr(oauth_mcp, "safe_request", _fake_request)
    monkeypatch.setattr(oauth_mcp, "_ensure_mcp_oauth_url", _fake_ensure)

    out = asyncio.run(
        oauth_mcp.exchange_authorization_code(
            {
                "token_endpoint": "https://auth.example.com/oauth/token",
            },
            issuer="https://auth.example.com",
            client_id="cid",
            client_secret=None,
            code="code",
            redirect_uri="http://127.0.0.1:9000/api/connectors/oauth/callback",
            code_verifier="verifier",
            resource="https://mcp.example.com/mcp",
        )
    )
    assert out["access_token"] == "tok"
    assert captured["data"]["resource"] == "https://mcp.example.com/mcp"
    assert captured["data"]["code_verifier"] == "verifier"


def test_connector_repo_supports_multiple_kinds_and_unique_names(db: SqlitePool):
    repo = ConnectorRepo(db)
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at) VALUES (?, ?, ?, 0)",
            ("u", "h", "user"),
        )
        uid = conn.execute("SELECT id FROM users").fetchone()["id"]
    iid = new_ulid()
    repo.create(
        instance_id=iid,
        user_id=uid,
        kind="tencent-docs",
        display_name="doc",
        mcp_server_name=mcp_server_name("tencent-docs", iid),
    )
    repo.upsert_credentials(instance_id=iid, blob=b"enc", expires_at=None)
    mcp_name = mcp_server_name("tencent-docs", iid)
    assert repo.validate_mcp_servers_for_user(uid, [mcp_name]) == [mcp_name]
    with pytest.raises(ValueError):
        repo.validate_mcp_servers_for_user(uid, ["other"])

    second = new_ulid()
    repo.create(
        instance_id=second,
        user_id=uid,
        kind="tencent-docs",
        display_name="doc 2",
        mcp_server_name=mcp_server_name("tencent-docs", second),
        shared=True,
    )
    assert [row.instance_id for row in repo.list_visible(uid)] == [iid, second]

    duplicate_name = new_ulid()
    with pytest.raises(sqlite3.IntegrityError):
        repo.create(
            instance_id=duplicate_name,
            user_id=uid,
            kind="qq-mail",
            display_name="doc",
            mcp_server_name=mcp_server_name("qq-mail", duplicate_name),
        )


def test_validate_mcp_servers_for_user(db: SqlitePool):
    repo = ConnectorRepo(db)
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at) VALUES (?, ?, ?, 0)",
            ("u2", "h", "user"),
        )
        uid = conn.execute("SELECT id FROM users WHERE username = 'u2'").fetchone()["id"]
    iid = new_ulid()
    mcp_name = mcp_server_name("tencent-docs", iid)
    repo.create(
        instance_id=iid,
        user_id=uid,
        kind="tencent-docs",
        display_name="doc",
        mcp_server_name=mcp_name,
    )
    repo.upsert_credentials(instance_id=iid, blob=b"enc", expires_at=None)
    assert repo.validate_mcp_servers_for_user(uid, [mcp_name]) == [mcp_name]
    with pytest.raises(ValueError):
        repo.validate_mcp_servers_for_user(uid, ["other"])


def _insert_user(db: SqlitePool, username: str) -> int:
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO users(username, password_hash, role, created_at) VALUES (?, ?, ?, 0)",
            (username, "h", "user"),
        )
        row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
    return int(row["id"])


def test_list_visible_reads_text_credential_beside_blob(db: SqlitePool) -> None:
    repo = ConnectorRepo(db)
    uid = _insert_user(db, "cred-reader")
    token = "gAAAAAABq4JDGu-demo-text-token"
    blob_id = new_ulid()
    text_id = new_ulid()
    repo.create(
        instance_id=blob_id,
        user_id=uid,
        kind="tencent-docs",
        display_name="blob",
        mcp_server_name=mcp_server_name("tencent-docs", blob_id),
    )
    repo.create(
        instance_id=text_id,
        user_id=uid,
        kind="tencent-docs",
        display_name="text",
        mcp_server_name=mcp_server_name("tencent-docs", text_id),
    )
    repo.upsert_credentials(instance_id=blob_id, blob=b"healthy-blob")
    with db.transaction() as conn:
        conn.execute(
            "UPDATE connectors SET credential_blob = ? WHERE instance_id = ?",
            (token, text_id),
        )
        kind = conn.execute(
            "SELECT typeof(credential_blob) FROM connectors WHERE instance_id = ?",
            (text_id,),
        ).fetchone()[0]
    assert kind == "text"

    rows = {row.instance_id: row for row in repo.list_visible(uid)}
    assert rows[blob_id].credential_blob == b"healthy-blob"
    assert rows[text_id].credential_blob == token.encode("utf-8")


def test_migration_rewrites_text_credential_blob(db: SqlitePool) -> None:
    repo = ConnectorRepo(db)
    uid = _insert_user(db, "cred-repair")
    token = "gAAAAAABq4JDGu-demo-text-token"
    blob_id = new_ulid()
    text_id = new_ulid()
    repo.create(
        instance_id=blob_id,
        user_id=uid,
        kind="tencent-docs",
        display_name="blob",
        mcp_server_name=mcp_server_name("tencent-docs", blob_id),
    )
    repo.create(
        instance_id=text_id,
        user_id=uid,
        kind="tencent-docs",
        display_name="text",
        mcp_server_name=mcp_server_name("tencent-docs", text_id),
    )
    repo.upsert_credentials(instance_id=blob_id, blob=b"healthy-blob")
    with db.transaction() as conn:
        conn.execute(
            "UPDATE connectors SET credential_blob = ? WHERE instance_id = ?",
            (token, text_id),
        )

    run_migrations(db)
    run_migrations(db)

    with db.connect() as conn:
        text_row = conn.execute(
            "SELECT typeof(credential_blob) AS kind, credential_blob "
            "FROM connectors WHERE instance_id = ?",
            (text_id,),
        ).fetchone()
        blob_row = conn.execute(
            "SELECT typeof(credential_blob) AS kind, credential_blob "
            "FROM connectors WHERE instance_id = ?",
            (blob_id,),
        ).fetchone()
    assert text_row["kind"] == "blob"
    assert text_row["credential_blob"] == token.encode("utf-8")
    assert blob_row["kind"] == "blob"
    assert blob_row["credential_blob"] == b"healthy-blob"
    repaired = repo.get(text_id)
    assert repaired is not None
    assert repaired.credential_blob == token.encode("utf-8")
