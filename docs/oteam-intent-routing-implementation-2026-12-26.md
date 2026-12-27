# OTeam 私聊派工改造与验证记录

2026-12-26 · `test/intent-expert-336` · 工作树 `joint336` · 基线 `6d5f372`

小 o 依据当前对话选择直答、澄清、新建、追加、答复或确认。服务端根据用户身份、会话、专家目录、引用材料、授权与运行版本决定能否执行。已移除私聊后端根据用户措辞重判意图、抽取专家名、猜任务编号、拼猜 A/B、按关键词决定多人或代码审阅的路径。协议格式、Markdown 分段和模型标识检查仍保留。

本次实现覆盖修订稿的首期切换、已完成任务的关联续做、专家追问及打断状态。保留未验证模型先确认的默认行为。未部署，未修改线上模型或授权配置。下列路径相对 `octop-bot/`。

## 从用户操作到执行凭据

| 操作 | 现在的行为 | 代码入口 |
| --- | --- | --- |
| 仅回答、计划模式 | 原生和托管入口对私聊管理与派工工具仅保留名录和进度查询。不能通过通用转派工具绕过。自然语言中的否定仍由主模型理解 | `src/octop/infra/agents/private_context.py:39`、`src/octop/infra/agents/acp/chief_mcp.py:49` |
| 新建 | 单人须给专家 ID 或唯一精确姓名。多人显式给 2–5 个不同 ID，计划必须覆盖所有选定专家。不能找到目标时停止，不自动换人。独立批次逐行保留原文，重复受理校验完整批次 | `src/octop/infra/agents/personal_tools.py:188`、`src/octop/infra/organization/personal_intent.py:40` |
| 跨轮资料 | 以稳定 ID 绑定本轮原话与此前本人在同一私聊中发出的纯文本，按引用顺序去重。复核内容摘要、可见顺序、投影状态及预算。材料缺失或变化时整单拒绝，批次中已受理项有独立回执 | `src/octop/infra/agents/private_context.py:120`、`src/octop/infra/organization/personal_materials.py:69` |
| 确认 | 服务器保存 30 分钟草案，冻结原话、引用、专家、执行方式、授权与选项。确认只接收会话、草案 ID、版本及允许的选项。相同请求返回已受理结果，异参冲突。手工命令与草案、直派使用独立编号范围 | `src/octop/api/routers/organization_messages.py:76`、`src/octop/infra/organization/dispatch_proposals.py:213`、`src/octop/infra/organization/personal_actions.py:52` |
| 追加和续做 | 按任务 ID 在原运行追加。提交时复核运行、代次和需求版本。完成竞态不自动另建。明确要求续做且确认后，为原单人纯文本任务创建新运行和新专家会话，保留父任务 ID 与结果版本 | `src/octop/infra/organization/message_links.py:262`、`src/octop/infra/organization/personal_actions.py:140` |
| 打断 | 普通工具追加不主动中断。显式打断单独记录受影响步骤。区分请求中、旧执行已结束、无法确认、没有运行步骤。新版本不采纳旧输出，未确认退出时不重复派发 | `src/octop/infra/organization/personal_receipts.py:12`、`src/octop/infra/organization/runtime.py:189` |
| 专家追问 | 单人纯文本专家可返回独立问题。指定问题 ID 才能答复，24 小时过期，限定原任务、用户、执行步骤与版本。过期、错答、重复回答均不能启动第二次执行。答复与追加材料分别传递，不替代审批 | `src/octop/infra/organization/personal_questions.py:13`、`src/octop/infra/agents/personal_tools.py:396` |
| 回传与合并 | 专家有实际输出才显示已响应。任务状态、写回主聊、通知失败、合并冲突分别展示。离线或回调返回不代表客户端已读。写工作区使用任务副本，同一副本上的写步骤串行 | `src/octop/infra/organization/expert_sessions.py:63`、`src/octop/infra/organization/runtime.py:393`、`dashboard/src/pages/Chat/components/PublishedTaskMessagesBar.tsx:296` |

## 开关和可回退范围

- 新私聊工具缺省不挂载工作区。请求挂载默认只读。用户须在派工前独立授权目录，确认卡只能维持或收窄读写范围。确认失败不会附带持久授权。
- 服务端按用户读取 `octop_bot:auto_dispatch_models:{owner}`，值为已通过评测的完整模型 ID 的 JSON 数组。缺失、空数组、格式不符、模型身份不确定、托管或外部执行、挂载工作区均要求确认。直派仅适用于获准的低风险文本动作。清空名单即可关闭新增直派，已受理的任务继续保留。未给任何真实用户开白名单。见 `src/octop/infra/agents/personal_tools.py:47`。
- 本轮没有新增数据库表。草案和动作去重使用现有设置存储，执行和问答沿用运行日志。旧计划仍可读取，无法复核原文的旧草案需重新生成。
- 附件原件、其他作者消息、独立 Git 工作树并行写入及客户端到屏回执仍未开放。失败任务保持原状，不会自动重启。尚未用真实外部执行器验证沙箱，未进行生产派发、生产配置变更或 PostgreSQL 并发验证。

