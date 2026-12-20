# AGENTS.md

Navigation guide for AI coding agents working in the **Oteam** repository. The full-stack application lives under [`octop-bot/`](octop-bot/) (`octop-bot/src/octop/`, `octop-bot/dashboard/`, `octop-bot/desktop/`, `octop-bot/tests/`). Unless prefixed with `octop-bot/`, short Python/frontend subpaths in architecture tables below are relative to `octop-bot/`.

## 1. Collaboration principles

- **Think before writing**: State assumptions up front; ask when unsure and list options when multiple interpretations exist. Suggest simpler approaches when available; stop and name what is unclear when blocked. Check [Runtime libraries](#runtime-libraries) before editing.
- **Simplicity & surgical edits**: Write the minimum code needed — no unrequested features or abstractions. Touch only task-related lines; mention unrelated dead code instead of deleting it proactively, and remove any orphan files/symbols **you** introduced.
- **Verifiable outcomes**: Plan verification for each step. Choose the scope in [§6](#6-run-commands) and report what actually ran.

## 2. What this is

**Oteam** (built on **Octop**) — self-hosted multi-user, multi-agent AI collaboration & AI-team platform (`octop-bot/`: FastAPI + React dashboard + Click CLI + Electron desktop). No external queue; only an LLM provider is required.

### Runtime libraries

Put upstream runtime changes in their owning repo — never copy their logic into `octop-bot/src/octop/`:

| Change | Repository |
|---|---|
| Agent loop, tools, skills, backends, middleware, memory/`browser_use` turn wiring | [octop-harness](https://github.com/TencentCloud/octop-harness) |
| IM platform protocol, media upload, group activation | [octop-gateway](https://github.com/TencentCloud/octop-gateway) |
| Memory capture, recall, ranking, schema, storage | [octop-memory](https://github.com/TencentCloud/octop-memory) |
| Chrome CDP, profiles, DOM, `browser_tool` | [octop-browser](https://github.com/TencentCloud/octop-browser) |
| Users, auth, threads, cron, experts, AI-team (`ai_team_domain`), dashboard, desktop | this repo (`octop-bot/`) |

## 3. Tech stack

Python 3.12+, FastAPI + uvicorn, `asyncio` (blocking work via `run_in_executor` only), SQLite (`sqlite3` WAL) **or** PostgreSQL (`psycopg` / `psycopg_pool`), Scalar OpenAPI UI (`/api/docs`), React 18 + TypeScript + Vite + Ant Design 5 + Less Modules (`octop-bot/dashboard/`), Electron (`octop-bot/desktop/`), and `uv` (always `uv run pytest`, never bare `pytest`).

## 4. Package layout

```text
oteam/
  docs/                         architecture & governance docs
  octop-bot/
    src/octop/                  config.py, launch.py (composition root), i18n/, infra/, api/, cli/
    src/octop/dashboard/        built SPA artifact — do NOT edit
    dashboard/                  frontend source (Vite) — edit here
    desktop/                    Electron desktop client
    tests/                      pytest (unit/, integration/)
```

## 5. Module boundaries

Dependencies flow **inward** (`dashboard/ ──HTTP──► api/ ──► infra/ ──► infra/utils/, octop.config`; `cli/ ──► launch.py ──► api/ + infra/`). Leaf modules (`utils/`, `db/repos/`, `errors.py`) never import higher orchestration.

| Layer | Role | May import | Must NOT import |
|---|---|---|---|
| `octop.config` | `OctopConfig` | stdlib, pydantic | `infra/`, `api/`, `cli/`, `launch.py` |
| `octop.i18n` | Locale JSON + `tr()` | `infra/utils/locale`, stdlib | `api/`, `cli/`, `dashboard/` |
| `octop.launch` | Boot `OctopServer` + `build_app` + uvicorn | `infra/`, `api/` | domain logic; never imported by `infra/` |
| `infra/utils/` | Pure helpers (`paths`, `ulid`, `mcp_jsonrpc`) | stdlib, third-party | any other `infra/*` |
| `infra/db/repos/` | Per-table SQL only | `infra/db/{_base,visibility}`, `infra/utils/` | `agents/`, `gateway/`, `api/`, orchestration |
| `infra/` | Domain & orchestration | `infra/{utils,db,errors,metrics}`, `octop.config`, peer `infra/*` | `api/`, `cli/`, `launch.py`, `dashboard/` |
| `api/` | Thin HTTP/SSE/OpenAPI adapters | `infra/`, `octop.config`, sibling `api/*` | `cli/`, `launch.py`, `infra/db/repos/*`; domain rules |
| `cli/` | Click UX (**Offline** DB / **Embedded** server / **Bridge** / **External**) | `infra/`, `octop.config`, `launch.py`, sibling `cli/*` | `api/`; duplicated domain rules |
| `dashboard/` | React SPA | `dashboard/src/api` over `/api` HTTP | Python layout; raw `fetch` outside `src/api/` |

**Subpackages**: `infra/` owns `agents/` (manager, harness/ACP, providers, `settings/`, `workspace/`, `threads/`, security, persona, experts, plugins, teams, memory), `bot_groups/` (group turns & `ai_team_domain/`), `backend/`, `connectors/`, `control/`, `cron/`, `db/` (migrations `001`→`033`, `RepoBundle`/`SharedServices`), `gateway/`, `history/`, `setup/`, `skills/`, `users/`, `errors.py`, `metrics.py`, `server.py`. Only `launch.py` imports both `infra/server` and `api/app`. CLI uses local `~/.octop` (`octop config set-user` / `--user`, `octop agent use` / `--agent`; no `user login`). `dashboard/src/` separates `api/`, `pages/`, `components/`, `hooks/`, `context/`, `layouts/`, `routes/`, `locales/`, `utils/`.

## 6. Run commands

按本次任务的实际影响选级。日常只检查本次改动，验证通过即可结束，不因工作区有其他改动而扩大范围。

| 级别 | 触发条件 | 完成标准 |
|---|---|---|
| L1 模块验证 | 单模块、样式、文案或局部修复 | 跑对应场景和相关静态检查。纯样式检查格式并实看受影响的尺寸、主题和状态。翻译对照语言键。 |
| L2 影响范围验证 | 共享组件、跨模块调用、接口或数据契约变更 | 在 L1 上覆盖直接及间接调用方、相关集成场景和受影响端的类型检查及构建。 |
| L3 全量回归 | PR 创建或更新、正式发布前、核心架构或运行框架、数据库、全局权限或状态、影响范围无法界定、用户明确要求全量 | 单端基础变更跑受影响端全量，如数据库跑后端、全局 UI 状态跑前端。跨端基础变更、范围不明、用户要求完整回归及发布前跑两端。PR 由根目录 CI 执行两端全量。保留所有非 live 测试，包括 slow，不用增量结果替代。 |

- 多人或多个代理并行时，各自验证负责的模块，由主控汇总去重，统一跑一次所需集成或全量验证。提交钩子会执行的检查不在提交前另跑一遍。
- `scripts/verify.py` 接收明确的文件列表。提交钩子按暂存路径选择检查，读取当前工作树，不改写文件或索引。自动选择覆盖直接导入的 Python 测试、Vitest 依赖图及指定测试文件。核心路径按脚本中的规则升级。动态加载、间接调用、删除和未匹配文件要按 §9 补测；没有选中用例不得算作测试通过。
- 涉及桌面端时在 `desktop/src/` 补测对应 Node 用例，桌面端全量用 `pnpm test`。每次汇报验证范围、实测结果和未通过项。
- `make test-affected` 仅供手动使用 testmon 时调用。没有基线或依赖变化时它可能执行整个后端，不能用作默认模块验证。

Run inside `octop-bot/`:

```bash
make install-hooks                      # once per clone, or git config --local core.hooksPath octop-bot/.githooks
uv run --no-sync python scripts/verify.py dashboard/src/pages/Sessions/index.test.tsx   # L1
uv run --no-sync python scripts/verify.py --staged   # same selection as pre-commit
uv run --no-sync python scripts/verify.py --full     # L3 both suites, also make test-full
make all                                # writes formatting, backend lint + typecheck + non-live tests only
make format-all                         # backend Ruff + dashboard Prettier write
make lint                               # ruff check + format check
make typecheck                          # mypy --strict src/octop (0 exemptions)
uv run pytest -n auto -m "not live"     # full backend, up to 4 automatic workers
uv run pytest tests/unit -x -q          # unit tests, stop on first fail
uv run pytest tests/integration -x -q   # integration tests
uv run python scripts/update_size_ledger.py --verify   # verify complexity guardrails (code<=600, style<=500, test<=1000; --ratchet when shrunk)
uv run python scripts/audit_dead_code.py --strict-routers  # check unmounted routers & orphan modules
cd dashboard && npx tsc -b && npm test  # full dashboard; pass paths after npm test -- for targeted tests
make build-frontend                     # dashboard/ → src/octop/dashboard/
```

Do **not** bypass pre-commit to land red tests.

## 7. Key patterns

- **DI & Ownership**: Routers use `server: OctopServer = Depends(get_server)` and access repos via `server.services` (`SharedServices`), never importing `infra/db/repos/*` directly. Agent routes (`/api/agents/{agent_id}/…` or legacy `X-Octop-Agent-Id`) must verify `_assert_agent_owner(row, user)` (or admin bypass).
- **Agent workspace I/O**: Read/write workspace content files strictly via `HarnessAgent.workspace` (`BackendWorkspace`: HTTP `require_running_workspace()` in `api/common/workspace.py`; Gateway `harness_workspace_for_agent()` in `infra/gateway/process/agent_resolve.py`; startup `agent.workspace`). Never use `agent.backend` directly or `Path.read_text/write_text` on `~/.octop/agents/<id>/`. System files live under `{workspace}/.octop/` (legacy `.octop-auth`). Pass workspace-relative paths (`"."` for cwd, never conflate with `"/"`; normalize HTTP paths via `workspace_api_path()`). Chat uploads go to `{workspace}/inbound/` (`api/common/attachments.py`). All `OCTOP_HOME` paths derive from `PathLayout`.
- **Database & Migrations**: SQLite and PostgreSQL share one schema via paired `infra/db/migrations/00N_desc.sql` + `00N_desc.pg.sql` (bump version in `tests/unit/db/test_db_pool.py`; idempotent SQLite rebuild helpers in `infra/db/migrate.py`). Published migrations `001`→`033` and `_schema_version` watermarks are immutable; fold unreleased `develop` schema edits into the current unreleased `00N`. API-visible resource tables use integer surrogate PK `id` + public string UNIQUE `{entity}_id` (children FK the string `{entity}_id`, never integer `id`; repos map `row.id` to public string and `row.pk` to integer; exceptions: `users`, name-keyed configs, append-only logs, `settings`/`secrets` KV, 1:1 `agent_id` tables, `sso_login_states`).
- **Internationalization (`zh` & `en`, fallback `en`)**: Server-produced user-facing copy lives in `src/octop/i18n/{en,zh}.json` + `domains/*.py` (`tr()`, `error_message()`, `tool_display_name()`; no gettext `.po`, no hardcoded English in `infra/`). Resolve locale via `resolve_user_locale()` (gateway/IM) or `resolve_request_locale()` (HTTP). Keep `ErrorCode` → backend `errors.*` and `dashboard/src/locales/{en,zh}.json` `apiErrors.*` synced, localize IM tool hints in `stream_project.py`, and verify with `uv run pytest tests/unit/i18n -q`.
- **Server timezone (`config.json`)**: Always use `OctopConfig.default_timezone` (`GET /api/settings/timezone`; frontend `useServerTimezone()` + `formatServerDateTime` / `formatServerIsoDateTime` / `formatMessageTime(..., timeZone)`). Never call bare `toLocaleString()` / `toLocaleDateString()` / `toLocaleTimeString()` on user-visible timestamps without `timeZone`.
- **API docs & OpenAPI**: Every route requires a `tags` entry from `api/openapi_meta.py`, a readable `summary`, and typed Pydantic request/`response_model` schemas (unique OpenAPI model names; `ai_team` subroutes pin unique `operation_id="ai_team_<handler>"`). Lazy-import `from octop.infra.metrics import METRICS` inside functions.
- **Cross-platform tests (Linux & Windows CI)**: Mark POSIX-only cases with `@pytest.mark.skipif(os.name != "posix", reason="…")` (`posix_only`). Never hard-code POSIX paths (`/`, `/etc`, `/usr/bin/…`, `~`) in cross-platform assertions; use `tests.support.fakes.fake_bin_path("tool")`, `tmp_path`, `pathlib.Path` equality, and `monkeypatch.setenv("OCTOP_HOME", str(tmp_path))`.

## 8. Do not

- Do not reimplement `octop-harness`, `octop-gateway`, `octop-memory`, or `octop-browser` in `src/octop/`.
- Do not import removed legacy top-level namespaces (`octop.{agents,channels,db,users,utils,errors,server,shared}` → use `octop.infra.*`).
- Do not import `api/` from `infra/` or `cli/`, `cli/` from `api/`, or `infra/db/repos/*` from `api/routers/`.
- Do not put domain rules in `api/routers/` or `cli/*_cmd.py`, or blocking I/O in `async` functions (`run_in_executor`).
- Do not edit `octop-bot/src/octop/dashboard/` (build output) or run bare `pytest` (always `uv run pytest`).
- Do not import `_private` symbols across decomposed sub-modules, use `!important` / hardcoded partial colors in `OctopBot/styles/*.less`, or inflate files past `tests/architecture_size_ledger.json` watermarks.

## 9. Where to look

优先直达下方具体叶子子模块、直接调用方和定向场景测试；**不要**先读顶层兼容转发壳（`TeamAndRoleModals.tsx`、`api/modules/octopBot.ts`、`api/routers/bot_ai_team.py`）再二次跳转。内部新增代码应直接 `import` 具体子模块。改后先跑对应定向单测快速验证，再按原文案或符号核对同类入口是否遗漏。

| 功能 / 子域 | 前端直达子模块（`octop-bot/dashboard/src/`） | 后端直达子模块（`octop-bot/src/octop/`） | 定向验证测试（在 `octop-bot/` 下执行） |
|---|---|---|---|
| **团队任务 · 看板与顶栏壳层** | `/octop-bot` → [AiTeamWorkspace.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.tsx)（编排壳）、`pages/OctopBot/workspace/`（`WorkspaceChrome.tsx`、`useWorkspaceOverviewState.ts`、`workspaceSelectors.ts`、`workspaceReducers.ts`）、[TaskBoardView.tsx](octop-bot/dashboard/src/pages/OctopBot/aiTeam/TaskBoardView.tsx) + `aiTeam/taskBoard/{TaskBoardFilterBar,TaskBoardCard,DecisionRequestCard}.tsx`、`api/modules/octopBot/{tasks,botWorkspace}.ts` | [ai_team/tasks.py](octop-bot/src/octop/api/routers/ai_team/tasks.py)（`deps.py`、`schemas.py`）→ `infra/bot_groups/ai_team_domain/{workspace,collaboration,isolation}.py` | [AiTeamWorkspace.boardAndCollab.test.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.boardAndCollab.test.tsx)（夹具 `workspace/__tests__/aiTeamWorkspaceTestFixtures.tsx`）、[test_ai_team_fusion_api.py](octop-bot/tests/integration/test_ai_team_fusion_api.py) |
| **团队任务 · 详情流、运行态与问答/改稿** | `pages/OctopBot/workspace/{WorkspaceTaskDetailPane.tsx,useTaskDetailRuntime.ts,useTaskLifecycleActions.ts}`、[TaskDetailMiddle.tsx](octop-bot/dashboard/src/pages/OctopBot/aiTeam/TaskDetailMiddle.tsx) + `aiTeam/taskDetail/`（`TaskProgressAndRolesBar.tsx`、`TaskCollaboratorStrip.tsx`、`TaskMessageTimeline.tsx`、`TaskTimelineCards.tsx`、`TaskBottomComposer.tsx`、`taskDetailHelpers.ts`）、`api/modules/octopBot/deliverablesQa.ts` | `api/routers/ai_team/{tasks,deliverables_qa}.py` → `infra/bot_groups/ai_team_domain/`（[pipeline.py](octop-bot/src/octop/infra/bot_groups/ai_team_domain/pipeline.py)、`pipeline_guards.py`、`pipeline_context.py`、`pipeline_execution.py`、`pipeline_qa.py`、`events.py`、`event_hub.py`） | [AiTeamWorkspace.deliverablesAndQa.test.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.deliverablesAndQa.test.tsx)、[AiTeamWorkspace.guardrailsAndErrors.test.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.guardrailsAndErrors.test.tsx) |
| **团队任务 · 右栏审阅、执行拦截与样式** | `pages/OctopBot/aiTeam/`（[DeliverableRightPanel.tsx](octop-bot/dashboard/src/pages/OctopBot/aiTeam/DeliverableRightPanel.tsx)、`DeliverableMarkdown.tsx`、`RightDockHeaderBar.tsx`）、分栏拖拽 [useWorkspaceSplitLayout.ts](octop-bot/dashboard/src/pages/OctopBot/workspace/useWorkspaceSplitLayout.ts)、审批弹窗 [ExecutionAndApprovalModals.tsx](octop-bot/dashboard/src/pages/OctopBot/modals/ExecutionAndApprovalModals.tsx)、全局令牌 [AiTeamWorkspace.module.less](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.module.less) + `pages/OctopBot/styles/*.less` | [ai_team/deliverables_qa.py](octop-bot/src/octop/api/routers/ai_team/deliverables_qa.py) → [deliverables.py](octop-bot/src/octop/infra/bot_groups/ai_team_domain/deliverables.py) | [AiTeamWorkspace.deliverablesAndQa.test.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.deliverablesAndQa.test.tsx)、[architectureBoundaries.test.ts](octop-bot/dashboard/src/architectureBoundaries.test.ts) |
| **团队管理、角色分工、新建任务与执行引擎** | [WorkspaceModalsHost.tsx](octop-bot/dashboard/src/pages/OctopBot/workspace/WorkspaceModalsHost.tsx)、`pages/OctopBot/modals/`（`TeamManagementModal.tsx`、`TeamMemberListSection.tsx`、[RoleAndAssignmentModals.tsx](octop-bot/dashboard/src/pages/OctopBot/modals/RoleAndAssignmentModals.tsx)、[NewTaskModal.tsx](octop-bot/dashboard/src/pages/OctopBot/modals/NewTaskModal.tsx)、`NewTaskComposerSection.tsx`、`modalHelpers.ts`）、`api/modules/octopBot/teamsRoles.ts` & `api/modules/executionEngine.ts` | [ai_team/teams_roles.py](octop-bot/src/octop/api/routers/ai_team/teams_roles.py) → `infra/agents/settings/`（[execution_engine.py](octop-bot/src/octop/infra/agents/settings/execution_engine.py)、`execution_engine_catalog.py`、`execution_engine_probe.py`）、`infra/bot_groups/ai_team_domain/{external_runner,llm,attachments}.py` | [AiTeamWorkspace.pauseAndRoles.test.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.pauseAndRoles.test.tsx)、[test_execution_engine.py](octop-bot/tests/unit/agents/test_execution_engine.py)、[test_ai_team_external_engine.py](octop-bot/tests/unit/api/test_ai_team_external_engine.py) |
| **团队代码源与任务隔离工作区** | [CodeSourcePicker.tsx](octop-bot/dashboard/src/pages/OctopBot/aiTeam/CodeSourcePicker.tsx) + `aiTeam/codeSource/{CodeSourceDrawer,CodeSourceFormFields,CodeSourceBranchSubdirFields,codeSourceHelpers}.tsx`、`aiTeam/TaskWorkspacePanel.tsx` & `useTaskWorkspaceState.ts`、`api/modules/octopBot/codeSources.ts` | [ai_team/code_sources.py](octop-bot/src/octop/api/routers/ai_team/code_sources.py) → `infra/bot_groups/ai_team_domain/{code_sources,task_workspace,task_workspace_sync}.py` | [CodeSourcePicker.test.tsx](octop-bot/dashboard/src/pages/OctopBot/aiTeam/CodeSourcePicker.test.tsx)、[test_ai_team_org.py](octop-bot/tests/test_ai_team_org.py) |
| **团队要求、经验库与引用溯源** | `/octop-bot/experiences` → [ExperienceLibraryView.tsx](octop-bot/dashboard/src/pages/OctopBot/aiTeam/ExperienceLibraryView.tsx)、[useWorkspaceCollabRuleActions.ts](octop-bot/dashboard/src/pages/OctopBot/workspace/useWorkspaceCollabRuleActions.ts)、[KnowledgeAndCitationModals.tsx](octop-bot/dashboard/src/pages/OctopBot/modals/KnowledgeAndCitationModals.tsx)、`api/modules/octopBot/experiences.ts` | [ai_team/experiences.py](octop-bot/src/octop/api/routers/ai_team/experiences.py) → `infra/bot_groups/ai_team_domain/`（[threads.py](octop-bot/src/octop/infra/bot_groups/ai_team_domain/threads.py)、[experiences.py](octop-bot/src/octop/infra/bot_groups/ai_team_domain/experiences.py)） | [AiTeamWorkspace.boardAndCollab.test.tsx](octop-bot/dashboard/src/pages/OctopBot/AiTeamWorkspace.boardAndCollab.test.tsx)（搜 `manages unified Team Rules`）、[test_ai_team_fusion_api.py](octop-bot/tests/integration/test_ai_team_fusion_api.py) |
| **群聊（多 Bot 接力与目标推进）** | `/chat/groups/:groupId`、`/octop-bot/groups/:groupId` → [GroupRoom.tsx](octop-bot/dashboard/src/pages/OctopBot/GroupRoom.tsx) | [bot_groups.py](octop-bot/src/octop/api/routers/bot_groups.py) → `infra/bot_groups/`（[turns.py](octop-bot/src/octop/infra/bot_groups/turns.py)、`turn_speaking.py`、`turn_goals.py`、`goal.py`、`checks.py`） | [GroupRoom.test.tsx](octop-bot/dashboard/src/pages/OctopBot/GroupRoom.test.tsx)、[test_bot_group_rooms.py](octop-bot/tests/unit/agents/test_bot_group_rooms.py) |
| **我的 AI（单智能体对话）** | 网页 `/chat` → [Chat/index.tsx](octop-bot/dashboard/src/pages/Chat/index.tsx)；独立客户端 `/octop-bot/bots` → [BotChat.tsx](octop-bot/dashboard/src/pages/OctopBot/BotChat.tsx) | [chat/ws.py](octop-bot/src/octop/api/routers/chat/ws.py) → `infra/agents/acp/turn.py`、`infra/gateway/process/processor.py` | [ChatRouteContext.test.tsx](octop-bot/dashboard/src/pages/Chat/ChatRouteContext.test.tsx)、[test_chat_ws.py](octop-bot/tests/integration/test_chat_ws.py) |

| Question | Location (under `octop-bot/`) |
|---|---|
| Architecture boundaries, size ledger & dead-code audit | `tests/unit/test_architecture_boundaries.py`, `dashboard/src/architectureBoundaries.test.ts`, `scripts/update_size_ledger.py`, `scripts/audit_dead_code.py`, `tests/architecture_size_ledger.json` |
| Auth, JWT, LDAP & Setup wizard | `src/octop/api/{deps.py,middleware/jwt_auth.py,routers/auth.py,routers/auth_ldap.py,routers/setup.py}`, `src/octop/infra/{auth/ldap/,setup/}` |
| Boot, Agent lifecycle, Gateway & Cron | `src/octop/{launch.py,cli/run_cmd.py}`, `src/octop/infra/{agents/manager.py,gateway/processor.py,gateway/threads.py,cron/manager.py}` |
| DB migrations, Repos & `SharedServices` | `src/octop/infra/db/{migrations/,repos/,services.py}` |
| Frontend HTTP client, i18n & Server timezone | `dashboard/src/api/request.ts`, `dashboard/src/{i18n.ts,locales/}`, `src/octop/i18n/`, `dashboard/src/hooks/useServerTimezone.ts`, `dashboard/src/utils/formatMessageTime.ts` |
| Workspace storage, Connectors & OpenAPI docs | `src/octop/infra/{backend/resolver.py,connectors/}`, `src/octop/api/openapi_meta.py`, `docs/{api.md,connectors.md}` |
| Test helpers & Pre-commit hooks | `tests/support/`, `tests/integration/conftest.py`, `.githooks/pre-commit` (`make install-hooks`) |

## 10. Change workflow

1. **Clarify scope** — read relevant code/docs; confirm ambiguities (see [§1](#1-collaboration-principles)); keep upstream runtime-library behavior in its owning repo.
2. **Hooks** — ensure `make install-hooks` is active (`octop-bot/.githooks/pre-commit`).
3. **Minimal implementation** — edit only task-related files; edit UI in `octop-bot/dashboard/` (`make build-frontend` updates `src/octop/dashboard/`).
4. **Verify** — apply [§6](#6-run-commands), including relevant type, build, size and i18n checks. Respect cross-platform rules in [§7](#7-key-patterns).
5. **Wrap up** — remove orphan symbols/files introduced in this change; do not commit or push unless asked.

### Branching & release

`feature/* ──PR──► develop ──► release/x.y.z ──PR (merge commit)──► main ──tag v*──► publish` (hotfixes: `hotfix/* ──PR──► main (+ tag)` and `──PR──► develop`).

- `main` is production source of truth (only `release/*` or `hotfix/*` merges; tag `v*` on `main` tip **only after merge**; delete `release/*` after ship; `sync-main-to-develop.yml` keeps `main` an ancestor of `develop`).
- Day-to-day feature work branches from `develop` and opens PRs **into `develop`** (never bulk-merge `develop` → `main` or squash-merge `release/*` → `main`). Details: [`octop-bot/CONTRIBUTING.md`](octop-bot/CONTRIBUTING.md), `octop-bot/.cursor/skills/publish`.

## 11. Communication

- Default to **Chinese** when talking to the user; cite code with `` `path:line` ``.
- Lead with the conclusion, then details; write complete sentences.
- Include verification commands and results when marking work done; mention out-of-scope issues briefly without expanding scope unilaterally.
