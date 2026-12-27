<div align="center">
  <a href="https://ablue.top/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="octop-bot/dashboard/public/logo_horizontal_white.png">
      <img src="octop-bot/dashboard/public/logo_horizontal_dark.png" width="244" alt="Oteam">
    </picture>
  </a>
  <h1>Oteam · AI 协作工作台</h1>
  <p>在一条对话里安排工作，跟进每位 AI 专家的进度，审阅团队交付的文件和代码。</p>
  <p>
    <strong><a href="https://ablue.top/">官网与视频演示 · ablue.top</a></strong> ·
    <a href="https://github.com/abluedata/oteam/releases">桌面版发布页</a> ·
    <a href="https://oteam.ablue.top/phone">手机端</a> ·
    <a href="docs/README.md">文档中心</a> ·
    <a href="https://github.com/abluedata/oteam/issues">反馈问题</a>
  </p>
</div>

**Oteam** 是基于 Octop 构建的开源、自托管多智能体协作工作台。你可以用它和个人助手 **小 O** 聊天，把具体工作交给专家，或把一段需求发布成需要团队审阅的项目任务。服务可以运行在自己的电脑或服务器上，支持多用户、模型直连和本机执行引擎。

比如上线「订单导出」时，先让产品专家确认普通成员能导出哪些订单，再让测试专家给出验收步骤。你可以在主聊继续安排上线时间，随时点开右侧分栏，核对每个账号应导出的行数和金额。

