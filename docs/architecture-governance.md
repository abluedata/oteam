# Oteam / Octop-Bot 架构降熵与规范化治理档案

> 执行分支：`refactor/arch-governance`（隔离 Git worktree：`.worktrees/arch-governance`，基线提交 `c6d48e9` + 当前外部执行引擎与权限恢复改动快照 `22aaddb`）  
> 核心原则：Single Source of Truth · Canonical Implementation · Deep Modules · High Cohesion, Low Coupling · Locality of Change · Deletion over Accumulation · Enforceable Architecture

---

## 一、系统全局架构地图与依赖边界

### 1. 分层依赖契约（单向内聚 DAG）

```mermaid
flowchart TD
    FE["前端 Dashboard (React 18 + TS + Vite)<br/>pages / components / hooks / context"]
    FE_API["前端接口层 dashboard/src/api/*<br/>唯一 HTTP / SSE / WS 出口"]
    CLI["终端入口 octop.cli/*"]
    LAUNCH["组合根 octop.launch<br/>唯一同时装配 infra.server 与 api.app"]
    API["HTTP 传输层 octop.api/*<br/>参数校验 · 鉴权依赖 · 协议映射"]
    INFRA["领域核心层 octop.infra/*<br/>agents · bot_groups/ai_team_domain · users · gateway · cron · knowledge · connectors"]
    DB["持久化与仓库层 octop.infra.db/*<br/>DatabasePool · Migrations (001→033) · RepoBundle / SharedServices · visibility"]
    LEAF["纯基础设施层 octop.infra.utils/* · octop.config · octop.infra.errors"]

    FE --> FE_API
    FE_API -->|"REST / SSE / WS"| API
    CLI --> LAUNCH
    CLI --> INFRA
    LAUNCH --> API
    LAUNCH --> INFRA
    API --> INFRA
    INFRA --> DB
    DB --> LEAF
    INFRA --> LEAF
```

### 2. 状态所有权地图（State Ownership）

| 状态域 | 唯一权威来源（Single Source of Truth） | 允许的派生 / 缓存层 | 治理约束 |
|---|---|---|---|
| 全局运行配置 | `octop.config.OctopConfig`（`config.json` + 环境变量覆盖） | `SharedServices.config` | 服务端时区统一读取 `default_timezone`，禁止散落裸 `localtime()` 或前端裸 `toLocaleString()` |
| 数据目录布局 | `octop.infra.utils.paths.PathLayout` | `SharedServices.paths` | 所有 `OCTOP_HOME` 子目录统一由 `PathLayout` 派生，禁止手写 `os.environ.get("OCTOP_HOME")` |
| 数据库持久化与仓库实例 | `RepoBundle` / `SharedServices`（`infra/db/services.py`） | 无模块级 Repo 单例 | `api/` 严禁在运行时直接导入或实例化 `infra/db/repos/*` |
| 用户角色模板与权限授予规则 | `octop.infra.users.roles` + `octop.infra.users.permissions` | JWT Claims 快照 | 角色模板解析与权限越权校验收敛于 `infra/users/roles.py`，消除跨路由私有导入 |
| 普通团队任务 | `bot_groups` + `deliverable_versions` + `bot_group_turns`（DB 租约） | `TaskEventHub`（进程内 SSE 广播）+ `PipelineRunHandle`（取消句柄） | 租约与状态落库为准，内存句柄仅用于实时推送与中断信号 |
| [小 O 派活与受控任务](./xiao-o-dual-execution.md) | `organization_goals` 保存计划，`RunControl` 维护运行、命令回执与版本 | `organization_message_links` 关联来源，消息卡片和看板展示同一任务 | 受控运行时为分工创建独立专家会话。任务卡按步骤绑定的会话编号打开。授权工作区按任务隔离副本，禁止用最近活跃会话推断执行状态 |
| 团队经验与已确认要求 | `team_experiences` + `project_requirements` + `group_requirement_bindings` | `deliverable_versions.experiences_json` / `citations_json`（版本审计快照） | 跨团队访问统一经 `isolation._team_scope` 与 `_assert_group_team_access` 强制隔离 |
| 前端会话与智能组织视图状态 | URL 路由参数（`:groupId` / `:agentId` / `:threadId`）+ 后端概览/详情响应 | 组件局部 UI 折叠/草稿状态 | 禁止在 `api/` 之外裸调后端 `fetch()` |

