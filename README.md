# Oteam

Oteam 是一个可以自己部署的 AI 协作工作台。你可以在「消息」里和个人助手 **小o** 或其他专家聊天，把一段对话交给团队做成任务，再到「看板」查看进度和审阅结果。

## 选一种安装方式

| 你想做什么 | 从这里开始 |
| --- | --- |
| 在自己的电脑上先试一遍 | [本地启动](#本地启动) |
| 部署到常开的电脑或云服务器 | [Docker Compose 部署指南](octop-bot/deploy/docker/README_CN.md) |
| 使用桌面客户端 | 先看 [Oteam Releases](https://github.com/abluedata/oteam/releases) 有没有适合你系统的安装包；没有的话可先用网页版，或参考[桌面构建说明](octop-bot/desktop/README.md) |

### 本地启动

需要 **Git、Python 3.12、uv、Node.js 20+ 和 npm**。下面以 macOS、Linux 或 WSL 为例。

```bash
git clone --branch main https://github.com/abluedata/oteam.git
cd oteam/octop-bot
uv sync --python 3.12
npm --prefix dashboard ci
```

在上述目录打开两个终端，分别运行：

```bash
# 终端 1：启动后端
OCTOP_BIND_HOST=127.0.0.1 uv run octop run
```

```bash
# 终端 2：启动网页
npm --prefix dashboard run dev -- --host 127.0.0.1
```

打开 [http://localhost:5173](http://localhost:5173)；如果 Vite 显示了其他端口，以终端输出为准。第一次打开时，按页面引导创建管理员，再配置一个可用的模型。后端默认端口是 `8088`，可用 [健康检查](http://localhost:8088/api/health) 确认服务是否已启动。

要让手机通过域名访问，请用[自托管部署指南](octop-bot/deploy/README_CN.md)，配置 HTTPS 和访问控制。上面的本地启动命令只供本机试用。

## 当前界面

<img src="docs/images/readme-android-messages.jpg" width="340" alt="Oteam Android 消息页，底部是消息、会话、工作区、看板和更多">

*Android v1.0 当前源码的本地预览截图，使用项目自带的演示数据。*

网页版和桌面版把这几个入口放在侧边栏。「会话」右侧可以打开工作区抽屉，「工作区」一级菜单则是完整的文件管理页。

### 第一次打开后，去哪儿？

| 入口 | 用来做什么 |
| --- | --- |
| **消息** | 和小o、专家聊天。点专家旁的箭头展开历史；也可以从聊天发布任务。 |
| **会话** | 按工作区查看执行会话；可在右侧打开文件树和 Git 变更，不用离开会话。 |
| **工作区** | 添加项目目录，查看文件、Git 变更和预览。 |
| **看板** | 跟进团队任务，查看交付物并处理需要人工确认的操作。 |

想走一遍最短流程：先在「消息」给小o发一句话，再试着把一段聊天发布成任务，然后在「看板」看结果。

## 给 AI 的安装指南

复制下面这段给你的 AI 助手：

```text
请在当前电脑上本地安装 Oteam（https://github.com/abluedata/oteam 的 main 分支）。
先检查 Git、Python 3.12、uv、Node.js 20+ 和 npm；如果已有检出目录，先确认分支和未提交改动，不要覆盖。
按 README「本地启动」安装依赖并启动前后端，只监听本机。检查 /api/health，再打开网页确认登录或设置页出现。
最后告诉我访问地址和实际运行的 Git 提交。遇到管理员设置、模型凭证或需要联网公开的操作时，告诉我下一步，不要代填密钥或开放端口。
```

## 架构一图看懂

```mermaid
flowchart LR
  UI["网页 / 桌面 / Android"] --> API["Oteam 服务<br/>消息 · 会话 · 工作区 · 看板"]
  API --> WORK["执行<br/>小o、专家或外部执行器"]
  API --> DATA["保存<br/>聊天、任务与配置"]
  WORK --> MODEL["模型<br/>本机或云端"]
```

手机和网页是操作入口。任务由服务端调度，结果和记录也保存在服务端；需要人工确认的操作在看板处理。

## 开发与部署资料

- [文档总索引](docs/README.md)：产品架构、验收和历史设计。
- [工程架构](docs/architecture-governance.md) · [验收矩阵](docs/oteam双线验收矩阵.md)。
- [部署指南](octop-bot/deploy/README_CN.md) · [环境变量](octop-bot/.env.example)。
- 应用主体在 [`octop-bot/`](octop-bot/)，前端在 [`octop-bot/dashboard/`](octop-bot/dashboard/)，后端使用 FastAPI，支持 SQLite 和 PostgreSQL。构建和测试入口见 [Makefile](octop-bot/Makefile)。

## 开源协议

本仓库采用 [Apache License 2.0](LICENSE)。基于 [TencentCloud/Octop](https://github.com/TencentCloud/Octop) 的 `octop-bot/` 子目录保留原 [MIT License](octop-bot/LICENSE)。
