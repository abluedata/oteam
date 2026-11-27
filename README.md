# Oteam

**基于 Octop-Bot 融合构建的多人多智能体智能组织协作平台**

![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
![React](https://img.shields.io/badge/React-18%20%7C%20TypeScript%20%7C%20Vite-61DAFB?logo=react&logoColor=111)
![Database](https://img.shields.io/badge/Database-SQLite%20WAL%20%7C%20PostgreSQL-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/License-Apache--2.0-2EA44F)

**Oteam** 以 [`octop-bot/`](octop-bot/)（源自 `TencentCloud/Octop` v1.0.3-beta.7）全栈能力为底座，以**「零模式切换」**方式将**智能组织协作工作台（ai-team）**与原生单 Bot 对话、自由多 Bot 群聊、云端工作区、知识库、技能包及运维控制面融为一体。前端工作台与登录/引导品牌已焕新为 **Oteam / Oteam Bot**。

---

## 核心能力与设计亮点

### 1. 零模式切换融合工作台（4 大主视图）

工作台与原生 `/octop-bot` 路由深度融合，支持 `/octop-bot/bots/:agentId/:threadId?` 与 `/octop-bot/groups/:groupId` 深链直达，不设割裂的模式开关：

- **任务工作台**：三栏式常驻协作空间
  - **左栏（组织导航与任务流）**：用户与团队身份切换、2×2 核心视图入口、仅聚焦交付物任务（`group_kind = 'task'`）的单行 5 态任务流（**进行中 / 待补充 / 待测试 / 已完成 / 已熔断**）、单任务 AI 预算进度条、关联可溯源依据快捷跳转，以及底部收纳原生附加能力的 **`Bot 工具箱`** 抽屉。
  - **中栏（AI 分工协同流）**：支持 `1~N` 自定义角色动态编排（内置「规划 AI → 执行 AI → 检查 AI」默认预设模板），展示单行阶段步进条与实时执行阶段进度板、附件与 `@角色` 路由、公开对话 `#M-xxx` 引用卡、要求变更告警（`system:req_alert`）与熔断接管提示；同时兼容自由多 Bot 群聊（`group_kind = 'chat'`，由原生 `GroupRoom` 承载）。
  - **右栏（交付物审阅与强制验收）**：可折叠（`Alt+]` / `Ctrl+\`）及拖拽调宽的 3 页签面板——**交付物正文**（Markdown 渲染、行级 Diff + SHA256、溯源行 `.prov-line`、导出 `.md`）、**经验与审计**（版本历史与 8 字段经验治理）、**关联依据**（关联公开对话与已应用经验快照），底部锁定 `human_only` 人工验收栏。
- **我的 AI**：直接挂载原生 `BotChat`，完整保留斜杠命令、HITL、执行轨迹、语音、侧边快照 `/side`、隐私设置、单 Bot 定时任务与用量、本机应用授权等能力；叠加 `project_id` 与 `public/private` 可见性控制，并支持将真人消息升格为「已确认项目要求」。
- **团队对话**：同团队公开工作对话目录，支持按项目筛选与关键词检索；旁观者只读并可唤起 `520px/540px` 原文溯源抽屉，明确区分**真人确认要求**与 **`AI 建议 · 非约束`**；原确认人修订或撤回要求时，自动向同团队未完结在途任务推送 `system:req_alert` 告警。
- **团队经验**：8 字段团队经验库（`全部 / 待审核 / 已发布生效 / 已停用` 4 态治理）。交付物退回修改时自动对比版本与退回意见提炼候选经验；经人工审核发布后跨成员自动复用，并将复用版本快照写入 `deliverable_versions.experiences_json`。

### 2. 安全治理与防污染机制

- **全量真实鉴权**：`/api/octop-bot/ai-team/*` 全部 **25 个端点**均接入 FastAPI `Depends(current_user)`（配置管理与演示重置额外校验 `require_admin()`）；`/seed-demo` 仅在管理员且服务端显式设置 `OCTOP_DEMO_MODE=1` 时开放，防止生产误清数据。
- **四域跨团队物理隔离**：通过 `user_group_id` 与团队成员校验，在服务与 SQL 查询层对**交付任务、公开对话、引用溯源、团队经验**执行跨团队隔离。
- **强制人工验收锁（`human_only`）**：仅任务负责人可执行批准/退回（越权返回 `403`）；产生新版交付物时旧 `approved` 版本自动变为 `superseded`；已批准态支持负责人发起「退回重修」。
- **双重硬熔断与确定性降级**：修订次数上限（默认 `max_revisions = 2`）与单任务预算上限（默认 `budget_limit_cents = 2500`，即 ¥25）任一触发即进入 `halted` 保护状态并转人工接管；模型执行支持 4 级解析链，无外部 LLM Key 时自动降级为本地确定性协作逻辑。

### 3. 原生 `octop-bot` 生态完整保留

- 通过 `bot_groups.group_kind`（`'task'` 与 `'chat'`）区分智能组织交付任务与原生自由多 Bot 群聊。
- 完整保留原生知识库、技能包市场、专家市场、连接器与 MCP、全局/云端定时任务、灵策云端工作区、远程桌面/终端/浏览器控制面、Electron 独立桌面端及 Docker / Helm 部署方案。

---

## 界面预览

| 核心工作区 · 待人工验收 | 公开对话引用与原文溯源抽屉 | 验收通过闭环与团队经验发布 |
| :---: | :---: | :---: |
| ![核心工作区-待人工验收](design/screens/01-核心工作区-待人工验收.png) | ![动态交互态-公开对话引用溯源](design/screens/02-动态交互态-公开对话引用溯源.png) | ![动态闭环态-验收通过与经验发布](design/screens/03-动态闭环态-验收通过与经验发布.png) |

- 离线可交互原型：[design/preview.html](design/preview.html)（浏览器直接打开）
- 设计规范与组件库：[design/screens/04-设计规范与组件库.png](design/screens/04-设计规范与组件库.png)｜设计资产说明：[design/README.md](design/README.md)

---

## 技术架构与仓库结构

```mermaid
flowchart LR
    FE["前端 Dashboard<br/>React 18 · TypeScript · Vite 6<br/>Ant Design 5 · Less Modules"]
    API["FastAPI 路由层<br/>bot_ai_team.py (25 端点)<br/>+ 原生 octop-bot 路由"]
    DOMAIN["领域与智能体引擎<br/>ai_team.py · bot_groups<br/>octop-harness / LangGraph · octop-memory"]
    DB["双引擎持久层<br/>SQLite (WAL) / PostgreSQL<br/>Migrations 001 → 028"]

    FE <-->|"REST + WebSocket / SSE<br/>JWT 鉴权"| API
    API --> DOMAIN
    DOMAIN --> DB
```

```text
oteam/
├── README.md                                 # 本项目说明文档
├── LICENSE                                   # 根仓库 Apache-2.0 开源协议
├── design/                                   # Figma 导出的高保真设计资产
│   ├── preview.html                          # 离线可交互三栏原型
│   ├── screens/                              # 4 张核心状态与组件规范导出图
│   ├── tokens/                               # theme-tokens.css / theme-tokens.json
│   └── assets/svg/                           # AI 角色向量头像资源
├── docs/                                     # 平台规划、架构与融合规范文档
│   ├── project-architecture.html             # 系统架构交互全景图
│   ├── octop-bot-integration-spec.md         # Octop-Bot × 智能组织融合规范 (v1.1)
│   └── 基于octop-bot的智能组织协作平台MVP方案.md
└── octop-bot/                                # 全栈应用主体（FastAPI + React + Electron）
    ├── Makefile                              # 构建、开发、质量检查与发布脚本
    ├── pyproject.toml                        # Python 3.12+ 依赖与构建配置
    ├── run_ai_team_demo.py                   # 轻量本地演示服务（单文件直启）
    ├── ai_team_app.html                      # 演示/原型单页前端
    ├── src/octop/
    │   ├── api/routers/bot_ai_team.py        # /api/octop-bot/ai-team/* 25 端点路由
    │   ├── infra/bot_groups/ai_team.py       # 智能组织状态机、隔离、熔断与经验服务
    │   └── infra/db/migrations/              # 001..028 SQLite & PostgreSQL 双引擎迁移
    │       ├── 027_ai_team_org(.pg).sql      # 公开会话可见性、引用、要求、交付版本、经验表
    │       └── 028_ai_team_fusion(.pg).sql   # group_kind、user_group_id、pipeline_roles_json
    ├── dashboard/                            # Vite + React 18 前端工程
    │   └── src/pages/OctopBot/               # AiTeamWorkspace、BotChat、GroupRoom 等核心组件
    ├── desktop/                              # Electron 桌面壳与便携版打包
    ├── deploy/                               # Docker Compose 与 Helm / K8s 部署配置
    ├── plugins/                              # 内置插件示例
    └── tests/
        └── test_ai_team_org.py              # 智能组织后端全闭环验证测试
```

---

## 数据模型与核心 API 概览

### 数据库增量迁移（`027` & `028`，支持 SQLite WAL 与 PostgreSQL）

- **`027_ai_team_org(.pg).sql`**：
  - 扩展 `threads`（`project_id`、`visibility`）与 `bot_groups`（`project_id`、预设三角色 ID、`pipeline_stage`、`revision_count`、`max_revisions`、`budget_limit_cents`、`budget_used_cents`、`current_version`）。
  - 新增 `bot_group_citations`、`project_requirements`、`group_requirement_bindings`、`deliverable_versions`、`team_experiences`。
- **`028_ai_team_fusion(.pg).sql`**：
  - 为 `bot_groups` 增加 `group_kind`（`'chat'` / `'task'`）、`user_group_id`（团队隔离作用域）与 `pipeline_roles_json`（`1~N` 自定义角色编排元数据）。
  - 为 `user_invites` 增加 `user_group_id`，支持邀请码绑定目标团队。

### 智能组织核心 API（`/api/octop-bot/ai-team/*`，共 25 端点）

| 分组 | 端点与说明 |
|---|---|
| **工作区与团队角色** | `GET /overview` · `GET /my-teams` · `GET /roles` · `GET /users` |
| **任务与协作消息** | `POST /tasks` · `PATCH /groups/{group_id}` · `POST /groups/{group_id}/messages` · `POST /groups/{group_id}/citations` |
| **我的 AI 与公开溯源** | `GET /my-ai/threads` · `POST /my-ai/threads` · `POST /my-ai/threads/{thread_id}/messages` · `PATCH /threads/{thread_id}/visibility` · `GET /public-threads` · `GET /citations/{msg_pk}/context` |
| **已确认项目要求** | `POST /requirements` · `PATCH /requirements/{req_id}` |
| **交付物与验收锁** | `POST /groups/{group_id}/deliverables` · `POST /groups/{group_id}/deliverables/{version}/approve` · `POST /groups/{group_id}/deliverables/{version}/reject` |
| **团队经验治理** | `POST /experiences/{exp_id}/publish` · `POST /experiences/{exp_id}/disable` |
| **模型与演示沙箱** | `GET /llm-config` · `PUT /llm-config`（管理员） · `POST /llm-config/test`（管理员） · `POST /seed-demo`（管理员 + `OCTOP_DEMO_MODE=1`） |

---

## 快速开始

### 前置环境

- **Python**: 3.12+（推荐安装 [`uv`](https://docs.astral.sh/uv/)）
- **Node.js**: 20+ 与 `npm`

### 方式一：全栈开发模式（推荐，完整融合工作台）

```bash
cd octop-bot

# 1. 安装后端与前端依赖
uv sync
cd dashboard && npm install && cd ..

# 2. 并行启动后端（默认 8088）与前端 Vite 开发服务器
make dev

# 也可分别启动：
# make dev-backend   # 等价于 uv run octop run
# make dev-frontend  # 等价于 cd dashboard && npm run dev
```

生产构建（将前端产物输出至 `octop-bot/src/octop/dashboard/` 并打包 Python Wheel）：

```bash
cd octop-bot
make build-frontend   # 仅构建前端静态资源
make build            # 构建前端 + Python wheel
```

### 方式二：轻量本地演示模式（零配置体验智能组织闭环）

无需配置外部数据库或 LLM Key，单条命令即可启动独立演示服务（基于本地 SQLite `.ai_team_demo.db` 持久化，支持多角色切换与无 Key 确定性降级）：

```bash
cd octop-bot
uv run python run_ai_team_demo.py
# 启动后访问：http://127.0.0.1:8765/octop-bot
```

### 方式三：Docker / Kubernetes / Electron 桌面端

- **容器与集群部署**（Docker Compose / Helm Chart）：参见 [octop-bot/deploy/README_CN.md](octop-bot/deploy/README_CN.md)
- **Electron 独立桌面客户端与便携版**：参见 [octop-bot/desktop/README.md](octop-bot/desktop/README.md)

---

## 常用环境变量

更多完整变量说明见 [octop-bot/.env.example](octop-bot/.env.example)：

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `OCTOP_PORT` | `8088` | 后端 HTTP 服务监听端口 |
| `OCTOP_BIND_HOST` | `0.0.0.0` | 服务绑定地址 |
| `OCTOP_HOME` | `~/.octop` | 运行时数据与默认 SQLite 数据库目录 |
| `OCTOP_DATABASE_DRIVER` / `OCTOP_DATABASE_URL` | SQLite | 可切换为 `postgresql` 与连接串 |
| `OCTOP_DEMO_MODE` | 未启用 | 设为 `1` 时才允许管理员调用 `POST /api/octop-bot/ai-team/seed-demo` |
| `OPENAI_API_KEY` / `DASHSCOPE_API_KEY` | 空 | 可选模型供应商凭证（也可在前端工作台或管理后台配置） |

---

## 测试与质量门禁

```bash
# 智能组织后端专项闭环测试（迁移、隔离、溯源、熔断、经验版本）
cd octop-bot
uv run pytest tests/test_ai_team_org.py

# 智能组织前端融合单元测试
cd octop-bot/dashboard
npx vitest run src/pages/OctopBot/AiTeamWorkspace.fusion.test.tsx

# 后端全量质量门禁（格式化 + Ruff + Mypy + 非 live 单测）
cd octop-bot
make all

# 前端代码检查与全量测试
cd octop-bot/dashboard
npm run lint && npm run test
```

---

## 相关文档

- [系统架构交互全景图](docs/project-architecture.html)
- [Octop-Bot 与智能组织工作台融合规范文档（v1.1）](docs/octop-bot-integration-spec.md)
- [基于 octop-bot 的智能组织协作平台 MVP 落地方案](docs/基于octop-bot的智能组织协作平台MVP方案.md)
- [智能组织核心工作区设计资产包说明](design/README.md)
- [Octop Bot 原生说明文档](octop-bot/README.md)
- [部署指南（Docker / Helm）](octop-bot/deploy/README_CN.md)｜[桌面客户端说明](octop-bot/desktop/README.md)

---

## 开源协议

- 本仓库（`oteam`）根目录采用 [Apache License 2.0](LICENSE) 开源协议。
- 子目录 [`octop-bot/`](octop-bot/) 保留其原 [MIT License](octop-bot/LICENSE)。
