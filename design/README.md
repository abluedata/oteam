# 智能组织协作平台 · 核心工作区设计资产包

> 本目录由 Figma 云端设计稿自动导出并同步整理，面向 `alison-xx/octop-bot`（基于 `TencentCloud/Octop`）二次开发落地、前端 `/octop-bot` 页面直接替换与团队评审。

## 1. Figma 源文件与在线预览
- **Figma 在线设计文件**：https://www.figma.com/design/AFVzperlMj3SGoLF2kaStL
- **文件 Key**：`AFVzperlMj3SGoLF2kaStL`
- **关键节点索引**：
  - `01 核心工作区 · 待人工验收（主态）`：`node-id=3-2`（原型起点）
  - `02 动态交互态 · 公开对话引用溯源浮层`：`node-id=7-64`
  - `03 动态闭环态 · 验收通过 v2 与经验发布`：`node-id=7-482`
  - `设计规范与组件库`：`node-id=2-30`

> 如需本地 `.fig` 二进制备份，可在 Figma 浏览器/桌面端打开上方链接后，点击左上角菜单 `File → Save local copy...` 保存到本目录即可。

---

## 2. 本地文件目录说明

```text
design/
├── preview.html                          # 离线可交互动态原型（双击浏览器直接打开）
├── README.md                             # 本说明文档
├── screens/                              # Figma 高清导出图
│   ├── 01-核心工作区-待人工验收.png
│   ├── 02-动态交互态-公开对话引用溯源.png
│   ├── 03-动态闭环态-验收通过与经验发布.png
│   └── 04-设计规范与组件库.png
├── tokens/                               # 设计变量（与 Figma Theme Tokens 同步）
│   ├── theme-tokens.json                 # W3C Design Tokens JSON
│   └── theme-tokens.css                  # 可直接引入前端项目的 CSS 变量
└── assets/svg/                           # AI 角色向量头像资源
    ├── avatar-ai-planner.svg             # 规划 AI
    ├── avatar-ai-executor.svg            # 执行 AI
    ├── avatar-ai-checker.svg             # 检查 AI
    └── avatar-ai-assistant.svg           # 成员专属助手
```

---

## 3. 核心交互与动效规范
- **三栏布局（1440px 基准）**：左栏组织导航与任务上下文 `276px`｜中栏 AI 分工协作流 `576px`｜右栏交付物审阅与强制人工验收 `586px`（弹性填充）。
- **Prototype 过渡（`SMART_ANIMATE`）**：
  - 点击公开对话引用卡 / 侧栏依据 / 正文引1角标 → 展开右侧 `520px` 原文溯源抽屉（`EASE_OUT 320ms`）
  - 点击 `验收通过 v2` → 状态/流程/交付物锁定并发布团队经验 `#E-13 v1`（`EASE_OUT 380ms`）
- **实时微动效（Figma Motion / CSS Keyframes）**：
  - `TypingDot_1~3`：交错 `160ms` 延迟，垂直位移动画 `-4px` + 透明度 `0.35 → 1.0`
  - `LiveStepPulse`：待验收状态点呼吸脉冲 `scale 1.0 → 1.35`（`1.2s` 周期）
  - 新回复气泡与经验候选卡：`translateY(10px → 0)` + `opacity(0 → 1)` 错峰入场
