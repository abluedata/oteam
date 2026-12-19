# Oteam 分支迭代记录

日期取代表提交的 Git 提交时间（UTC+8），不是分支创建日或上线日。每条记录只保留主要改动，分支名后的提交链接在分支清理后仍可用于追溯。

| 日期 | 分支 | 更新内容 |
| --- | --- | --- |
| 2026-11-27 | [`112701`](https://github.com/abluedata/oteam/commit/fdb7786) | 从 Octop b8 选择性引入 SQLite 恢复、Git 审阅、团队共享工作区与技能、GitHub/Gitea 连接器；修复评审发现的问题。 |
| 2026-11-27 | [`1127`](https://github.com/abluedata/oteam/commit/7155e9b) | 合入 `112701` 的兼容性和稳定性改动。 |
| 2026-11-28 | [`1128`](https://github.com/abluedata/oteam/commit/9db05fa) | 重做团队任务工作台，加入多人确认、交付物改动对比和分阶段执行拦截。 |
| 2026-12-01 | [`1128`](https://github.com/abluedata/oteam/commit/83334eb) | 看板筛选收敛为三种状态；团队管理可直接增删成员，任务流程恢复五步引导。 |
| 2026-12-04 | [`1204`](https://github.com/abluedata/oteam/commit/e19a30d) | 任务起草和改稿阶段可以暂停、继续；同阶段完善主题和任务附件解析。 |
| 2026-12-06 | [`120401`](https://github.com/abluedata/oteam/commit/96c6e8d) | 优化聊天工具栏与团队要求页；支持本地文件预览并改善图片附件传递；加入横竖版宣传素材。 |
| 2026-12-06 | [`1206`](https://github.com/abluedata/oteam/commit/1ba6bc1) | 桌面客户端统一为 Oteam，统一打包、发布和命名。 |
| 2026-12-07 | [`1207`](https://github.com/abluedata/oteam/commit/3ee7542) | 任务暂停后可调整 AI 分工；修复角色说明保存、外部智能体失败提示和 Codex ACP 启动。 |
| 2026-12-08 | [`test1208`](https://github.com/abluedata/oteam/commit/f4d2a1c) | 修复群聊会话保持、@ 提及解析和 ACP 会话清理；支持对已有报告只读提问，补齐代码治理计划。 |
| 2026-12-08 至 12-12 | [`1211`](https://github.com/abluedata/oteam/commit/9024022) | 拆分工作台和外部执行模块，支持混合执行与实时草稿；独立出会话和工作区，加入文件浏览与 Git 预览，清理旧原型。 |
| 2026-12-12 | [`integration/oteam-control`](https://github.com/abluedata/oteam/commit/d1e8840) | 整合受控任务、双端审批、拒绝和叫停回执、授权设备配对及隔离演示；记录浏览器测试和仍待真机验证的范围。 |
| 2026-12-14 | [`refactor/code-governance`](https://github.com/abluedata/oteam/commit/63e13b1) | 加入 4K 演示、设计预览及技术方案；清理三段旧宣传视频。 |
| 2026-12-14 | [`feature/compact-session-titles`](https://github.com/abluedata/oteam/commit/f80fcbb) | 给导入的会话生成简短标题，不改原消息。 |
| 2026-12-13 | [`1.0`](https://github.com/abluedata/oteam/commit/fc7550c) | 确立「消息、会话、工作区、看板」四个入口；逐步引入多引擎会话、分屏、工作区抽屉和执行控制。 |
| 2026-12-14 | [`1.0`](https://github.com/abluedata/oteam/commit/b8029cc) | 会话增加执行时间线、图片附件和工作区管理操作；导入会话生成简短标题。 |
| 2026-12-15 | [`1.0`](https://github.com/abluedata/oteam/commit/56cff26) | 统一聊天的任务发布流程；专家历史按人折叠；内置 Chief 改为「小o」；会话抽屉和工作区共用文件树、Git 变更及预览。 |
| 2026-12-15 | [`main`](https://github.com/abluedata/oteam/commit/6527ccf) | 快进到 `1.0` 后重写新手 README；移除子目录旧 README，保留打包兼容；整合设计资料和会话标题分支历史，保留新版标题实现。 |
