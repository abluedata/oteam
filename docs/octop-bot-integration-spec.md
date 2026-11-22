# Octop-Bot 与智能组织工作台融合规范文档（v1.1 · 双审查修订定稿版）

> **文档状态**：已完成「智能组织保真审查」与「原生能力防遗漏审查」双独立代码级核验并全部闭环修订（暂不进入代码开发，待确认后按 4 阶段实施）  
> **技术底座**：纯 `alison-xx/octop-bot` 全栈（FastAPI + SQLite/PostgreSQL 双引擎 + React 19 + Ant Design + Vite）  
> **适用范围**：`d:/workspace/agent/ai-team/octop-bot` 前后端融合升级

---

## 1. 融合总目标与不可妥协红线

### 1.1 两大核心红线
1. **当前智能组织页面 100% 完好**：已定稿验证的 [ai_team_app.html](file:///d:/workspace/agent/ai-team/octop-bot/ai_team_app.html) 与 [ai_team.py](file:///d:/workspace/agent/ai-team/octop-bot/src/octop/infra/bot_groups/ai_team.py) 的全部视觉框架、字号阶梯、4 大主视图、单行 5 态任务流、可折叠/拖拽 3 页签右栏、实时执行进度板、`#M-xxx` 溯源抽屉、5 步新需求引导、`human_only` 验收锁、2 轮/预算熔断、8 字段经验治理与 4 域跨团队物理隔离，**一项不得降级、变形或丢失**。
2. **原生 `octop-bot` 附加能力一个不丢**：原生 `octop-bot` 的 **73 个后端路由模块 + 4 个路由子包**、**14 个顶级前端页面**、**`OctopBot/` 目录下全部 71 个组件/文件** 均须在融合后保持完整可达、可用、不静默报错。

### 1.2 已确认的产品决策
- **直接融合，不设模式切换开关**：取消 [OctopBot/index.tsx](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/pages/OctopBot/index.tsx) 中临时的 `aiTeamMode` 开关与早返回分支；经典单 Bot 对话 (`BotChat`) 与多 Bot 群聊 (`GroupRoom`) 按容器语义直接融合进「我的 AI」与「任务工作台 / 自由群聊」。
- **主界面保持极简收敛，附加能力统一收纳**：定时任务、本地电脑授权、云端工作区、用量与钱包、知识库、技能包、系统设置等原生附加能力**不提升为一级常驻入口**，统一收纳于**左栏底部「🧰 Bot 工具箱」抽屉**与**任务/Bot 顶部轻量能力条**中。
- **自定义角色与默认系统提示词**：彻底解除写死的三角色约束，接入原生 `agents` + `experts`，支持自定义任意角色名称、形象与默认 `system_prompt`，发起任务时可任选 `1~N` 个角色编排执行（原「规划 → 执行 → 检查」三角色仅作为内置默认预设模板保留）。
- **纯净技术栈边界**：100% 基于 `alison-xx/octop-bot` 原生生态演进，不引入任何外部框架或非原生子项目。

---

## 2. 统一信息架构与页面布局规范

### 2.1 画布与视觉硬性约束（严格继承定稿基准）
- **画布外框与留白**：
  - 外层容器占满视口（`height: 100dvh` / 在 `MainLayout` 的 `FULLSCREEN_PATHS` 中为 `height: 100%`），`overflow: hidden`，四周保留呼吸感边距 `padding: clamp(10px, 1.3vh, 16px) clamp(12px, 1.4vw, 22px)`，保留柔和氛围光晕层（浅色模式默认启用，暗色模式自动降低不透明度以契合 `ThemeContext`）。
  - 主工作区窗口 `.app-window`：`width: 100%; max-width: 1880px; max-height: 1030px; flex: 1; min-height: 0; overflow: hidden; border-radius: 24px;`。
  - **零外层滚动条**：页面根容器严禁出现滚动条，所有纵向滚动严格收敛在左栏列表、中栏消息流、右栏正文区及弹窗/抽屉内部（仅 `@media (max-height: 540px)` 极端矮屏放行保底滚动）。
- **固定字号阶梯（严禁添加密度切换开关）**：
  - 正文（消息气泡、交付物 Markdown、输入框、团队对话正文）：**`14px`**（行高 `23px–24px`）。
  - UI 控件与列表主标题（导航卡、右栏页签、按钮、单行任务名称、引用摘录、Toast）：**`13px–13.5px`**；栏标题 `16px–18px`。
  - 元信息与状态徽章（状态文字、计数胶囊、步进条、预算条、底部入口标签）：**`12px`**。
- **响应式断点与顶栏收敛**：
  - `> 1380px`：左栏 `284px`，右栏 `clamp(480px, 43vw, 780px)`，三栏并排。
  - `<= 1380px`：左栏 `256px`，右栏 `clamp(410px, 42vw, 540px)`。
  - `<= 1140px`：左栏 `236px`，右栏 `clamp(360px, 43vw, 460px)`；顶栏状态胶囊 `#stagePill` 隐藏，`[角色与提示词库]` 按钮自动收折为图标胶囊，防止顶栏换行挤占主工作区高度。
  - `<= 920px`（含移动端 `useIsMobile()`）：右栏展开时自动降级为绝对定位浮层抽屉（`width: min(500px, calc(100% - 24px))`），折叠条宽 `38px` 且首次加载默认折叠、禁用拖拽调宽；移动端下左栏降级为 Antd `Drawer`，由中栏左上角汉堡按钮 `onOpenList` 唤起。
- **Top-center 穿透 Toast 与层级**：
  - `position: fixed; top: 14px; left: 50%; transform: translateX(-50%); pointer-events: none; z-index: 1120`（**必须高于 Antd Modal/Drawer 默认 `z-index: 1000`**，防止弹窗内提交提示被遮罩挡住）；`tourDock` 层级对齐 `overlayLayers.ts` 并在弹窗打开时自动退让不遮挡操作区。

### 2.2 融合后三栏结构与入口分配

```text
+---------------------------------------------------------------------------------------------------+
| 顶部轻状态栏 (max-width: 1880px)                                                                   |
| [团队切换器 ▼(含创建/管理团队)] [角色与提示词库] [动态状态胶囊 #stagePill] | [Cmd+K] [🧭 新需求引导] [模型/账号] |
+----------------------+---------------------------------------------------+------------------------+
| 左栏 (284px)         | 中栏 (minmax(0, 1fr))                             | 右栏 (480~780px 可折叠)|
|----------------------|---------------------------------------------------|------------------------|
| 用户头像·姓名·岗位·团队| [任务头部] 任务名 + 5态胶囊 + 负责人 + 参与角色     | [右栏头] 版本选择 ▼    |
| [+ 新建任务]         |   右侧轻量图标: [群文件][群记忆][外部渠道*][群设置]|   [导出.md][折叠 Alt+]]|
|----------------------|---------------------------------------------------|------------------------|
| 2×2 核心导航入口:    | [单行阶段步进条] 角色1 → 角色2 → ... → 验收态      | [3 聚焦页签]           |
| • 任务工作台 (进行数)|---------------------------------------------------| • 交付物正文           |
| • 我的 AI   (线程数) | [中栏主内容区]                                     | • 经验与审计 (角标)    |
| • 团队对话  (公开数) |  - 任务工作台(group_kind='task'):                 | • 关联依据   (角标)    |
| • 团队经验  (候选数) |      智能组织协同流 + #M-xxx引用卡 + 告警/熔断    |------------------------|
|----------------------|  - 自由多Bot群(group_kind='chat'): 原生 GroupRoom | 正文渲染 / 行级 Diff   |
| 团队任务流 (单行极简)|  - 我的 AI (宽视图): 左(Bot目录/分区/自由群入口) + | 溯源行 .prov-line      |
| • 任务名称   待测试  |      右(直接挂载原生 BotChat + 公开/确认需求插槽)  | 实时阶段进度板(执行中) |
| • 任务名称   进行中  |  - 团队对话 (宽视图): 项目筛选+搜索+公开卡片+溯源  | 候选经验轻提示         |
| • 任务名称   待补充  |  - 团队经验 (宽视图): 4态筛选+8字段治理/审核/停用  |------------------------|
| • 任务名称   已完成  |---------------------------------------------------| [底部 human_only 验收] |
|----------------------| [底部输入区] 上传 | @角色 | +引用团队对话 | 跨Bot引用 | [退回修改(n/2)][批准✓] |
| 预算条 + 关联依据 N项|                                                   | (已批准态显示退回重修)  |
| [🧰 Bot 工具箱 ▾]    |                                                   |                        |
+----------------------+---------------------------------------------------+------------------------+
```
*(注：`*` 外部渠道图标按 `userCan(user, "channels")` 动态门控；`group_kind='chat'` 自由多 Bot 群不显示右栏交付物区，占满中右宽区)*

---

## 3. 当前智能组织页面 100% 保真规范

### 3.1 左栏保真项
1. **4 个固定主入口**（2×2 网格，保留对应语义圆点与实时计数）：
   - `任务工作台`（蓝点，计数为 `group_kind === 'task' && pipeline_stage !== 'approved'` 的任务数）
   - `我的 AI`（紫点，计数为个人 Bot/项目会话数）
   - `团队对话`（绿点，计数为当前选中团队内公开对话数）
   - `团队经验`（琥珀点，计数为 `status === 'candidate'` 候选数，>0 高亮）
2. **团队任务流单行极简结构**：
   - 仅列出 `group_kind === 'task'` 的交付物任务（**严禁将原生自由群聊 `group_kind === 'chat'` 混入此列表**）。
   - 严禁出现 2×2 拼图头像、时间戳、消息摘要或未读红点。
   - 每行严格只显示：`选中态左竖条 (3.5px×18px)` + `任务名称 (单行省略)` + **`5 种收敛状态`**。
   - **5 种收敛状态与后端 `pipeline_stage` 强映射**：

| 后端 `pipeline_stage` | 前端展示文案 | 语义色 | 说明 |
|---|---|---|---|
| `planning` / `executing` / `checking`（及兜底） | **`进行中`** | `var(--accent-blue)` | AI 正在按自定义角色流水线规划、执行或检查 |
| `need_info` | **`待补充`** | `var(--accent-amber)` | 缺少关键目标或背景，等待成员补充后自动推进 |
| `awaiting_human` | **`待测试`** | `var(--accent-amber)` | 已生成新版交付物，等待负责人测试与人工验收 |
| `approved` | **`已完成`** | `var(--accent-green)` | 负责人已完成 `human_only` 验收并锁定版本 |
| `halted` | **`已熔断`** | `var(--accent-red)` | 达到修订轮次上限或预算上限，等待人工接管 |

3. **左栏底栏紧凑结构**：
   - 保留 `AI 预算上限` 进度条（`>=90%` 红、`>=70%` 琥珀、其余蓝）与 `关联可溯源依据 N 项 | 查看 ›`（点击自动切回任务工作台、展开右栏并切到「关联依据」页签）。
   - 在预算条下方紧贴增加一行轻量按钮 **`🧰 Bot 工具箱`**（点击滑出收纳抽屉）。

### 3.2 中栏保真项
1. **任务协同流主视图（严禁用 `<GroupRoom />` 整块替代）**：
   - 智能组织任务（`group_kind === 'task'`）中栏继续由智能组织协同流主导渲染，完整保留人类消息、AI 角色消息、依据变更告警（`system:req_alert` 琥珀框）、熔断保护（`halt:*` 红框）、动态 `@角色名` 高亮与动态底部提示行（`approved` 归档提示、`halted` 接管红框、`awaiting_human + 候选经验` 跳转行、`need_info|executing` 补充引导）。
   - 底部输入区保留：当前登录人身份标识、文件上传（兼容 `.txt/.md/.csv/.json` 及原生 `uploads.py` 附件）、动态 `@角色` 快捷选择器、`+ 引用团队对话` 弹窗（`bot_group_citations`）以及原生跨 Bot 历史引用入口（`ReferenceDialog`），**两者并存互不覆盖**。
2. **动态 `1~N` 角色实时执行阶段进度板（`.exec-stage-card`）与 4 大触发场景**：
   - 进度板与单行步进条动态读取 `group.pipeline_roles`（默认三角色模板呈现 `1. 规划 AI → 2. 执行 AI → 3. 检查 AI`；自定义 `1~N` 角色按序呈现）。
   - 4 类触发场景完整保留：① 新建任务渐进播报（支持跳过动画；真实 SSE/WS 流式开启时由真实阶段事件驱动，本地降级时由定时器渐进播报）；② `executing` 状态常驻进度板及 `▶ 完成执行并提交检查` 一键推进按钮；③ `need_info` / `executing` 状态下发消息或传附件自动推进并生成新版交付物；④ `退回修改` 触发自动修订进度板。
3. **`#M-xxx` 引用溯源卡片与全局 `540px` 溯源抽屉**：
   - **去硬编码挂载规则**：引用卡不再写死挂载在 `agent_id === 'ai-executor'` 下方，改为挂载在**首个正文产出阶段消息**（`slot` 为 `stage-2:*` / `seed:exec`，若无则挂载于首个非系统 AI 消息下方），彻底避免自定义角色任务引用卡消失。
   - 卡片标注 `已确认项目要求 / ⚠️ 已修订 vN / ⚠️ 已撤回`；点击弹出 `540px` 抽屉展示 `seq-2 ~ seq+2` 上下文、目标消息蓝框高亮、知识分层条、引用任务数；旁观者强制显示只读锁，原所有者显示「修订/撤回要求」按钮。
4. **公共频道（团队对话）与 Tier-2 变更联动**：
   - 项目筛选 + 180ms 防抖关键词搜索；权限标签（`已确认项目要求 vN` / `要求已撤回` / `AI 建议 · 非约束` / `真人工作记录`）与只读标识。
   - 修订/撤回要求自动向所有非 `approved` 在途关联任务推送 `system:req_alert` 告警并置 `stale_alerted = 1`。
5. **5 步「开发新需求」流程引导（`🧭 新需求引导`）—— 生产安全化升级**：
   - **严禁生产清库**：`POST /seed-demo` (`reset_demo_data`) 仅在服务端显式开启 `OCTOP_DEMO_MODE=1` 时生效；**生产环境下引导绝不清空 `threads` / `bot_groups` 等全站表**，而是直接基于当前登录用户所在团队运行。
   - **去硬编码身份与防空会话**：移除引导代码中 `switchUser(1)` 写死逻辑；步骤 1 一键协助若检测到当前用户尚无个人项目会话，自动调用 `POST /my-ai/threads` 创建引导会话后继续。
   - **稳定语义锚点协议**：所有引导高亮目标统一绑定 `data-tour-target` 属性（`nav-myai`、`confirm-req-btn`、`new-task-btn`、`reject-btn`、`approve-btn`、`rtab-audit`、`publish-exp-btn`），替换脆弱的 DOM 类名选择器；最小化浮标文案统一修正为 `引导进度 X/5`。

### 3.3 右栏保真项
1. **可折叠与拖拽调宽**：
   - 触发方式：右栏头部折叠钮、快捷键 `Alt+]` / `Ctrl+\` / `Cmd+\`（仅 `tasks` 视图生效）、折叠条（`42px`，窄屏 `38px`，内含展开图标 + 脉冲状态点 + `vX`/空胶囊 + 竖排文字「展开交付物审阅」）与中栏头部 `展开交付物 · vX` 按钮；折叠态持久化于 `localStorage`。
   - 左侧 `7px` 热区拖拽调宽（`> 920px` 生效，钳制 `[340px, 62% 窗口宽]`，窗口 `resize` 时自动重钳制）+ 双击还原默认宽度并持久化。
   - 切换任务时自动重置 `diffVisible = false`、`rightTab = 'doc'`。
2. **右栏头部与 3 个聚焦页签**：
   - 头部包含：多版本 `<select>` 下拉、**`导出 .md` 按钮**（导出 `<title>-v<version>.md`）、折叠按钮。
   - **`交付物正文`**：无框白底 `.doc-canvas`、实时阶段进度板（如有）、标题 + 页数/自检徽章 + `对比 v(N-1) 变更` 按钮、**溯源行 `.prov-line`**（`溯源引用 N 处` / `应用经验 #E-xx vN` 均支持点击直开抽屉或跳转「关联依据」）、正文渲染（含通用修订块 `.rev-block` 样式与行级 Diff + SHA256）、内联引用药丸、待审核候选经验轻提示。
   - **`经验与审计`**（带候选经验琥珀角标）：本任务 8 字段经验审核/编辑/停用/重启用 + 历史版本与验收审计列表（点击行可切版本并跳回 `doc` 页签）。
   - **`关联依据`**（带计数角标）：`+ 引入团队公开对话`、关联对话卡、已应用经验快照卡。
3. **版本锁、已批准退回重修、熔断与空态容错**：
   - `human_only` 负责人专属锁（非负责人显示 `🔒`，后端 403）；切换非最新版时锁定验收栏并提供「切回最新版 vX」；新版生成自动使旧 `approved` 版本变为 `superseded`。
   - **已批准态支持「退回重修」**：当任务处于 `approved` 时，底部验收栏展示 `[退回重修]` + `[已批准 vX ✓ (disabled)]`，允许负责人对已批准版本再次退回修订。
   - 2 轮修订与预算双重熔断进入 `halted` 后，底部切换为「人工接管 · 验收 vX」。
   - 无任务 (`!g`) 与有任务无交付物 (`!curVer`) 均提供完整空态容错。
4. **「团队经验」宽视图保真**：
   - 保留 `全部 / 待审核 / 已发布生效 / 已停用` 4 态筛选、8 字段治理、编辑/审核与一键发布/重启用；精确版本规则：**仅已 `published` 经验再次编辑发布时 `version + 1`**，`candidate` 首次发布与 `disabled` 重新启用保持原版本号；`exp_id` 采用数据库防重递增生成。

### 3.4 `ai_team_app.html` → React `AiTeamWorkspace.tsx` 12 项必补同步清单
1. 移除旧版 `01/02/03` 假态切换 Tab，接入真实 JWT 登录态 + 团队切换 + 角色库 + `#stagePill` + `🧭 新需求引导` + 模型设置。
2. 同步 `14px/13px/12px` 字号阶梯、无框 `.doc-canvas`、`42px` 折叠条与 Top-center 穿透 Toast（`z-index >= 1120`）。
3. 左栏任务流改为后端 `tasks`（`group_kind='task'`）真实驱动的单行 5 态结构；移除左栏 `.ctx-card` 改为底栏 `关联依据 N 项` 跳转行。
4. 接入多任务真实切换与 `POST /tasks` 新建任务弹窗（支持自选 `1~N` 角色、预算上限、附件上传、空目标进 `need_info`）。
5. 接入中栏真实消息流、附件上传、`+ 引用团队对话`、动态 `@角色` 与 `.exec-stage-card` 4 场景实时进度板。
6. 完整迁移 3 大宽视图：`我的 AI`（右侧直接挂载原生 `BotChat`）、`团队对话`、`团队经验`（4 态筛选）。
7. 右栏重构为 `交付物正文 / 经验与审计 / 关联依据` 3 聚焦页签 + `.prov-line` + 导出 `.md` + 动态角标。
8. 补齐 `.col-resizer` 拖拽调宽 + 双击还原 + `Alt+]`/`Ctrl+\` 快捷键 + 无任务/无交付物空态容错。
9. 接入多版本 `<select>`、真实行级 diff + SHA256、非负责人 `🔒`、已批准态「退回重修」与熔断人工接管状态机。
10. 溯源抽屉改为动态 `msgPk` 查询，补齐原所有者「修订/撤回要求」弹窗与在途任务告警联动。
11. 完整迁移 5 步「开发新需求」交互式引导模块（生产安全化 + `data-tour-target` 锚点）。
12. 在 [octopBot.ts](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/api/modules/octopBot.ts) 补全 `aiTeamApi` 全部 **22 个端点**及完整 TypeScript 类型定义。

---

## 4. 原生 `octop-bot` 能力零遗漏融合映射表

### 4.1 角色、团队与核心对话直接融合（明确运行时挂载路径与权限门控）

| 能力域 | 运行时入口、挂载方式与权限门控 | 复用的原生前端组件 | 复用的原生后端路由 |
|---|---|---|---|
| **团队创建与成员邀请** | 顶栏左侧「团队切换器 ▼」：所有登录用户可切换自己所属的团队；「+ 创建团队 / 成员管理」按 `userCan(user, "user_groups")` 显示，「生成邀请码」按 `userCan(user, "users")` 显示（支持携带 `user_group_id` 兑换后自动入组） | 复用 `Admin/Users` 用户组表单能力 + `Invite/` 邀请页 | 新增「我所属团队」只读接口 + `user_groups.py`、`/api/users/invites/*` & `/api/auth/invite/*`、`users.py` |
| **自定义 AI 角色与默认系统提示词** | 顶栏「角色库」抽屉（按 `navAllowed(user, "experts")` 门控新建/编辑）+ 新建任务时的「选择参与角色」选择器；新建/编辑角色内嵌 `AppearancePicker`（其内部挂载 `PhotoLibrary`）并保留 `saveAppearance` 失败后的 `retryLook` 弹窗重试；`!standalone && navAllowed(user, "experts")` 下提供「+ 托管 Agent」入口唤起 `ManagedDrawer` | [BotQuickCreate.tsx](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/pages/OctopBot/BotQuickCreate.tsx)、`ExpertCreateDrawer`、`EditAgentDrawer`、`ManagedDrawer`、[AppearancePicker.tsx](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/pages/OctopBot/AppearancePicker.tsx)、`PhotoLibrary.tsx`、`BotCharacter.tsx` | `agents.py`、`experts.py`、`/api/octop-bot/bots/{id}/appearance|privacy`、`bot_avatar_library.py`、`mbti.py`、`agent_tools.py`、`subagents.py`、`teams.py`、`managed.py` |
| **我的 AI（单 Bot 私人助理直接融合）** | 左侧目录展示个人全部 Bot + 自定义分区（`SectionEditor` + `SectionHeader`，保留 `octopBotApi.saveLayout` 的 `revision` 乐观锁、`409` 冲突重试条 `layoutAlert`、`onStartGroup` 分区拉群与 `+ 新建自由群聊` 入口）+ 置顶 + 右键菜单 (`useDirectoryContextMenu`) + 项目会话列表；**右侧对话区必须直接挂载原生 `BotChat`（底层 `<ChatRouteContext.Provider><ChatPage /></ChatRouteContext.Provider>`）**，严禁用简版 DOM 替代，从而完整保留 `BotClientWelcome`、`BotCreationEvents`、斜杠命令、HITL、轨迹、语音、分享、侧边快照问答 `side`（切会话同步路由 `/octop-bot/bots/:agentId/:threadId`）、隐私切换 `privacy`（`inGroup` 同时覆盖自由群与任务）、单 Bot 详情抽屉 `BotDetailsPanel`（内含 `BotSchedulesDialog` / `BotUsageDialog` / 云端导入跳转）、本地电脑设置 `BotComputerSettings`（限 `kind === "expert" && !is_shared && canAccessPath(user, "/remote-desktop/desktop")`）与跨 Bot 引用 `ReferenceDialog`；同时通过 `Chat/` 扩展插槽叠加智能组织「`project_id` + 公开/私密切换」与真人消息「`✓ 确认为项目要求` / 修订 / 撤回」 | [BotChat.tsx](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/pages/OctopBot/BotChat.tsx)、`BotDetailsPanel.tsx`、`BotSchedulesDialog.tsx`、`BotUsageDialog.tsx`、`BotComputerSettings.tsx`、`ReferenceDialog.tsx`、`BotClientWelcome.tsx`、`BotCreationEvents.tsx`、`creationEvents.ts`、`RoomIdentity.tsx`、`useBotMotion.ts`、`SectionEditor.tsx`、`SectionHeader.tsx`、`useDirectoryContextMenu.tsx`、`Chat/` 全量能力 | `chat/*`、`bot_workspace.py`、`bot_computer.py`、`cron.py`、`usage.py`、`uploads.py`、`slash.py`、`text_assist.py`、`memory.py`、`agent_files.py`、`proactive_care.py` |
| **自由多 Bot 群聊（`group_kind='chat'`）** | 由「我的 AI」目录 `+` 菜单或 `SectionHeader` 的 `onStartGroup` 创建/进入，URL 为 `/octop-bot/groups/:groupId`；直接渲染原生 **`GroupRoom`**（含 `GroupForms`/`GroupFiles`/`GroupMemory`/`GroupChannels`/`ReferenceDialog`/`GroupRoomDraft`），无右栏交付物区 | [GroupRoom.tsx](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/pages/OctopBot/GroupRoom.tsx)、`GroupRoomDraft.ts`、`GroupForms.tsx`、`GroupFiles.tsx`、`GroupMemory.tsx`、`GroupChannels.tsx`、`ReferenceDialog.tsx` | `bot_groups.py` (`/api/octop-bot/groups/*`)、`channels.py` |
| **团队交付物任务（`group_kind='task'`）** | 中栏由智能组织任务协同流主导；任务顶部右侧挂载 4 个轻量图标（不挂载仅适用于单 Bot 的 `BotDetailsPanel`）：① 群文件 (`GroupFiles`) ② 群记忆 (`GroupMemory`) ③ 外部渠道 (`GroupChannels`，按 `userCan(user, "channels")` 门控) ④ 群设置 (`GroupForms`)；草稿持久化复用 `GroupRoomDraft` | 智能组织中栏 + `GroupFiles.tsx`、`GroupMemory.tsx`、`GroupChannels.tsx`、`GroupForms.tsx`、`GroupRoomDraft.ts`、`ReferenceDialog.tsx` | `bot_ai_team.py` + `bot_groups.py`（`task` 态对同团队放开协作权限） |
| **全局搜索** | 顶栏搜索图标 + 全局快捷键 `Cmd/Ctrl+K`（保留 `event.isComposing`、`[data-section-editor]`、`[aria-modal="true"]` 防误触守卫）唤起原生 `DirectorySearch`，直达任务、自由群、Bot、历史对话与公开团队对话 | [DirectorySearch.tsx](file:///d:/workspace/agent/ai-team/octop-bot/dashboard/src/pages/OctopBot/DirectorySearch.tsx)、`useHistorySearch.ts` | `bot_workspace.py` + `bot_ai_team.py`（`/public-threads`） |

### 4.2 左栏底部「🧰 Bot 工具箱」抽屉（严格按宿主上下文、端型与 RBAC 权限门控）

> **端型自动过滤规则**：在独立桌面端 `isBotOnlyDesktop() === true` 下，`BotClientRoutes.tsx` 通配符 `*` 会拦截所有非 BotClient 路由，因此工具箱**自动仅展示** `BOT_CLOUD`、`BOT_SETTINGS`、`BOT_GUIDE` 及当前页内弹窗；在 Web 完整端（`!standalone`）下展示全部有权限分组，且在 `routes/index.tsx` 中补注册 `/octop-bot/cloud` 与 `/octop-bot/guide`（并在 `!standalone` 下将 `CloudWorkspace` / `BotGettingStarted` 内部的 `BOT_SETTINGS` 跳转自动重定向至 `/admin/models`，彻底杜绝 404）。

| 工具箱分组 | 入口项与宿主方式 | 显式 RBAC 权限门控 | 对应原生组件与路由 |
|---|---|---|---|
| **1. 自动化与定时** | • 全局定时任务（Web 跳转 `/tasks`）<br>• 当前 Bot 定时任务（若在「我的 AI」已选 Bot 则直接打开 `BotSchedulesDialog`，否则提示先选 Bot 或跳 `/tasks`）<br>• 云端定时任务（进入 `CloudWorkspace` 宿主内的 `CloudSchedules` Tab） | `userCan(user, "tasks")` | `Control/CronJobs`、`BotSchedulesDialog.tsx`、`CloudSchedules.tsx`、`cloudScheduleDraft.ts`、`cron.py`、`bot_cloud_work.py` |
| **2. 本地电脑与云端工作区** | • 云端工作区（含 `CloudChat` / `CloudImport` / `CloudSchedules` / `WalletBalance` / `LynxceAccount` 完整宿主，跳转 `/octop-bot/cloud` 或抽屉打开）<br>• 已删除 Bot 保留目录（`!standalone` 弹窗打开 `RetainedFolders`）<br>• 当前 Bot 本机应用授权（快捷定位至当前 Bot 的 `BotComputerSettings`） | `BotComputerSettings` 限 `canAccessPath(user, "/remote-desktop/desktop")` | `CloudWorkspace.tsx`、`CloudChat.tsx`、`CloudImport.tsx`、`RetainedFolders.tsx`、`BotComputerSettings.tsx`、`bot_cloud_*.py`、`bot_computer.py` |
| **3. 模型、用量与钱包** | • 模型供应商与客户端设置（桌面端跳 `BOT_SETTINGS` 含 `LynxceAccount`/`LynxceRegistration`/`WalletBalance`；Web 端跳 `/admin/models`）<br>• Token 用量统计（Web 端跳 `/token-usage`；单 Bot 上下文可开 `BotUsageDialog`） | `navAllowed(user, "models")`、`userCan(user, "token_usage")` | `BotClientSettings.tsx`、`BotUsageDialog.tsx`、`WalletBalance.tsx`、`LynxceAccount.tsx`、`LynxceRegistration.tsx`、`providers.py`、`ollama_models.py`、`onnx_models.py`、`bot_lynxce.py`、`bot_wallet.py`、`usage.py` |
| **4. 知识、技能与连接器** | • 知识库 (`/knowledge-bases`)、技能包市场 (`/skill-packages`)、专家市场 (`/experts`)、连接器与 MCP (`/connectors`)、Bridge (`/bridge`)、个性化 (`/personalization`) | 逐项按 `canAccessPath(user, path)` 过滤 | `KnowledgeBases/`、`SkillPackages/`、`Experts/`、`Agent/`（9 子模块）、`knowledge_bases.py`、`skills.py`、`skill_packages.py`、`connectors.py`、`internal_mcp.py`、`agent_mcp.py`、`bridge.py`、`memory_portable.py`、`memory_storage.py` |
| **5. 运维控制面** | • 工作台/终端/远程浏览器/云主机 (`/workbench`)、远程桌面与手机 (`/remote-desktop`)、ACP (`/acp`) | 逐项按 `canAccessPath(user, path)` / `navAllowed` 过滤 | `Control/`（8 子模块）、`terminal.py`、`browser/*`、`desktop/*`、`mobile/*`、`cloud.py`、`acp.py` |
| **6. 系统管理与指南** | • 系统与安全管理 (`/admin/*`、`/settings/*`)<br>• 原生新手指南（跳转 `/octop-bot/guide` 打开 `BotGettingStarted`） | 管理项按 `navAllowed` 管理员权限过滤；`BotGettingStarted` 全员可见 | `Admin/`（4 子模块）、`Settings/`（14 子模块）、`BotGettingStarted.tsx`、`admin.py`、`plugins.py`、`backup.py`、`security.py`、`observability.py`、`voice.py`、`media_generation.py`、`search.py`、`tls.py`、`storage_backends.py`、`envs.py`、`update.py`、`app_config.py`、`decision.py`、`filesystem.py`、`settings.py` |

> **独立启动向导保护**：`BotClientSetup.tsx` 由 `App.tsx` 在 `/setup`（`isBotOnlyDesktop()`）独立路由挂载，不属于工具箱菜单，融合改造**不得触碰** `App.tsx` 与 `BotClientRoutes.tsx` 中的 `BotClientSetupRoute`。

### 4.3 `OctopBot/` 全部 71 个文件归属核对结论
- **主壳与核心视图（18）**：`index.tsx`、`index.module.less`、`BotClientRoutes.tsx`、`theme-tokens.css`、`AiTeamWorkspace.tsx`、`AiTeamWorkspace.css`（重构为 `.module.less`）、`BotChat.tsx`、`botConversation.module.less`、`RoomIdentity.tsx`、`useBotMotion.ts`、`GroupRoom.tsx`、`GroupRoom.module.less`、`GroupRoomDraft.ts`、`GroupForms.tsx`、`GroupFiles.tsx`、`GroupMemory.tsx`、`GroupChannels.tsx`、`createForms.module.less`。
- **角色/目录/单 Bot/群抽屉与插槽（22）**：`BotQuickCreate.tsx`、`AppearancePicker.tsx`、`BotCharacter.tsx`、`characters.module.less`、`PhotoLibrary.tsx`、`BotCreationEvents.tsx`、`creationEvents.ts`、`DirectorySearch.tsx`、`useHistorySearch.ts`、`SectionEditor.tsx`、`SectionHeader.tsx`、`sections.module.less`、`directory.module.less`、`useDirectoryContextMenu.tsx`、`BotDetailsPanel.tsx`、`BotDetailsPanel.module.less`、`BotActivity.module.less`、`ReferenceDialog.tsx`、`BotSchedulesDialog.tsx`、`BotUsageDialog.tsx`、`BotComputerSettings.tsx`、`RetainedFolders.tsx`。
- **云端/客户端设置/引导与独立路由（18）**：`CloudWorkspace.tsx`、`CloudChat.tsx`、`CloudImport.tsx`、`CloudSchedules.tsx`、`cloudScheduleDraft.ts`、`cloud.module.less`、`BotClientSettings.tsx`、`BotClientSettings.module.less`、`LynxceAccount.tsx`、`LynxceRegistration.tsx`、`LynxceRegistration.module.less`、`WalletBalance.tsx`、`LynxceWallet.module.less`、`BotClientSetup.tsx`、`BotClientSetup.module.less`、`BotClientWelcome.tsx`、`BotGettingStarted.tsx`、`BotGettingStarted.module.less`。
- **单元测试（13）**：全部保留并适配新目录路径，**零删减**。总计 **71 / 71 文件零遗漏**。

---

## 5. 前端架构、状态与 7 大高危风险化解规范

| 风险项 | 根因 | 强制化解规范 |
|---|---|---|
| **1. `OctopBot/index.tsx` 早返回切断弹窗与深链** | 旧 `if (aiTeamMode) return <AiTeamWorkspace />` 跳过全部原生弹窗与路由解析 | 彻底移除 `aiTeamMode` 早返回；由 `OctopBot/index.tsx` 统一解析 `/octop-bot/bots/:agentId/:threadId?`（激活「我的 AI」并加载对应 Bot 与线程）和 `/octop-bot/groups/:groupId`（按 `group_kind` 分流 `task` 或 `chat`），常驻挂载全部原生弹窗与快捷键 |
| **2. `BotChat` 缺少 `msg_pk` 与 Tier-2 确认插槽** | 原生 `ChatPage` 消息仅含 ULID `message_id`，无消息底部确认按钮与 `project_id`/公开切换 | 后端 `chat/history` 与 `streamEnd` 载荷透传整型 `msg_pk`（`thread_messages.id`）；原生 `Chat/` 消息组件新增可选 `renderMessageFooter` & `renderMessageBadge` 插槽；「我的 AI」顶栏叠加 `project_id` 与 `public/private` 控件 |
| **3. `chatStore` 与 `GroupRoomDraft` 通道冲突** | `BotChat` 走 `chatStore` 单例 WS，群聊走 HTTP + `drafts` 轮询 | 离开「我的 AI」切往任务/团队对话/经验时显式调用 `setFocusedChatSession(null)`，保留 `chatStore.onStreamEvent("streamEnd")` 监听；切换任务/自由群通过 `GroupRoomDraft` 保活草稿 |
| **4. `AgentContext` 全局请求头污染与状态撕裂** | `AgentContext` 注入全局 `X-Octop-Agent-Id` 并缓存列表 | 角色库、`BotQuickCreate`、`EditAgentDrawer`、`BotDetailsPanel` 变更后一律调用 `AgentContext.refresh({ silent: true, force: true })`；任务接口以路径 `group_id` 为准，不依赖 `X-Octop-Agent-Id` |
| **5. 桌面独立客户端 (`isBotOnlyDesktop()`) 流程断链** | 独立端依赖 `location.state.botShortcut`、首次自动跳转 `BOT_GUIDE` + `prefillInput`、且 `*` 拦截 Web 路由 | 保留全部 `botShortcut` 消费与首次进入自动跳转 `BOT_GUIDE` + `prefillInput` 透传；工具箱在 `isBotOnlyDesktop()` 下自动过滤掉非 `BotClientRoutes` 路由项；保护 `BotClientSetupRoute` 不受影响 |
| **6. PWA / 移动端窄屏布局溢出** | 三栏在窄屏溢出，`/octop-bot` 位于 `FULLSCREEN_PATHS` | 严格遵循 `100dvh`/`height: 100%`；`<=920px` 右栏降级为默认折叠的浮层抽屉；`useIsMobile()` 下左栏降级为 Antd `Drawer`（`onOpenList` 唤起）；保留软键盘适配与 `PwaUpdatePrompt` |
| **7. CSS 全局污染、暗色模式与层级冲突** | `AiTeamWorkspace.css` 全局浅色样式与 Antd `prefixCls="octop"` / `ThemeContext` 冲突 | 重构为 CSS Module（`AiTeamWorkspace.module.less`），映射 `theme-tokens.css` / `theme-vars.css` 浅/暗双主题令牌；Top-center Toast 层级 `>= 1120` 高于 Antd Modal/Drawer（`1000`），其余浮层对齐 `overlayLayers.ts` |

---

## 6. 后端数据模型与 API 融合契约

### 6.1 数据库双引擎迁移（`028_ai_team_fusion.sql` + `028_ai_team_fusion.pg.sql`）
> **严格禁止原地修改已发布的 `027_ai_team_org.sql`**；所有新增字段以成对 SQLite + PostgreSQL 迁移文件 `028` 发布：
- `bot_groups.group_kind TEXT NOT NULL DEFAULT 'chat' CHECK (group_kind IN ('chat', 'task'))`：历史已有 `deliverable_versions` 或 `ai_team` 创建的任务回填为 `'task'`，原生自由群聊保持 `'chat'`。
- `bot_groups.user_group_id TEXT NULL`：显式记录交付物任务所属团队 ID，支持多团队精确隔离。
- `bot_groups.pipeline_roles_json TEXT NULL`：记录当前任务选定的 `1~N` 个自定义角色有序编排元数据（`[{ agent_id, name, role_slot, order, avatar }]`）。
- `user_invites.user_group_id TEXT NULL`：支持邀请码绑定目标团队，用户兑换注册后自动写入 `user_group_member`。

### 6.2 鉴权、多团队精确隔离与角色权限规则
1. **统一真实 JWT 鉴权**：移除演示 `X-User-Id` 切换头，全部 **22 个 `/api/octop-bot/ai-team/*` 端点强制接入 `Depends(current_user)`**；其中 `PUT /llm-config`、`POST /llm-config/test` 与 `POST /seed-demo` 额外校验管理员权限；`POST /groups/{group_id}/deliverables` 强制向领域层传入 `caller_user_id` 并校验团队/负责人权限；**清除** `u_row is None` 静默回退 `uid=1`、`uid == 1` 硬编码头像岗位、以及经验匹配 SQL 中 `OR e.project_id = 'customer-a'` 演示残留。
2. **多团队精确作用域**：`same_team_user_ids(db, user_id, team_id=None)` 当传入 `team_id`（`active_user_group_id`）时校验当前用户确属该启用态团队并仅返回该团队成员，彻底解决多团队并集串域；新增普通登录用户可读接口 `GET /api/octop-bot/ai-team/my-teams` 返回当前用户所属团队列表（不依赖 `catalog_reader` 管理权限）。
3. **跨成员群能力放行**：扩展 `bot_groups.py` / `bot_groups/service.py`，当 `group_kind == 'task'` 时，允许同团队成员（`same_team_user_ids`）访问群文件 (`files`)、群记忆 (`memory`) 与消息；`im-sessions` 与 `update_group` 保持 owner + 权限键校验。
4. **自定义角色入群校验**：扩展任务编排角色校验，允许「owner 私有非私密角色 + 经 `expert_visible_to`（含 `resource_group_grant`）授权给当前团队的共享角色」加入 `bot_groups.member_ids`；**严禁 `is_private_bot` 私密角色进入任何共享任务或群聊**。
5. **LLM 4 级解析链与确定性降级**：任务执行按 `角色 default_model (providers.py)` → `全局活跃模型 (providers.py)` → `settings['ai_team:llm_config']` → **本地确定性协作逻辑自动降级** 顺序解析，确保无 Key 环境下仍可完整跑通闭环与自动化测试；`GET/PUT /llm-config` 保持原 JSON 契约不变，`POST /llm-config/test` 增强支持可选 `LlmConfigInput` 请求体（未保存也可直接测试）。

### 6.3 `/api/octop-bot/ai-team/*` 全部 22 端点鉴权与作用域速查表

| 序号 | 方法与路径 | 鉴权与权限要求 | `team_id` 作用域 / 关键约束 |
|---|---|---|---|
| 1 | `GET /overview` | `current_user` | 支持 `?group_id=&team_id=`，仅返回 `group_kind='task'` 任务与同团队域数据 |
| 2 | `GET /users` | `current_user` | 仅返回当前选中 `team_id` 成员（或当前用户同团队成员） |
| 3 | `POST /seed-demo` | `current_user` + 管理员 + `OCTOP_DEMO_MODE=1` | 生产环境禁用；沙箱模式下仅清理演示前缀数据，严禁无条件删生产全表 |
| 4 | `GET /llm-config` | `current_user` | 脱敏返回 `api_key_masked`，保持原字段契约 |
| 5 | `PUT /llm-config` | `current_user` + 管理员 | 留空 `api_key` 保留原 Key，持久化于 `settings` |
| 6 | `POST /llm-config/test` | `current_user` + 管理员 | 支持可选表单 body 直接测试或测已存配置 |
| 7 | `POST /tasks` | `current_user` | 写入 `group_kind='task'`、`user_group_id`、`pipeline_roles_json`，动态 1~N 角色执行 |
| 8 | `GET /my-ai/threads` | `current_user` | 仅返回本人专属会话（同步兼容原生 `BotChat` 线程） |
| 9 | `POST /my-ai/threads` | `current_user` | 新建本人项目会话并记录 `project_id` / `visibility` |
| 10 | `POST /my-ai/threads/{thread_id}/messages` | `current_user`（仅 owner） | 兼容保留；主对话区优先走原生 `BotChat` WS/SSE 并透传 `msg_pk` |
| 11 | `PATCH /threads/{thread_id}/visibility` | `current_user`（仅 owner） | 切换 `public`/`private` 与 `project_id` |
| 12 | `GET /public-threads` | `current_user` | 支持 `?project_id=&q=&team_id=`，仅返回同团队 `public` 会话 |
| 13 | `GET /citations/{msg_pk}/context` | `current_user` | 双重校验可见性与同团队，旁观者强制 `observer_readonly=True` |
| 14 | `POST /requirements` | `current_user`（仅消息 owner） | 仅允许真人消息升格 Tier-2，自动置会话 `public` |
| 15 | `PATCH /requirements/{req_id}` | `current_user`（仅原确认人） | 修订/撤回并向同团队非 `approved` 在途任务推送 `system:req_alert` |
| 16 | `POST /groups/{group_id}/messages` | `current_user`（同团队） | 支持附件、动态 `@角色` 路由、`need_info`/`executing` 自动推进与扣减预算 |
| 17 | `POST /groups/{group_id}/citations` | `current_user`（同团队） | 关联同团队公开 `#M-xxx` 依据 |
| 18 | `POST /groups/{group_id}/deliverables` | `current_user`（同团队/owner 强校验） | 创建新版本，旧 `approved` 自动变 `superseded` |
| 19 | `POST /groups/{group_id}/deliverables/{v}/approve` | `current_user`（仅任务 owner） | `human_only` 锁定最新版，越权 403 |
| 20 | `POST /groups/{group_id}/deliverables/{v}/reject` | `current_user`（仅任务 owner） | 触发 2 轮/预算熔断或动态修订角色自动修订 + 提炼 8 字段候选经验 |
| 21 | `POST /experiences/{exp_id}/publish` | `current_user`（同团队） | 已 `published` 再编辑 `version+1`，首次发布/重启用版本不变 |
| 22 | `POST /experiences/{exp_id}/disable` | `current_user`（同团队） | 置 `disabled` 退出匹配，保留历史任务快照 |

*(注：外加新增只读辅助端点 `GET /api/octop-bot/ai-team/my-teams` 供普通成员切换所属团队)*

---

## 7. 4 阶段渐进式实施路线

| 阶段 | 核心目标 | 关键交付物 | 退出准出标准 |
|---|---|---|---|
| **阶段 1：原生全栈基座拉起** | 恢复原生 `octop-bot` 完整运行环境与双引擎迁移 `028` | `uv sync` 后端、`dashboard` `npm install`、新增 `028_ai_team_fusion.sql` + `.pg.sql`、补齐 `bot_ai_team.py` 全端点鉴权与生产防清库守卫 | 原生 `/octop-bot`、`/login`、`/agents`、`/admin/users` 均正常启动；现有单测与 `test_ai_team_org.py` 全部通过 |
| **阶段 2：智能组织定稿 UI 完整迁入 React** | 消灭 `ai_team_app.html` 与 `AiTeamWorkspace.tsx` 全部 12 项差异 | 补全 `octopBot.ts` 22+1 端点、重构 `AiTeamWorkspace.module.less`（浅/暗双主题）、迁移 4 视图 + 右栏 3 页签/折叠/拖拽/导出 + 实时进度板 + 生产安全版 5 步引导（`data-tour-target`） | 对照第 8.1 节「智能组织保真验收表」100% 通过，视觉交互与 `ai_team_app.html` 完全一致 |
| **阶段 3：自定义角色/提示词、团队管理与双对话直接融合** | 解除三角色与演示限制，完成 `BotChat` / 自由群 / 动态管线直接融合 | 顶栏团队切换与创建邀请、角色库与默认 `system_prompt` 管理、动态 `1~N` 角色编排、「我的 AI」直接挂载原生 `BotChat`（透传 `msg_pk` 与 Tier-2 插槽）、`group_kind` 分流 `task`/`chat`、任务顶栏 4 轻量群图标与跨成员放行 | 可新建团队并邀请成员（多团队精确隔离生效）；可自定义 2 个全新角色跑完新需求全闭环；自由多 Bot 群聊与原生单 Bot 对话完整可用 |
| **阶段 4：Bot 工具箱挂载、跨端适配与收尾** | 71 组件与全站能力 100% 可达，下线临时脚本 | 左栏底部「🧰 Bot 工具箱」抽屉（按端型 + RBAC 门控）、Web 端补注册 `/octop-bot/cloud` & `/octop-bot/guide`、`Cmd/Ctrl+K` 防误触搜索、`isBotOnlyDesktop()` 快捷键与 `BOT_GUIDE` 兼容、移动端 `Drawer`、更新 13 个前端单测前置路径、下线 `run_ai_team_demo.py` | 对照第 8.2 节「原生能力防遗漏验收表」100% 通过；1280×720 / 1440×900 / 1920×1080 / 移动端 390×844 无溢出、暗色模式无破损、全部单测绿灯 |

---

## 8. 双维度验收检查矩阵

### 8.1 维度 A：当前智能组织页面 100% 保真验收表
- [ ] **A1 视觉与画布**：`max-width: 1880px; max-height: 1030px` 留白框架、14px/13px/12px 字号阶梯、无密度开关、四分辨率零外层滚动条、Top-center 穿透 Toast（`z-index >= 1120`）。
- [ ] **A2 左栏极简任务流**：4 入口计数准确；任务行仅显示 `group_kind='task'` 的 `任务名称 + 5 种收敛状态`（`进行中 / 待补充 / 待测试 / 已完成 / 已熔断`），无头像/时间/摘要；底栏仅留预算条 + `关联依据 N 项` + `🧰 Bot 工具箱`。
- [ ] **A3 中栏协同与溯源**：动态 `1~N` 角色 `.exec-stage-card` 4 场景联动；`#M-xxx` 卡片（去 `ai-executor` 硬编码）与 `540px` 溯源抽屉高亮定位准确；Tier-2 修订/撤回自动推送 `system:req_alert`。
- [ ] **A4 右栏审阅与容错**：`Alt+]`/`Ctrl+\`/折叠条/展开钮、`340px~62%` 拖拽调宽与双击还原、导出 `.md`、3 聚焦页签及角标、`.prov-line` 点击跳转、行级 Diff + SHA256、已批准态「退回重修」、无任务/无交付物空态容错。
- [ ] **A5 安全与治理闭环**：22 端点全 JWT 鉴权、多团队 `team_id` 精确隔离、`human_only` 非负责人 403、新版自动 `superseded` 旧批准、2 轮/预算熔断与人工接管、8 字段经验 4 态筛选与精确版本递增、4 级 LLM 解析链与无 Key 确定性降级。
- [ ] **A6 5 步新需求引导**：生产环境零清库风险、基于当前用户自动建会话、`data-tour-target` 稳定脉冲高亮、最小化浮标 `X/5`、5 步实操推进与一键协助全部可用。

### 8.2 维度 B：原生 `octop-bot` 附加能力零遗漏验收表
- [ ] **B1 无模式切换直接融合**：页面无「智能组织模式 / 原生 Bot 模式」开关；URL `/octop-bot/bots/:agentId/:threadId?` 与 `/octop-bot/groups/:groupId`（按 `group_kind` 分流 `task`/`chat`）均准确落位。
- [ ] **B2 自定义角色与团队管理**：支持自定义角色名、默认 `system_prompt`、`AppearancePicker` + `PhotoLibrary`（含 `retryLook`）、`ManagedDrawer`；共享角色可入任务、私密 Bot 严禁入共享任务；可创建团队与携带 `user_group_id` 邀请入组。
- [ ] **B3 单 Bot 与双形态群聊**：在「我的 AI」内原生 `BotChat` 完整保留 `BotClientWelcome`、`BotCreationEvents`、历史线程、侧边快照 `side`、隐私 `privacy`、`BotDetailsPanel`（含定时/用量）、`BotComputerSettings`、`ReferenceDialog`、斜杠命令、HITL、轨迹、语音与分享；自由多 Bot 群聊（`chat`）可正常创建与对话；任务顶栏 4 轻量图标对同团队成员无 404。
- [ ] **B4 Bot 工具箱全覆盖**：6 大分组按 RBAC（`userCan`/`navAllowed`/`canAccessPath`）与端型精准显示；Web 端跳转 `/octop-bot/cloud` 与 `/octop-bot/guide` 零 404；`RetainedFolders`、`CloudWorkspace`（含 `CloudChat`/`CloudImport`/`CloudSchedules`/`WalletBalance`/`LynxceAccount`）全部可用。
- [ ] **B5 全局搜索与目录分组**：`Cmd/Ctrl+K` `DirectorySearch`（含防误触守卫）、`SectionEditor`（含 `409` 乐观锁与 `onStartGroup`）、右键菜单 `useDirectoryContextMenu` 全部生效。
- [ ] **B6 跨端、主题与单测**：Electron 独立端 `isBotOnlyDesktop()` 快捷键、首次 `BOT_GUIDE` 重定向、`prefillInput` 与 `BotClientSetupRoute` 均完好；移动端 `Drawer` 降级正常；浅/暗双主题无破损；`OctopBot/` 原有 13 个前端单测全部通过。