[快速开始](#快速开始) · [第一次派活](#第一次派活) · [协作方式](#协作方式) · [模型与工具](#模型与工具) · [自托管部署](#自托管部署) · [开发与验证](#开发与验证) · [常见问题](#常见问题)

![小 O 主聊与测试专家分栏并排展示订单导出的验收条件、测试数据和交付清单](docs/images/readme-expert-handoff.png)

*图中使用示例数据。中间是小 O 主聊，右侧是选中任务的专家对话。另见[只读任务拦截示例](验收/精简复测-2026-12-26/desktop-focus.png)和[窄屏界面](验收/精简复测-2026-12-26/light-390.png)。*

## 快速开始

| 你想做什么 | 推荐入口 |
| --- | --- |
| 先看看协作流程 | 打开 [ablue.top](https://ablue.top/) 看演示视频，也可以下载并在浏览器中打开[离线交互示例](docs/verification/xiao-o-flow.html) |
| 在个人电脑上使用 | 从 [Releases](https://github.com/abluedata/oteam/releases) 选择与你的系统和处理器匹配的安装包。如果没有对应版本，可按下面的步骤运行网页版 |
| 从源码运行或参与开发 | [本地启动](#本地启动)，前后端分别运行，支持热更新 |
| 部署给团队 | [Docker Compose](#docker-compose) · [Kubernetes](octop-bot/deploy/k8s/README_CN.md) · [Helm](octop-bot/deploy/helm/octop/README_CN.md) |
| 在手机上跟进任务 | [手机端入口](https://oteam.ablue.top/phone) 需要配对。也可以运行 [Android 本地预览](octop-bot/android/README.md) |

### 本地启动

准备 **Git、uv、Python 3.12、Node.js 和 npm**，推荐 Node.js 24.x 或 22.x（至少 22.13）。下面以 macOS、Linux 或 WSL 为例。第一次试用可以选 SQLite，无需单独安装数据库或消息队列。

```bash
git clone --branch main https://github.com/abluedata/oteam.git
cd oteam/octop-bot
uv sync --locked --python 3.12
npm --prefix dashboard ci
```

在 `oteam/octop-bot/` 下打开两个终端。**终端一**启动后端，使用独立的试用目录，避免和已有的桌面版共用数据。

```bash
OCTOP_HOME="$HOME/.oteam-demo" OCTOP_BIND_HOST=127.0.0.1 uv run octop run
```

**终端二**启动网页。Vite 会把 `/api` 请求转发给后端。

```bash
cd dashboard
npx vite --host 127.0.0.1
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)，实际端口以 Vite 输出为准。可用下面的命令确认后端已经响应。

```bash
curl -fsS http://127.0.0.1:8088/api/health
```

看到 `"ok":true` 表示服务已启动。首次设置完成前，`"db":false` 表示数据库尚未绑定。结束试用时分别在两个终端按 `Ctrl+C`。下次使用相同的 `OCTOP_HOME` 就能继续。

### 首次设置

1. **解锁向导。** 如果页面要求初始口令，在运行服务的电脑上查看 `$HOME/.oteam-demo/octop-login.txt`。该口令用于解锁向导，管理员登录密码在后续步骤设置。
2. **选择数据库并创建管理员。** 个人体验选 SQLite 即可，已有 PostgreSQL 的团队可以填写连接信息。按提示创建管理员并登录。
3. **接入模型。** 可在向导里配置供应商、服务地址和对话模型，或稍后进入「模型配置」完成。密钥只在自己的实例中填写。要运行下方的文本示例，请先启用一个可用的直连对话模型。
4. **确认能够对话。** 打开「消息 → 小 O」，发一句「请用一句话告诉我你能帮我做什么」。收到回复后再尝试派活，便于区分模型配置与任务权限问题。

<details>
<summary>让 AI 助手帮你安装</summary>

把下面这段发给能操作本机终端的助手。

```text
请按 https://github.com/abluedata/oteam 的 main 分支 README「本地启动」安装 Oteam。
先检查 Git、uv、Python 3.12、Node.js 和 npm，保留已有工作区的未提交内容。
用独立数据目录和回环地址运行，若端口冲突请同步调整后端端口与 Vite 代理。
验证 /api/health 和设置页，告诉我实际提交、访问地址、数据位置和停止方式。
管理员密码和模型密钥由我在本机填写。不要把口令贴到对话中，不要开放公网端口。
```

</details>

## 第一次派活

用有看板权限的账号，在「消息 → 小 O」粘贴以下文字。这个例子只需要文本，不需要工作区或附件。

```text
派活：把以下会议记录整理成一张验收清单，列出事项、负责人、截止日和验收依据。
小林周三核对普通成员只能导出本人可见的订单，提交截图。小周周四核对管理员导出的行数和总金额，提交对账表。
上线时间还没有定。请把未知项标为“待确认”，不要自行补日期。
```

在原对话看接单和回报，也可以在「看板 → 小 O 任务」打开任务详情，查看执行进度和交付结果。核对清单时，应该能分清两位负责人的工作，并看到上线时间仍为「待确认」。

| 下一步 | 怎么做 |
| --- | --- |
| 自己选择执行方式 | 单独发送 `派活` 或 `/delegate` 打开配置。快捷指令 `派活：…` 和 `/delegate …` 接收 1–4000 字的纯文本 |
| 指定一位专家 | 在「专家」确认该专家已启用并在运行，然后在小 O 私聊用自然语言点名。例如「请交给文档专家，根据这份清单写一版验收说明」。名称按你的专家列表替换 |
| 核对小 O 准备发送的内容 | 出现「派活确认草案」时，展开原话和引用，核对执行专家、材料、引擎和权限。确认后再到原对话查看回执 |
| 追问专家 | 点「交给…」进入对应分栏。对支持续聊、明确指定一位专家且未挂载工作区的任务，可以补充要求或回答问题。已完成后续做会保留原结果，并创建关联的新一轮 |
| 发布给团队 | 点击「发布任务」，选择项目并确认任务表单。项目成员在看板中跟进分工、审批和验收 |

## 协作方式

### 个人任务与项目任务

| | 小 O 个人任务 | 团队项目任务 |
| --- | --- | --- |
| 适合 | 整理材料、比较方案、让指定专家处理一件事 | 需要分工、代码审阅、返工或负责人验收的工作 |
| 从哪里发起 | 小 O 私聊 | 消息中的发布入口或看板 |
| 谁能看 | 本人的「小 O 任务」和来源对话 | 项目权限范围内的成员 |
| 如何交付 | 结果回到原对话，可查看专家的独立记录 | 按项目配置审阅交付物、提出修改意见、验收 |

小 O 有一条固定主聊。自有专家的「单独对话」和「小 O 移交」分开显示，方便区分你主动问过的问题和专家接手的任务。想找以前的工作，可以在该专家的「任务卡片」里搜索。

### 从需求到文件改动

1. 在「工作区」登记项目目录。第一次建议用测试项目，只选择实际需要的目录并按需点击「授权小o」。这项授权会一直保留到你撤回。
2. 在主聊中点名工作区和目标，例如「请工程专家只读检查演示项目的安装说明，列出缺失步骤和对应文件，先不要改文件」。
3. 逐项核对草案。默认只读。选择「可写」允许任务完成后把副本中的变更合并回原目录。所选模型可能收到任务描述和读取的文件内容。
4. 在「会话」按工作区找到执行记录，在「工作区」核对文件和 Git 差异。如果同一行发生冲突，保留原文件，按回执提供的位置检查任务副本。
5. 如果任务需要多人审批，使用项目任务。负责人可在待验收版本上选中代码行、添加批注并提交返工。提交、推送和部署仍需另外安排。

进一步了解[派活与受控执行](docs/xiao-o-dual-execution.md)、[会话全景](docs/session-panorama.md)和[小 O 协作案例](docs/verification/xiao-o-collaboration-case.md)。导航入口随账号权限和已启用模块变化。

## 模型与工具

| 能力 | 配置与使用 |
| --- | --- |
| 直连对话模型 | 在「模型配置」选择供应商或自定义地址，填入模型 ID 和所需凭据。使用本地模型时，服务地址必须能从 **Oteam 后端所在环境** 访问 |
| 外部智能体 | 可选 Codex、Antigravity 或 [Pi](docs/pi.md)。先在运行后端的系统账号下安装并登录，再到「模型配置 → 对话模型 → 本地 → 外部智能体」检测可用性。检测可能消耗少量模型额度 |
| 专家与材料 | 为专家配置职责和模型。小 O 可以把指定的本轮图片或公开资料交给一位专家。图片需要模型支持，单次最多 4 张图片或 3 个公开来源，具体范围以确认卡为准 |
| 知识与经验 | 在知识库管理可检索的资料，把长期适用的协作约定记入团队要求。资料可见范围由账号和项目权限决定 |
| 浏览器与插件 | [Ego Lite](octop-bot/plugins/plugin-ego-lite/README.md) 可在侧栏预览已授权的浏览器任务并交给人接管。需要单独安装和授权。更多扩展见[插件说明](octop-bot/plugins/README_CN.md) |
| 消息通道 | 需要从其他协作工具收发消息时，参考[连接器](octop-bot/docs/connectors.md)、[Telegram](octop-bot/docs/telegram.md) 和 [Discord](octop-bot/docs/discord-channel.md) |

**数据会发给谁？** 聊天、任务和配置由你的 Oteam 服务管理。选择外部模型或智能体后，请求内容、选定的资料以及获准读取的文件内容可能发给对应供应商。使用共享服务器时，先确认服务账号、工作区范围和外部智能体使用策略。

## 自托管部署

### Docker Compose

先按[本地启动](#本地启动)中的 `git clone` 命令获取源码。使用 Docker 和 Compose 插件即可，无需在宿主机安装前后端依赖。

从仓库的 `octop-bot/` 目录执行。下面用单独的数据目录启动容器。默认 Compose 会在宿主机所有网络接口映射 `8088`，请先限制可访问该端口的来源。仅在本机试用时，推荐上面的[本地启动](#本地启动)。

```bash
export OCTOP_DATA="$HOME/.oteam-docker"
docker compose -f deploy/docker/docker-compose.yml up -d --build
docker compose -f deploy/docker/docker-compose.yml ps
docker compose -f deploy/docker/docker-compose.yml logs --tail=60 octop
```

构建完成后，服务在 [http://127.0.0.1:8088](http://127.0.0.1:8088) 同时提供网页和 API。需要解锁时，查看宿主机 `$OCTOP_DATA/octop-login.txt`。停止服务可执行 `docker compose -f deploy/docker/docker-compose.yml down`。再次启动时，沿用相同的 `OCTOP_DATA`。

### 域名与手机访问

- **官方入口。** [ablue.top](https://ablue.top/) 提供产品介绍和视频演示。[Oteam Mobile](https://oteam.ablue.top/phone) 是手机端页面，使用前需要兼容的电脑端发起配对并确认授权。
- **自己的服务。** 把你控制的域名解析到服务器，在反向代理上配置 HTTPS。将网页和 `/api` 一起转发给 Oteam，支持 WebSocket 升级和流式响应。不要把 Vite 开发端口作为公网入口。
- **手机联调。** 普通 `octop run` 不会自动启动手机中继。可先按[隔离试用](octop-bot/docs/phone-trial.md)验证配对、确认任务范围和撤销设备，再参考[中继部署](octop-bot/docs/phone-relay.md)。也可查看 [Android 工程](octop-bot/android/README.md)。

### 配置、备份与升级

| 设置 | 作用 |
| --- | --- |
| `OCTOP_HOME` | 源码运行的数据根目录，默认 `~/.octop`。本文试用命令改为 `~/.oteam-demo` |
| `OCTOP_DATA` | Compose 的宿主机挂载目录，容器内对应 `/data/.octop` |
| `OCTOP_BIND_HOST`、`OCTOP_PORT` | 后端监听地址与端口。单机只供自己使用时绑定 `127.0.0.1` |
| `VITE_API_PORT`、`VITE_DEV_PORT` | 开发服务器转发的后端端口与网页端口，默认分别为 `8088` 和 `5173` |
| `OCTOP_PUBLIC_BASE_URL` | 服务的公开地址，如 `https://team.example.com`，只填协议、域名和可选端口，不带路径 |
| `OCTOP_DATABASE_DRIVER`、`OCTOP_DATABASE_URL` | 使用 PostgreSQL 时填写 `postgresql` 和数据库连接地址 |
| `OCTOP_ENABLE_API_DOCS` | 设为 `true` 并重启后，提供 [API 文档](http://127.0.0.1:8088/api/docs)和 [OpenAPI JSON](http://127.0.0.1:8088/api/openapi.json) |

配置示例见 [`.env.example`](octop-bot/.env.example)、[配置说明](octop-bot/docs/configuration.md)和 [Compose 文件](octop-bot/deploy/docker/docker-compose.yml)。Compose 的 `.env` 用于变量替换，只有明确传入容器的变量才会生效。`OCTOP_PUBLIC_BASE_URL` 等额外设置可写在挂载数据目录下的 `env` 文件中。

升级前先记下当前 Git 提交或安装包版本。停止写入后备份数据目录、独立工作区和外部数据库。SQLite 用户请完整保留数据目录，PostgreSQL 用户还要单独备份数据库。备份可能含密钥，请限制访问。更新代码或镜像后，沿用原数据目录，依次检查健康接口、已有会话和一条测试任务。回滚时使用与原版本匹配的数据备份。

## 开发与验证

```mermaid
flowchart LR
  Web["Web / Electron"] --> API["FastAPI · HTTP / SSE / WebSocket"]
  CLI["octop CLI"] --> Service["Oteam 服务"]
  API --> Service
  Service --> Team["小 O · 专家 · 项目任务"]
  Service --> DB[("SQLite / PostgreSQL")]
  Team --> Model["直连模型 / 外部智能体"]
  Team --> Files["授权工作区与任务副本"]
```

应用主体在 [`octop-bot/`](octop-bot/)。Oteam 负责产品界面、用户、工作区和协作流程，沿用 Octop 的 `octop` 命令、Python 包名和 `OCTOP_*` 配置前缀。

| 目录 | 内容 |
| --- | --- |
| [`dashboard/src/`](octop-bot/dashboard/src/) | React、TypeScript、Vite 网页端与桌面版共用界面 |
| [`src/octop/api/`](octop-bot/src/octop/api/) | FastAPI 路由、请求校验和流式接口 |
| [`src/octop/infra/`](octop-bot/src/octop/infra/) | 智能体、[任务编排](octop-bot/src/octop/infra/organization/)、会话、权限、数据库和工作区 |
| [`desktop/`](octop-bot/desktop/README.md) · [`android/`](octop-bot/android/README.md) | Electron 客户端与 Capacitor 手机端。桌面端独立使用 Node.js 24 和 pnpm 12.15.0 |
| [`tests/`](octop-bot/tests/) · [`scripts/`](octop-bot/scripts/README.md) | 单元测试、集成测试、架构约束与验证工具 |
| [`deploy/`](octop-bot/deploy/README_CN.md) · [`plugins/`](octop-bot/plugins/) | 部署模板和插件源码 |

安装本地开发依赖后，在 `octop-bot/` 下按需要选择命令。

```bash
# 查看 CLI，安装仓库的提交前检查
uv run octop --help
make install-hooks

# 只验证指定的用户场景
uv run pytest -q -m "not live" tests/integration/test_private_matching_handoff.py
npm --prefix dashboard test -- src/pages/Chat/components/ExpertInbox.test.tsx

# 代码规范、类型与全量测试
make lint-all
make typecheck-all
make test-full

# 构建可由后端直接托管的网页
make build-frontend
```

`make test-full` 运行后端非 live 测试与前端 Vitest。真实账号、设备和在线模型需要另行验证。构建产物写入 `octop-bot/src/octop/dashboard/`，修改界面请编辑 `octop-bot/dashboard/src/`。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| `8088` 被占用，或网页无法连接后端 | 在终端一的启动命令前加 `OCTOP_PORT=8090`，在终端二的 `npx vite` 前加 `VITE_API_PORT=8090`，然后在 `8090` 检查 `/api/health` |
| 重启后又出现初始化向导 | 检查启动账号、`OCTOP_HOME` 或 `OCTOP_DATA` 是否变化。先找到原数据目录，再继续操作 |
| 能聊天，但没有派活入口 | 确认当前是小 O 的私聊、账号有看板权限。使用自然语言交办时还需模型支持工具调用并处于允许执行的模式 |
| 指定专家未接单或确认卡失效 | 检查专家是否正在运行、名称是否唯一、模型和目录授权是否变化。确认草案有效期为 30 分钟，过期后请重新发起 |
| 任务显示完成，主聊里找不到结果 | 打开看板对应任务查看执行记录，区分执行完成、写入原对话和通知送达。先核对已有交付，避免重复派发 |
| 代理或证书配置后仍连不上模型 | 管理员可在「高级设置 → 网络」选择跟随系统、手动代理或直连，按需配置 PEM 格式 CA。「测试连接」检查 `api.github.com`，模型服务需另行检查 |

## 参与贡献

提交前请阅读[工程约定](AGENTS.md)和[架构说明](docs/architecture-governance.md)。建议在分支上完成改动，补充对应测试，再发起 Pull Request。报告问题时请提供系统版本、Git 提交、复现步骤、预期与实际结果，附上脱敏日志。请勿在公开页面粘贴密钥、配对码、内部地址或私人对话。

更多资料见[功能架构图](docs/Oteam功能架构图.drawio)、[验收矩阵](docs/oteam双线验收矩阵.md)、[文档索引](docs/README.md)和[构建命令](octop-bot/Makefile)。

## 开源协议与致谢

Oteam 仓库根目录采用 [Apache License 2.0](LICENSE)。随项目分发的 Octop 上游代码保留 [MIT 许可证和版权声明](octop-bot/LICENSE)。感谢 Octop 及相关开源项目的贡献者。

[Oteam 官网 · ablue.top](https://ablue.top/) · [返回快速开始](#快速开始)