---

## 二、12 维度架构熵与规范偏离扫描清单

1. **命名、目录结构与模块边界**：
   - 发现 37 处违反 `AGENTS.md` §5/§8 的跨层引用：`api/` 直接导入 `infra/db/repos/*`（11 个文件）、`infra/db/repos/*` 反向导入业务域包（6 个文件）、`infra/utils/env_file.py` 反向导入 `infra/desktop.py`。
   - `src/octop/infra/bot_groups/ai_team.py` 仅 4 行 `import *` 转发壳，仅被单测历史引用；同时导致 `ai_team_domain/__init__.py` 被迫在 `__all__` 中暴露 22 个 `_` 私有函数，泄漏模块内部实现。
   - `README.md` 与实际架构演进脱节（仍写 4 大主视图、25 个端点、迁移 001→028 及已废弃的 `ai_team.py` 路径，实际已演进至 53 个端点、`ai_team_domain/` 与 033 迁移）。
2. **测试、构建与开发工具链**：
   - `pyproject.toml` 残留 11 处 `disallow_untyped_defs = false` 历史豁免（覆盖 `auth`、`users`、`agents`、`providers`、`chat`、`channels`、`cron`、`setup`、`admin`、`health`、`app`）。
   - 缺少机器可执行的模块分层、循环依赖与配置豁免 AST 守卫测试。
   - `.github/workflows/ci.yml` 仅检查后端 Python，未覆盖前端 TypeScript 类型检查（`tsc -b`）、ESLint 与 Vitest 门禁。
3. **业务逻辑与领域模型（`ai_team_domain`）**：
   - 用户显示名查询在 `isolation._user_display_name` 与 `deliverables._person_name` 平行重复实现；凭据加解密在 `llm._seal_api_key/_open_api_key` 与 `code_sources._seal_credential/_open_credential` 重复实现；`llm.py` 绕过已有 `SettingsRepo` 手写 `settings` 表 SQL。
   - `ai_team_domain` 内部存在 `deliverables ↔ pipeline ↔ collaboration ↔ workspace` 交叉导入私有符号与函数内延迟导入。
   - `common._hhmm` 使用进程本地 `time.localtime()` 而非服务端配置时区。
4. **错误处理与 API 接口契约**：
   - `ai_team_domain` 混用裸 `ValueError` 与 `OctopError`；`bot_ai_team.py` 手工复制了 24 处 `try ... except ValueError: raise _bad_request(exc)`（且借用语义不符的 `ErrorCode.SLASH_BAD_ARGS`），并在 `create_deliverable`、`patch_task_settings`、`attach_citation` 等 6 个路由遗漏捕获，导致触发业务校验时抛出未处理 500。
   - `bot_ai_team.py` 有 14 个路由缺少 OpenAPI `summary`，5 处重复手写 `is_admin` 判断。
   - `skills.py` 与 `skill_packages.py` 完全重复定义 `SkillFilePart`、`LocalizedSkillCopy` 与 Base64 文件解码逻辑。
5. **工具函数与公共基础设施**：
   - 7 个内置 MCP 服务端模块重复实现 JSON-RPC 2.0 `_ok`、`_err`、`_arguments` 协议拼装。
   - `code_sources.py`、`task_workspace.py`、`control/desktop/setup.py`、`setup/service.py` 绕过 `PathLayout.from_env()` 手写 `OCTOP_HOME` 解析且遗漏 `expanduser()`。