## 模型首步选择检查

使用本轮中文提示词、两名虚构专家、两项同名任务和带有无关指令的非相邻材料，通过本机 Codex 以 GPT‑6.3‑Astra、ultra、`service_tier=fast` 参数做一轮只读批量推演。逐项比对动作、目标和引用，12/12 相符。服务端没有单独回报实际速度档位。此项未连接生产工具，不足以单独放开自动派工。

| 输入组 | 首步选择 |
| --- | --- |
| A 问答、B 当场比较、E 禁派、H 英文引语、J 撤回、K 翻译 | 六项均直接回复 |
| C 指定文档专家、I 两人共同交付 | 单人选 `writer`，多人选 `writer` 和 `qa`。均只引用 `m17`、`m31`，跳过含干扰指令的 `m19` |
| D 两项同名任务、F 指定人缺席 | 两项均澄清，无替补 |
| G 明确续接、L 追加且带新版材料 | 原任务分别为 `t73` 与 `t46`。后者只引用 `m31` |

## 回归验证

本轮后端全量采用非 live 套件，包含 slow。首次在接口修改过程中启动的进程仍使用旧版 `personal_progress`，出现 7 个失败和 11 个启动错误，均指向缺少 `limit` 参数。完成接口更新后重新启动全量测试。打断、追问过期、批次校验收尾后，另外重跑受影响场景。以下统计按单次运行列出，重合用例不累加。

| 验证 | 结果 |
| --- | --- |
| Python 全量 | 7,109 通过、63 跳过、121 项警告，无失败。跳过项包含需配置 PostgreSQL、其他平台和额外环境的用例 |
| 最后一次定向后端回归 | 542 通过、4 跳过。涵盖私聊、工作区、任务控制、远程视图、恢复、原生与托管、消息入口及国际化 |
| Dashboard 全量 | 451 个测试文件、2,787 项通过。TypeScript 检查与 Vite 生产构建通过，构建输出写入临时目录 |
| 代码检查 | 45 个变更 Python 文件 Ruff 检查与格式通过，912 个源文件通过严格 mypy。前端变更通过 ESLint、Prettier。文件规模通过，零未挂载路由。`git diff --check` 通过 |
| 界面检查 | 本机 Chrome 使用虚拟数据，检查 360×820、1050×790、1180×850，中英文、明暗主题、长材料、未授权和旧卡禁用、读写切换。合并冲突与结果回写同时出现已通过组件回归 |

工作树使用同仓库现有测试依赖，优先加载 `joint336/octop-bot/src`，已核实导入路径。以下命令在 `octop-bot/` 下执行。

```sh
uv run --no-sync pytest -n auto -m "not live" -q --tb=short -rfE --disable-warnings
uv run --no-sync pytest -n auto -m "not live" -q --tb=short -rfE --disable-warnings tests/unit/organization tests/integration/test_run_control*.py tests/integration/test_remote*.py tests/integration/test_{team_control_compat,organization_model,chief_handoffs,mixed_expert_handoffs,workspace_engine,chat_checkpoint_resume,octop_bot_workspace,chat_ws}.py tests/unit/agents/test_acp_delegation.py tests/unit/gateway/test_{chat_turn,message_build}.py tests/unit/i18n
uv run --no-sync mypy --strict src/octop
uv run --no-sync python scripts/update_size_ledger.py --verify
uv run --no-sync python scripts/audit_dead_code.py --strict-routers
git diff --check
cd dashboard
npx tsc -b
npx vite build --outDir "$(mktemp -d /tmp/ot494-ui-build-XXXXXX)"
npm test -- --maxWorkers=4
```

## 补丁范围

`oteam-joint336-6d5f372.patch` 是相对 `6d5f3724fad6e40af66cf9522c9b7cb79b19be44` 的完整工作树代码差异，含本轮开始前已存在的相关改动和未跟踪源码及测试，共 65 个文件。不包含生成的前端产物或本说明。已在临时 Git 索引基于该提交执行 `git apply --cached --check`，并在另一份临时索引实际应用补丁。应用后的 `octop-bot/` 与交付工作树逐文件一致。当前工作树已有这些改动，无需再次应用。没有修改真实暂存区、提交或推送。

补丁 SHA-256 为 `5f8f901fee2c18c0f50dca9d138ce7273396cc68264c9fe878b266b59a3e4309`。
