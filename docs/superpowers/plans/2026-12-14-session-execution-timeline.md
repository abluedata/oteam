# Session Execution Timeline Implementation Plan

**Goal:** 按截图展示历史与实时的说明文字、可展开工具步骤及其结果。

**Architecture:** 新增统一 activity 模型和供应商适配模块，历史与实时复用工具格式转换。前端用统一时间线组件渲染，SSE 快照恢复运行中顺序。

**Tech Stack:** Python/Pydantic、React/TypeScript、Less Modules、pytest、Vitest。

- [x] 定义 `local_sessions_activity.py` 和 `LocalSessionActivity`，以调用 id 关联开始与结果；测试命令、错误、文件差异归一化。
- [x] 在 `local_sessions_history.py` 接入历史收集器，文本和工具按序挂接到消息；验证 Codex、Claude 历史和尾部步骤。
- [x] 修改 CLI、ACP 适配和 runtime，追加结构化 activity、快照重放；验证实时调用更新及订阅恢复。
- [x] 新增 `SessionExecutionTimeline.tsx` 与 Less，替换外部会话摘要渲染；hook 接收快照并避免重复；验证分组、详情展开与旧数据回退。
- [x] 运行定向 Python/Vitest、前端类型检查、修改文件格式检查及仓库检查，记录现存问题。


## 验证结果

- Python 定向测试（会话、事件、图片及 i18n）：128 passed。
- Sessions 前端测试：5 个文件，41 passed。
- 后端全量 mypy：871 个源文件通过；最后 ACP 修订的 mypy 通过。
- 前端 TypeScript、修改文件 Prettier、时间线与 hook 的 ESLint、git diff --check 通过。
- Vite 构建通过，产物输出到 `/tmp/oteam-timeline-build`，未覆盖仓库构建产物。
- 浏览器使用真实时间线组件和示例数据验证展开、输入/输出、失败状态及文件差异。真实会话页面需要登录，未开展三种外部引擎的真实模型调用验收；预览临时文件已清理。
- `make -o format-all all` 保留原有改动并跳过全仓自动格式化，停在 3 个现有 Python 文件的格式检查；size ledger 仍报 3 个原有文件超限，本次修改文件未新增超限。

## 执行摘要修正

按用户补充截图，将工具名标题改为可读动作摘要。静态读取 exec 包装脚本中的命令和补丁，展示安装依赖、搜索内容、读取文件、运行测试、运行 Python 脚本和编辑文件数量；原始脚本不执行，保留在单独折叠区。增加 tool_name 元数据区分原生读写操作。列表改用圆点时间线、右侧箭头、逐项增删统计；状态放在详情中。

本次验证：Sessions 前端 52 项测试通过，后端会话/事件及 i18n 116 项通过，TypeScript、定向 mypy、ESLint、格式检查和 Vite 构建通过。浏览器使用原始 exec 输入验证可读摘要以及展开后的具体命令和原始调用，预览临时文件已删除。未进行真实模型调用联调。

## 二次检查与回归修复

用失败用例复现后修复：动态字符串拼接被截成完整命令、原生 shell heredoc 中的示例被误识别为工具调用、参数名 install/test 导致错误摘要；失败/未完成编辑被计为已修改或留下空分组；apply_patch 中 ++/-- 源码行被误当 diff 头漏计；历史尚未同步时清空实时过程；图片会话实时/历史重复；Claude 流式工具开始事件遗漏导致文字与工具顺序错误；结构化 MCP 错误被标记完成。完成事件后保留实时记录，待当前轮次文字及工具状态已进入历史再交接，重试在同步完成、面板关闭或新轮次开始时取消。

验证：Sessions 62 项前端测试、会话相关与 i18n 150 项 Python 测试通过；后端全量 mypy（871 个源文件）、ESLint、修改文件格式检查及构建通过。make 检查仍停在其他文件的格式问题，size ledger 仍有其他 3 个文件超限。本次仍未调用真实模型做端到端联调。