6. **UI 组件、设计系统与前端状态/接口层**：
   - 存在绕过 `dashboard/src/api/` 直接调用后端 `fetch()` 的历史代码（如 `chatStore.ts`、`i18n.ts`）。
   - 存在未传服务端 `timeZone` 的裸 `toLocaleString()` / `toLocaleDateString()` 时间戳渲染（`ChannelCard.tsx`、`MetricHeatmap.tsx`）。
   - 弹窗 Portal 与局部 CSS 变量作用域断层（孤立 `theme-tokens.css` 与 `.root` 局部令牌）、跨页团队状态分裂及 628 行遗留死样式（均已在 Batch 4/5 闭环清理）。

---

## 三、架构决策记录（ADR）

- **ADR-001：以叶子规格上提 + 领域角色服务下沉消除全部跨层反向依赖（不留空壳转发）**
  - 备选 A：在架构测试中将现有 37 处跨层导入列为白名单欠账。缺点：冻结混乱现状，违背 Single Source of Truth。
  - 备选 B（已选，总复杂度最低）：将纯标准库叶子逻辑（`desktop_shell`、`kb_relpath`、`cron_task_type`）迁入 `octop.infra.utils.*` 并删除原路径文件；将纯 SQL 可见性谓词提取至 `octop.infra.db.visibility`；将角色模板与权限授予守卫收敛至 `octop.infra.users.roles`，补齐 `SharedServices.user_role_repo`。一次性清零全部 37 处违规并用 AST 测试锁死。
- **ADR-002：删除 `pyproject.toml` 全部 11 项 `octop.api.*` 类型豁免**
  - 核实该 11 个模块现已全部满足 `--disallow-untyped-defs`，直接删除豁免并加入单测守卫，实现 `src/octop` 100% 严格类型覆盖。
- **ADR-003：保持上游运行时四库边界不变**
  - `octop-harness`、`octop-gateway`、`octop-memory`、`octop-browser` 归属独立上游仓库，本轮治理严格聚焦本仓控制面、智能组织域与前端工作台，不跨仓复制运行时逻辑。
- **ADR-004：统一内部 7 套 MCP 服务 JSON-RPC 封包并锁死 OpenAPI 模型名唯一性**
  - 将分散在 7 个内部 MCP 协议模块中的重复响应/错误/参数解包实现归一到 `octop.infra.utils.mcp_jsonrpc`，提取技能文件解码契约至 `octop.api.common.skill_payloads`，消除 `api/` 层全部重名 Pydantic 模型并用 AST 守卫防止回归。
- **ADR-005：前端全局化智能组织主题令牌以消除 Portal 弹窗样式断层，并统一流式请求、时区与跨页团队状态**
  - AntD `<Modal>` / `<Drawer>` 挂载于 `document.body` 下的 `#octop-stage`，脱离 `.root` 局部作用域导致局部 CSS 变量失效。删除零引用的孤立文件 `theme-tokens.css`，将智能组织语义令牌对齐至全局 `:root` / `html[data-theme="dark"]` 与 `--fn-*` 八套主题色板；在 `api/request.ts` 新增 `requestRawResponse` 统一承载 SSE / 流式请求的桌面端 401 自动续期与滑动令牌刷新；提取 `usersApi`、`partitionUserPendingItems`、`useAiTeamTourState` 与跨路由当前团队持久化，并以 `architectureBoundaries.test.ts` 自动化守卫锁死。

---

## 四、待负责人确认事项（不阻塞独立治理任务）

1. **数据库历史迁移文件折叠策略**：`001`→`033` 双引擎迁移已在现有环境落库并有备份版本号校验契约（`schema_version`），保持现有迁移序列兼容、不做破坏性合并；未来新增表结构是否开启大版本基线归并留待大版本发布前确认。
2. **对外 HTTP 路由路径兼容**：`/api/octop-bot/ai-team/*` 中 `/groups/{group_id}/*` 与 `/tasks/{group_id}/*` 两套历史前缀均被前端及集成测试作为公开契约使用，当前保留路由兼容，不擅自做破坏性改名。
3. **本机 Codex CLI 登录态提示**：执行 `cospan-codex` 独立审计时返回 `401 Unauthorized`（本机 OpenAI/Codex 凭据未登录或已过期），已在记录中保留并在工具恢复前使用内置只读审计子代理辅助复核。

