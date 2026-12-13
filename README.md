# Oteam

**基于 Octop-Bot 融合构建的多人多智能体智能组织协作平台**

![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
![React](https://img.shields.io/badge/React-18%20%7C%20TypeScript%20%7C%20Vite-61DAFB?logo=react&logoColor=111)
![Database](https://img.shields.io/badge/Database-SQLite%20WAL%20%7C%20PostgreSQL-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/License-Apache--2.0-2EA44F)

**Oteam** 以 [`octop-bot/`](octop-bot/)（源自 `TencentCloud/Octop` v1.0.3-beta.7）全栈能力为底座，以**「零模式切换」**方式将**智能组织协作工作台（ai-team）**与原生单 Bot 对话、自由多 Bot 群聊、云端工作区、知识库、技能包及运维控制面融为一体。前端工作台与登录/引导品牌已焕新为 **Oteam / Oteam Bot**。

---

## 核心能力与设计亮点

### 1. 零模式切换三空间融合工作台

工作台与原生 `/chat` 及 `/octop-bot` 路由深度融合，支持 `/octop-bot/groups/:groupId` 与 `/chat/:agentId/:threadId?` 深链直达，不设割裂的模式开关：

- **个人对话与团队桥接（`/chat`）**：原生全功能 AI 对话（斜杠命令、HITL 审批、执行轨迹、文件工作区、语音与多 Bot 群聊），内嵌无感流转桥接——支持单条消息、多选组合或正文划词一键「记为团队要求」或「交给团队做成任务」，并与工作台实时共享当前团队上下文与 5 步全程引导进度。
- **团队任务工作台（`/octop-bot`）**：三栏式常驻协作空间
  - **组织全景看板**：围绕**待处理 / 进行中 / 已完成**三态收敛展示任务流，支持向同事发起快捷决策卡片一键回复、协作者一键签字确认、归档筛选与多格式附件解析（PDF / Word / Excel / PPTX / Markdown / CSV）。
  - **AI 分工协同流（中栏）**：支持 `1~N` 自定义角色动态编排（内置「规划 AI → 执行 AI → 检查 AI」默认模板、原生专家与外部 CLI 执行引擎），支持绑定 Git 仓库 / 本地目录 / 服务端目录作为任务级隔离代码工作区，实时推送阶段进度与 `draft_delta` 流式草稿，并对要求变更推送告警与一键同步重跑。
  - **交付物审阅与三道执行拦截（右栏）**：支持可折叠（`Alt+]` / `Ctrl+\`）及拖拽调宽的 Markdown 正文与结构化表格/段落视觉 Diff（「只看改动」）、引用原文溯源抽屉、协作者会签锁、高风险动作勾选确认、批准后 **8 秒可撤回倒计时**与执行中紧急停止/回滚。
- **团队要求与经验库（`/octop-bot/experiences`）**：统一管理项目硬性要求与团队可复用经验（支持新建、修订、停用与变更影响任务自动告警），在后续同类任务中自动注入并记录版本溯源快照。

### 2. 安全治理与工程防回归机制

- **全量真实鉴权与统一异常契约**：`/api/octop-bot/ai-team/*` 全部 **53 个端点**均接入真实用户鉴权与细粒度权限守卫；领域输入校验统一映射为结构化 `400 SLASH_BAD_ARGS`（`AiTeamInputError`），`/seed-demo` 仅在管理员且显式开启 `OCTOP_DEMO_MODE=1` 时开放。
- **跨团队物理隔离**：通过 `user_group_id` 与团队成员校验，在领域层与 SQL 查询层对**交付任务、代码源绑定、引用溯源、团队要求与经验**执行严格隔离。
- **强制人工把关与执行保护**：仅指定最终确认人可执行最终批准（越权返回 `403`）；所有协作者确认及待答问题清零前自动锁定通过按钮；内置模型故障角色分级引导与一键重试。
- **机器可执行架构门禁**：后端 `tests/unit/test_architecture_boundaries.py`（强制模块单向分层 DAG、零运行时循环依赖、`src/octop` 100% Mypy 严格函数签名、OpenAPI 模型名唯一性、内部 MCP JSON-RPC 统一封包）与前端 `dashboard/src/architectureBoundaries.test.ts`（禁止组件裸调后端 `fetch`、强制服务端时区格式化、保障弹窗全局主题令牌作用域）均纳入自动化测试与 CI。

### 3. 原生 `octop-bot` 生态完整保留

- 通过 `bot_groups.group_kind`（`'task'` 与 `'chat'`）区分智能组织交付任务与原生自由多 Bot 群聊。
- 完整保留原生知识库、技能包市场、专家市场、连接器与 MCP、全局/云端定时任务、灵策云端工作区、远程桌面/终端/浏览器控制面、统一的 Oteam Electron 桌面客户端及 Docker / Helm 部署方案。

---

## 技术架构与仓库结构

```mermaid
flowchart LR
    FE["前端 Dashboard<br/>React 18 · TypeScript · Vite 6<br/>Ant Design 5 · Less Modules"]
    API["FastAPI 路由层<br/>bot_ai_team.py (53 端点)<br/>+ 原生 octop-bot 路由"]
    DOMAIN["领域与智能体引擎<br/>ai_team_domain/ (11 子模块) · bot_groups<br/>octop-harness / LangGraph · ACP 外部引擎"]
    DB["双引擎持久层<br/>SQLite (WAL) / PostgreSQL<br/>Migrations 001 → 033"]

    FE <-->|"REST + WebSocket / SSE<br/>JWT 鉴权"| API
    API --> DOMAIN
    DOMAIN --> DB
```

```text
oteam/
├── README.md                                 # 本项目说明文档
├── LICENSE                                   # 根仓库 Apache-2.0 开源协议
├── design/                                   # 设计资产与向量角色头像资源
├── docs/                                     # 顶层架构规划、验收账本与历史归档
│   ├── README.md                             # 文档总索引（现行文档 / 实测证据 / archive 归档）
│   ├── Oteam顶层架构与分阶段实施规划.md       # 顶层四入口架构与阶段 1–4 实施总纲
│   ├── oteam双线验收矩阵.md                  # J/V/Q 逐项验收矩阵与缺口追踪
│   ├── oteam双端联调与代码审查.md            # 首轮联调验证账本与审查记录
│   ├── architecture-governance.md            # 系统架构地图、依赖规范、状态所有权与 ADR 记录
│   └── archive/                              # 历史设计稿、阶段计划与排查记录归档
└── octop-bot/                                # 全栈应用主体（FastAPI + React + Electron）
    ├── Makefile                              # 构建、开发、质量检查与发布脚本
    ├── pyproject.toml                        # Python 3.12+ 依赖与严格 Mypy/Ruff 配置
    ├── src/octop/
    │   ├── api/routers/bot_ai_team.py        # /api/octop-bot/ai-team/* 53 端点路由
    │   ├── infra/bot_groups/ai_team_domain/  # 智能组织高内聚领域包（任务/流水线/交付物/协作者/代码源/经验等）
    │   └── infra/db/migrations/              # 001..033 SQLite & PostgreSQL 双引擎迁移
    ├── dashboard/                            # Vite + React 18 前端工程
    │   └── src/pages/OctopBot/               # AiTeamWorkspace、aiTeam/ 子视图、GroupRoom 等核心组件
    ├── desktop/                              # Electron 桌面壳与便携版打包
    ├── deploy/                               # Docker Compose 与 Helm / K8s 部署配置
    ├── plugins/                              # 内置插件示例
    └── tests/
        ├── test_ai_team_org.py               # 智能组织后端全闭环验证测试
        └── unit/test_architecture_boundaries.py # 架构分层、循环依赖与契约自动化门禁
```

---

## 数据模型与核心 API 概览

### 数据库增量迁移（`027` → `033`，支持 SQLite WAL 与 PostgreSQL）

- **`027_ai_team_org` & `028_ai_team_fusion`**：建立公开会话可见性、`bot_group_citations`、`project_requirements`、`group_requirement_bindings`、`deliverable_versions`、`team_experiences` 表，以及 `group_kind`、`user_group_id`、`pipeline_roles_json` 团队任务隔离结构。
- **`030_ai_team_lifecycle` & `031_ai_team_collab_org`**：补齐任务归档生命周期、多成员职责分工、协作者会签、同事提问请求（`human_requests`）、意见冲突裁决与审批后执行倒计时/回滚状态。
- **`032_bot_group_calls` & `033_ai_team_code_sources`**：支持群组内多智能体委托调用审计，以及团队级代码仓库/目录源（`ai_team_code_sources`）与任务级隔离 Git 工作树绑定。

### 智能组织核心 API（`/api/octop-bot/ai-team/*`，共 53 端点）

| 分组 | 核心端点概览 |
|---|---|
| **全景与列表流** | `GET /overview` · `GET /tasks` · `GET /tasks/{group_id}` · `GET /tasks/{group_id}/events`（SSE） · `POST /parse-file` |
| **团队、成员与角色** | `GET /my-teams` · `GET /users` · `PATCH /teams/{team_id}/members/{user_id}` · `GET /roles` · `PATCH /roles/{agent_id}` |
| **代码源与仓库探测** | `GET /code-sources/capabilities` · `GET /code-sources/fs-tree` · `POST /code-sources/probe` · `GET/POST/PATCH/DELETE /code-sources` · `POST /tasks/{group_id}/code-source` |
| **任务生命周期与协同** | `POST /tasks` · `PATCH/DELETE /groups/{group_id}` · `POST /tasks/{group_id}/{archive,pause,resume,retry,set-approver,collaborators,resolve-conflict}` · `POST /human-requests` · `POST /human-requests/{request_id}/reply` |
| **交付物与执行拦截** | `POST /groups/{group_id}/deliverables` · `POST /groups/{group_id}/deliverables/{version}/{approve,reject}` · `POST /tasks/{group_id}/execution/{start-now,cancel-countdown,stop,rollback}` |
| **团队要求与经验库** | `GET/POST /requirements` · `POST /promote-rule` · `PATCH /requirements/{req_id}` · `POST /tasks/{group_id}/requirements` · `POST /tasks/{group_id}/sync-requirement` · `GET/POST /experiences` · `PATCH /experiences/{exp_id}` · `POST /experiences/{exp_id}/{publish,disable}` |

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

### 方式二：Docker / Kubernetes / Electron 桌面端

- **容器与集群部署**（Docker Compose / Helm Chart）：参见 [octop-bot/deploy/README_CN.md](octop-bot/deploy/README_CN.md)
- **Oteam Electron 桌面客户端与便携版**：参见 [octop-bot/desktop/README.md](octop-bot/desktop/README.md)

应用更新统一读取 [Oteam Releases](https://github.com/abluedata/oteam/releases)。软件包安装可在「应用更新」里升级，或运行 `octop update`。桌面客户端使用对应版本的安装包。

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
# 后端架构边界门禁 + 智能组织专项闭环测试
cd octop-bot
uv run pytest tests/unit/test_architecture_boundaries.py tests/test_ai_team_org.py

# 前端架构边界门禁 + 智能组织与对话桥接融合单测
cd octop-bot/dashboard
npx vitest run src/architectureBoundaries.test.ts src/pages/OctopBot/AiTeamWorkspace.fusion.test.tsx src/pages/Chat/hooks/useChatTeamBridge.test.tsx

# 后端全量质量门禁（格式化 + Ruff + Mypy + 非 live 单测）
cd octop-bot
make all

# 前端类型检查、代码规范检查与全量测试
cd octop-bot/dashboard
npx tsc -b && npm run lint && npm run test
```

---

## 相关文档

- [文档总索引](docs/README.md)
- [Oteam 顶层架构与分阶段实施规划](docs/Oteam顶层架构与分阶段实施规划.md)
- [双线验收矩阵](docs/oteam双线验收矩阵.md)｜[双端联调与代码审查](docs/oteam双端联调与代码审查.md)
- [架构降熵与复杂度治理档案](docs/architecture-governance.md)
- [Octop Bot 原生说明文档](octop-bot/README.md)
- [部署指南（Docker / Helm）](octop-bot/deploy/README_CN.md)｜[桌面客户端说明](octop-bot/desktop/README.md)

---

## 开源协议

- 本仓库（`oteam`）根目录采用 [Apache License 2.0](LICENSE) 开源协议。
- 子目录 [`octop-bot/`](octop-bot/) 保留其原 [MIT License](octop-bot/LICENSE)。
