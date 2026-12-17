# Octop Bot

[简体中文](README.md) · [English](README_EN.md)

Octop Bot 是一款运行在 Windows 和 Apple Silicon Mac 上的桌面应用。告诉八爪鱼助手 Chief 你想完成什么，它可以创建分工不同的 Bot，让它们在同一个群里接力工作，你也可以只和一位成员长聊。

## 客户端下载

安装方式按系统选择：

| 你的电脑 | 选择的安装包 | 安装方式 |
| --- | --- | --- |
| Windows x64 | 安装版 EXE | 运行安装向导，完成后打开 Octop Bot。 |
| Windows x64 | 免安装 ZIP | 完整解压到一个文件夹，再打开里面的 `Octop Bot.exe`。 |
| Apple Silicon Mac（M 系列芯片） | 磁盘映像 DMG | 打开 DMG，把 **Octop Bot** 拖入「应用程序」后启动。 |

两个平台均提供 **1.0.3-beta.7**，并内置 Python 和本地 Octop 服务。

## 加入微信交流群

想和其他用户聊聊 Octop Bot 的用法？用微信扫描下方二维码加我为好友，申请时备注「Octop Bot」。通过后，我会邀请你加入交流群。

<img src="docs/assets/octop-bot/wechat-community.png" alt="扫码添加 Octop Bot 项目维护者为微信好友" width="260" />

## 第一次使用

1. **打开工作区。** 首次启动后点击「开始使用」。进入本机工作区，你会在团队通讯录里看到自己的 Chief。
2. **连接聊天模型。** 在「账号与模型」连接自己的云服务、自定义兼容地址或本机模型。「稍后配置」可以先浏览团队，发消息前再连接模型。
3. **把第一条消息交给 Chief。** 新手引导会带你认识私聊和分组。选择建团队、做计划或分配工作的示例，点「在 Chief 对话中编辑」。修改草稿后点发送。以后可从通讯录底部的「账号与模型 → 新手引导」重新打开。

如果想试试城市编辑部的例子，可以把这段文字贴给 Chief，再换成你自己的项目。自动建队需要使用支持工具调用的模型。

> 请帮我创建「周末城市指南」群。邀请一位调研员核对路线，一位编辑写开篇，一位设计师画地图。第一期是 90 分钟的河岸散步，请先给我三个候选站点。

## 让团队一起工作

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 和某位 Bot 继续聊 | 单击通讯录成员即可恢复最近私聊。点击对话顶部的名字可打开资料，调整头像、角色或模型。工作中可用 `/side` 私下追问。 |
| 让几位成员一起交付 | 在「＋」中新建群聊，或请 Chief 建群。在群中发需求，用 `@` 点名成员。复杂任务可以在 Goal 里约定验收条件、阶段和负责人。 |
| 整理项目成员 | 右键通讯录空白处新建分组或批量移组；右键成员可移入已有分组。右键分组标题可以改名、设置颜色、调整顺序，或用组内 Bot 发起群聊。解散分组会保留成员和聊天。 |
| 找回上次说过的话 | 按 `Ctrl+K`（Mac 用 `⌘K`）搜索成员和分组。切到「历史私聊」，输入标题或消息关键词，可回到原会话。 |

### 换成自己的项目

| 工作场景 | 可以怎样开场 | 最后看什么 |
| --- | --- | --- |
| 项目复盘 | 在群里附上会议记录，让记录员摘出决定和待办，复核员核对负责人和日期。 | 得到一张带原文依据的清单，材料未写清的事项标为「待确认」。 |
| 工作日晨会 | 把最新工作记录交给简报 Bot，在它的资料面板设置工作日定时任务，分别整理昨日进展、今日优先和待跟进问题。 | 读完简报可以继续追问。本机调度需要保持 Octop 服务运行。 |

Windows 独立版默认将本机工作区保存在 `%USERPROFILE%\.octop-bot`。群文件、共享笔记、头像设置和电脑控制等操作见[使用指南](docs/octop-bot.md)。

## 从源码运行

准备 Git、uv、Node.js 24 和 pnpm 12.15.0。在 Windows PowerShell 中运行以下命令。

```powershell
git clone https://github.com/alison-xx/octop-bot.git
cd octop-bot
uv sync --frozen --python 3.12 --extra browser --extra computer-use --extra desktop
npm --prefix dashboard ci
pnpm --dir desktop/src install --frozen-lockfile
.\desktop\src\scripts\run-dev.ps1 -Bot
```

脚本构建 Electron，并启动本地 Octop 服务和前端开发服务器。开发版使用独立数据目录 `desktop/src/.dev-runtime/windows/bot-home`。

### 构建 Windows x64 安装包

在已装好上述依赖的 Windows x64 环境中，从仓库根目录运行以下命令。

```powershell
uv run --frozen python desktop/src/scripts/package-windows.py
```

脚本编译前端、构建 Octop wheel，并随包附上 Python 运行时。安装程序、免安装 ZIP 和解包后的客户端位于 `desktop/src/release/octop-bot/`。发布带 Authenticode 签名的版本时，先把环境变量 `OCTOP_BOT_SIGN_CERT_SHA1` 设置为发布者在 Windows 证书存储中的证书指纹。打包程序使用 SHA-256 和 RFC 3161 时间戳签署客户端、卸载程序和安装程序。

## 源码与许可

| 目录 | 内容 |
| --- | --- |
| [desktop/src](desktop/src/) | Electron 主进程、预加载脚本、启动与打包 |
| [dashboard/src/pages/OctopBot](dashboard/src/pages/OctopBot/) | 通讯录、群聊与账号设置界面 |
| [src/octop](src/octop/) | Python 服务、会话与定时调度 |
| [tests](tests/) | 后端单元与集成测试 |

项目保留上游 Octop 的提交历史和 MIT 许可证。部分角色图形改编自 DS Bot，公式渲染使用了 Deep View 的代码。[上游 Octop](https://github.com/TencentCloud/Octop/tree/976803d6292dfb2e28e525823aa28d2e33a755a8) · [MIT 许可证](LICENSE) · [DS Bot 声明](dashboard/public/licenses/ds-bot.txt) · [Deep View 声明](dashboard/public/licenses/deep-view.txt)
