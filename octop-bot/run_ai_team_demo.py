"""Standalone live verification server for Intelligent Organization (ai-team) on Octop Bot.

Runs the real SQLite v27 migrations (001..027_ai_team_org.sql) and exposes all
/api/octop-bot/ai-team/* endpoints backed by ``src/octop/infra/bot_groups/ai_team.py``,
supporting:
- Multi-user identity switching via X-User-Id header or ?user_id= query parameter
- 100% SQLite-persisted workspace state across page reloads
- All 4 views: 任务工作台, 我的 AI, 团队对话, 团队经验 + 520px Citation Provenance Drawer
- Real OpenAI-compatible LLM integration persisted in SQLite `settings` (with local fallback)
"""

from __future__ import annotations

import json
import mimetypes
import pathlib
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ROOT_DIR = pathlib.Path(__file__).resolve().parent
SRC_DIR = ROOT_DIR / "src"
DESIGN_DIR = ROOT_DIR.parent / "design"
APP_HTML = ROOT_DIR / "ai_team_app.html"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from octop.infra.bot_groups import ai_team  # noqa: E402
from octop.infra.db.migrate import run_migrations  # noqa: E402
from octop.infra.db.pool import SqlitePool  # noqa: E402
from octop.infra.errors import OctopError  # noqa: E402

DB_PATH = ROOT_DIR / ".ai_team_demo.db"
POOL = SqlitePool(DB_PATH)


def init_db() -> None:
    run_migrations(POOL)
    ai_team.ensure_demo_seeded(POOL, 1, "小李")


def _caller_identity(headers: object, qs: dict[str, list[str]]) -> tuple[int, str]:
    raw_uid = None
    if hasattr(headers, "get"):
        raw_uid = headers.get("X-User-Id") or headers.get("x-user-id")
    if not raw_uid and "user_id" in qs and qs["user_id"]:
        raw_uid = qs["user_id"][0]
    try:
        uid = int(raw_uid) if raw_uid is not None else 1
    except (TypeError, ValueError):
        uid = 1
    name = ai_team._user_display_name(POOL, uid)  # noqa: SLF001
    return uid, name


class AiTeamDemoHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        # Concise request logging
        sys.stdout.write(f"[ai-team] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _send_json(self, status: int, payload: object) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "http://127.0.0.1:8765")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-User-Id")
        self.end_headers()
        self.wfile.write(raw)

    def _send_error_exc(self, exc: Exception) -> None:
        if isinstance(exc, OctopError):
            zh_msg = exc.message
            if exc.status == 403:
                zh_msg = "权限不足（403）：旁观者或跨团队成员不可执行此写入/访问操作。"
            elif exc.status == 404:
                zh_msg = "目标资源不存在（404）。"
            self._send_json(exc.status or 400, {"error": zh_msg, "code": exc.code.value})
            return
        if isinstance(exc, ValueError):
            self._send_json(400, {"error": str(exc)})
            return
        self._send_json(500, {"error": f"服务内部错误：{exc}"})

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        if not raw.strip():
            return {}
        return json.loads(raw)

    def _norm_api(self, path: str) -> str:
        if path.startswith("/api/octop-bot/ai-team"):
            return path[len("/api/octop-bot/ai-team") :]
        if path.startswith("/octop-bot/ai-team"):
            return path[len("/octop-bot/ai-team") :]
        return ""

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send_json(200, {"ok": True})

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        api_sub = self._norm_api(path)

        try:
            if api_sub:
                uid, _ = _caller_identity(self.headers, qs)

                if api_sub == "/overview":
                    gid = qs.get("group_id", [None])[0]
                    self._send_json(200, ai_team.get_workspace_bundle(POOL, uid, group_id=gid))
                    return

                if api_sub == "/users":
                    self._send_json(200, ai_team.list_demo_users(POOL))
                    return

                if api_sub == "/llm-config":
                    self._send_json(200, ai_team.get_llm_config(POOL, mask_key=True))
                    return

                if api_sub == "/my-ai/threads":
                    self._send_json(200, ai_team.list_my_ai_threads(POOL, caller_user_id=uid))
                    return

                if api_sub == "/public-threads":
                    q = qs.get("q", [""])[0]
                    pid = qs.get("project_id", [None])[0]
                    self._send_json(
                        200,
                        ai_team.list_team_public_threads(
                            POOL, caller_user_id=uid, project_id=pid, query=q
                        ),
                    )
                    return

                if api_sub.startswith("/citations/") and api_sub.endswith("/context"):
                    parts = api_sub.strip("/").split("/")
                    msg_pk = int(parts[1])
                    self._send_json(
                        200,
                        ai_team.get_citation_provenance(POOL, caller_user_id=uid, msg_pk=msg_pk),
                    )
                    return

                self._send_json(404, {"error": f"Unknown GET endpoint: {path}"})
                return

            # Serve the live SQLite-backed workspace application on /, /octop-bot, /octop-bot/
            if path in ("/", "/octop-bot", "/octop-bot/"):
                html_file = APP_HTML if APP_HTML.is_file() else (DESIGN_DIR / "preview.html")
                data = html_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)
                return

            # Preserve offline Figma prototype preview on /preview.html
            if path == "/preview.html":
                html_file = DESIGN_DIR / "preview.html"
                data = html_file.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            # Serve static assets from design/ (tokens/, assets/, screens/)
            rel = path.lstrip("/")
            if rel.startswith("octop-bot/"):
                rel = rel.removeprefix("octop-bot/")
            candidate = (DESIGN_DIR / rel).resolve()
            if candidate.is_file() and str(candidate).startswith(str(DESIGN_DIR.resolve())):
                mime, _ = mimetypes.guess_type(str(candidate))
                data = candidate.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", mime or "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            self._send_json(404, {"error": f"Not found: {path}"})
        except Exception as exc:
            self._send_error_exc(exc)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        api_sub = self._norm_api(path)

        try:
            body = self._read_json()
            uid, uname = _caller_identity(self.headers, qs)

            if api_sub == "/seed-demo":
                self._send_json(200, ai_team.reset_demo_data(POOL, force=True))
                return

            if api_sub == "/llm-config/test":
                # Allow testing unsaved draft credentials or currently saved credentials
                if body.get("api_key") or body.get("base_url") or body.get("model"):
                    ai_team.save_llm_config(
                        POOL,
                        base_url=str(body.get("base_url") or "https://api.deepseek.com/v1"),
                        model=str(body.get("model") or "deepseek-chat"),
                        api_key=body.get("api_key"),
                        provider_name=str(body.get("provider_name") or "OpenAI 兼容模型"),
                        enabled=bool(body.get("enabled", True)),
                    )
                self._send_json(200, ai_team.test_llm_connection(POOL))
                return

            if api_sub == "/tasks":
                self._send_json(
                    200,
                    ai_team.create_task_and_run_pipeline(
                        POOL,
                        caller_user_id=uid,
                        name=str(body.get("name") or "未命名协作任务"),
                        project_id=str(body.get("project_id") or "customer-a"),
                        goal=str(body.get("goal") or ""),
                        input_doc_name=str(body.get("input_doc_name") or "任务输入资料.md"),
                        input_content=str(body.get("input_content") or ""),
                        acceptance_criteria=str(body.get("acceptance_criteria") or ""),
                        budget_limit_cents=int(body.get("budget_limit_cents") or 2500),
                    ),
                )
                return

            if api_sub == "/my-ai/threads":
                self._send_json(
                    200,
                    ai_team.create_my_ai_thread(
                        POOL,
                        caller_user_id=uid,
                        title=str(body.get("title") or ""),
                        project_id=str(body.get("project_id") or "customer-a"),
                        visibility=str(body.get("visibility") or "public"),
                    ),
                )
                return

            if api_sub.startswith("/my-ai/threads/") and api_sub.endswith("/messages"):
                parts = api_sub.strip("/").split("/")
                tid = unquote(parts[2])
                self._send_json(
                    200,
                    ai_team.post_my_ai_message(
                        POOL,
                        caller_user_id=uid,
                        thread_id=tid,
                        content=str(body.get("content") or ""),
                    ),
                )
                return

            if api_sub == "/requirements":
                self._send_json(
                    200,
                    ai_team.confirm_project_requirement(
                        POOL,
                        caller_user_id=uid,
                        caller_name=uname,
                        thread_id=str(body.get("thread_id") or ""),
                        msg_pk=int(body.get("msg_pk") or 0),
                        title=str(body.get("title") or "已确认项目要求"),
                        statement=str(body.get("statement") or ""),
                        project_id=str(body.get("project_id") or "customer-a"),
                        req_id=body.get("req_id"),
                    ),
                )
                return

            if api_sub.startswith("/groups/") and api_sub.endswith("/messages"):
                parts = api_sub.strip("/").split("/")
                gid = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.post_task_message(
                        POOL,
                        caller_user_id=uid,
                        group_id=gid,
                        text=str(body.get("text") or ""),
                        attachment_name=body.get("attachment_name"),
                        attachment_content=body.get("attachment_content"),
                    ),
                )
                return

            if api_sub.startswith("/groups/") and api_sub.endswith("/citations"):
                parts = api_sub.strip("/").split("/")
                gid = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.attach_citation_to_group(
                        POOL,
                        caller_user_id=uid,
                        group_id=gid,
                        msg_pk=int(body.get("msg_pk") or 0),
                    ),
                )
                return

            if api_sub.startswith("/groups/") and api_sub.endswith("/deliverables"):
                parts = api_sub.strip("/").split("/")
                gid = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.create_deliverable_version(
                        POOL,
                        group_id=gid,
                        title=str(body.get("title") or "新修订交付物"),
                        content_md=str(body.get("content_md") or ""),
                        page_summary=str(body.get("page_summary") or "正文 8/10 页 ✓"),
                        input_doc_name=str(body.get("input_doc_name") or "客户访谈记录.md"),
                        cost_cents_delta=int(body.get("cost_cents_delta") or 0),
                    ),
                )
                return

            if api_sub.startswith("/groups/") and api_sub.endswith("/approve"):
                parts = api_sub.strip("/").split("/")
                gid = unquote(parts[1])
                ver = int(parts[3])
                self._send_json(
                    200,
                    ai_team.approve_deliverable_version(
                        POOL, caller_user_id=uid, group_id=gid, version=ver
                    ),
                )
                return

            if api_sub.startswith("/groups/") and api_sub.endswith("/reject"):
                parts = api_sub.strip("/").split("/")
                gid = unquote(parts[1])
                ver = int(parts[3])
                self._send_json(
                    200,
                    ai_team.reject_deliverable_version(
                        POOL,
                        caller_user_id=uid,
                        caller_name=uname,
                        group_id=gid,
                        version=ver,
                        comment=str(body.get("comment") or "补充可测试的验收条件与异常边界"),
                        auto_revise=bool(body.get("auto_revise", True)),
                    ),
                )
                return

            if api_sub.startswith("/experiences/") and api_sub.endswith("/publish"):
                parts = api_sub.strip("/").split("/")
                exp_id = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.publish_experience(
                        POOL,
                        caller_user_id=uid,
                        caller_name=uname,
                        exp_id=exp_id,
                        title=body.get("title"),
                        applicable_when=body.get("applicable_when"),
                        not_applicable_when=body.get("not_applicable_when"),
                        action_steps=body.get("action_steps"),
                    ),
                )
                return

            if api_sub.startswith("/experiences/") and api_sub.endswith("/disable"):
                parts = api_sub.strip("/").split("/")
                exp_id = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.disable_experience(POOL, caller_user_id=uid, exp_id=exp_id),
                )
                return

            self._send_json(404, {"error": f"Unknown POST endpoint: {path}"})
        except Exception as exc:
            self._send_error_exc(exc)

    def do_PUT(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        api_sub = self._norm_api(path)
        try:
            body = self._read_json()
            if api_sub == "/llm-config":
                self._send_json(
                    200,
                    ai_team.save_llm_config(
                        POOL,
                        base_url=str(body.get("base_url") or "https://api.deepseek.com/v1"),
                        model=str(body.get("model") or "deepseek-chat"),
                        api_key=body.get("api_key"),
                        provider_name=str(body.get("provider_name") or "OpenAI 兼容模型"),
                        enabled=bool(body.get("enabled", True)),
                    ),
                )
                return
            self._send_json(404, {"error": f"Unknown PUT endpoint: {path}"})
        except Exception as exc:
            self._send_error_exc(exc)

    def do_PATCH(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        api_sub = self._norm_api(path)
        try:
            body = self._read_json()
            uid, _ = _caller_identity(self.headers, qs)

            if api_sub.startswith("/threads/") and api_sub.endswith("/visibility"):
                parts = api_sub.strip("/").split("/")
                tid = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.set_thread_visibility(
                        POOL,
                        caller_user_id=uid,
                        thread_id=tid,
                        visibility=str(body.get("visibility") or "public"),
                        project_id=str(body.get("project_id") or "customer-a"),
                    ),
                )
                return

            if api_sub.startswith("/requirements/"):
                parts = api_sub.strip("/").split("/")
                req_id = unquote(parts[1])
                self._send_json(
                    200,
                    ai_team.update_or_revoke_requirement(
                        POOL,
                        caller_user_id=uid,
                        req_id=req_id,
                        new_statement=body.get("statement"),
                        revoke=bool(body.get("revoke", False)),
                    ),
                )
                return

            self._send_json(404, {"error": f"Unknown PATCH endpoint: {path}"})
        except Exception as exc:
            self._send_error_exc(exc)


def main() -> None:
    if not ai_team.demo_mode_enabled():
        sys.stderr.write(
            "Refusing to start run_ai_team_demo.py without OCTOP_DEMO_MODE=1.\n"
        )
        sys.exit(1)
    init_db()
    port = 8765
    server = ThreadingHTTPServer(("127.0.0.1", port), AiTeamDemoHandler)
    print(f"Octop-Bot Intelligent Organization server listening on http://127.0.0.1:{port}/octop-bot")
    sys.stdout.flush()
    server.serve_forever()


if __name__ == "__main__":
    main()