---

## 五、分批重构进度与优化任务池

- [x] **基线准备**：建立隔离 Git worktree（`refactor/arch-governance`），固化当前工作区改动基线并通过 Ruff / Mypy / 核心前后端测试验证。
- [x] **Batch 1（架构守卫与分层清零）**：消除全部 37 处跨层依赖违规、补齐 `SharedServices` 仓库注入、删除 3 个被替代旧模块、移除 11 项 Mypy 豁免，落地 `test_architecture_boundaries.py` 自动化门禁。
- [x] **Batch 2（智能组织领域降熵与权威实现归一）**：删除零调用方 `ai_team.py` 转发壳，收敛 `ai_team_domain/__init__.py` 公开契约（移除 22 个泄漏私有符号），统一领域校验异常消除 `bot_ai_team.py` 24 处重复捕获与 6 处漏捕 500 隐患，归一用户显示名/凭据密封/SettingsRepo/PathLayout/服务端时区实现。
- [x] **Batch 3（公共协议、重复模型与 API 规范归一）**：将 7 套内部 MCP 服务的重复 JSON-RPC 封包/错误/参数解包统一至 `mcp_jsonrpc.py`，提取 `skills.py` 与 `skill_packages.py` 共用请求模型与解码函数至 `skill_payloads.py`，消除 OpenAPI 组件重名冲突（`SetupProviderTestBody`），并新增 2 项架构边界测试（118 项专项测试全绿）。
- [x] **Batch 4（前端接口边界、服务端时区、CSS 变量作用域与模块解耦）**：新增 `requestRawResponse`、`usersApi`、`pluginsApi.fetchUiEntrySource` 与 `setupProbe` 全面消除组件/Store/插件渲染器裸调后端 `fetch()` 及 `utils/` 越层请求，修复 7 个组件的浏览器本地时区偏离，删除孤立 `theme-tokens.css` 并修复 Portal 弹窗 CSS 变量脱离作用域问题，统一待办计数、全程引导 Hook、跨页团队选择（含已删除/无权限历史团队 ID 的 403 自动自愈回退）、归档/删除路由同步与补充资料多格式解析，落地并收紧 `architectureBoundaries.test.ts` 守卫。
- [x] **Batch 5（冗余代码样式清理、并行 Worktree 工程化、CI 门禁补齐与文档对齐）**：清理前端 8 个零调用遗留接口方法、3 个废弃模型、6 个废弃组件插槽属性、不可达 `memory` 抽屉分支及 628 行遗留死样式；在 `vite.config.ts` 与 `vitest.config.ts` 补齐 `react` / `react-router` 单例去重，使多 Agent 并行 Git worktree 共享 `node_modules` 开箱即绿；修复存量漂移测试与未构建前端静态目录时的集成测试跳过判断；在仓库根目录 `.github/workflows/ci.yml` 与 `octop-bot/.github/workflows/ci.yml` 补齐前后端全量质量门禁；更新根 `README.md` 与本治理档案使其与真实代码（53 端点、`001→033` 迁移、`ai_team_domain/`）100% 对齐。
- [x] **独立复审与全量验证**：完成跨前后端 140+ 变更文件逐项复审与收口修复；验证结果：后端 `ruff check` / `ruff format --check`（1,501 文件）零问题、`mypy src/octop`（803 源文件，0 项 `disallow_untyped_defs` 豁免）零错误、`pytest` 非 live 套件 6,343+ 项通过（架构边界守卫全绿）；前端 `eslint` 零错误、`tsc -b` 零错误、Vitest 全量 **381 套测试文件 / 2,275 项测试用例 100% 通过**。
