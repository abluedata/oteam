# OTeam 私聊派发修复与隔离复验（2026-12-26）

工作区分支为 feature/execution-intent，基线提交 dfd64dc60d0b5a5149ae4454a922b911bec9ac45。修复前基线包含原有未提交补丁。下列记录取代首轮报告中关于目录顺序与回传状态的旧结论。没有调用真实模型或变更线上环境。

## 判据与原始数据

沿用独立复验脚本，每组 3 轮，MCP 每轮 23 项、WebSocket 每轮 10 项。各组独立统计，不累加。测试使用临时账户、SQLite 和固定模型替身。脚本强制调用工具，不能据此推算模型自主派发概率。

|组别|规则意图符合|接口符合|说明|
|---|---|---|---|
|before|93/99|66/99|E1、E3、F1、F2 各偏差 6 条，R3、MISS、DROP 各偏差 3 条|
|intermediate|99/99|98/99|中间修复版，D 第 2 轮发生状态变化|
|after|99/99|98/99|本次修复版，D 第 3 轮发生状态变化|
|controlled|99/99|99/99|仅同步前置任务状态，保留原判据|

D 的原判据要求澄清前后两项在途任务的快照逐字段相同。对照 after/round3.json，工具返回 clarification_required，受理为否，仅一项 status 由 accepted 转为 running。两个任务 ID、运行 ID、版本、追加文字均未变化，未另建任务。保留该条偏差。另在 controlled 副本中只对 D、D2、G 等待两项预置任务均进入 running 再取快照，执行器仍由原脚本阻塞，评分脚本不变。

## 修复与覆盖

- 在原消息、派发确认摘要和个人任务创建入口检查明确禁派。带引号点名要求在当前用户可用目录中准确匹配。E1、E3、F1、F2 在两个入口各 3 轮均无受理或新任务。
- 只读文本拒绝切片和附带工作区。分段仅允许原文片段间保留分隔符和简单分报要求，遗漏实质内容时拒绝。A/B 比较缺完整标签材料时返回 clarify_missing_material。R3、MISS 在 MCP 各 3 轮均未建单。
- 单人自动选择按任务主题匹配角色职责和名称，职责权重较高，同分优先原生再按目录次序。明确点名优先。受理返回所选角色及理由，进度与任务卡按实际步骤列执行人。真实模型报告里的测试目录有产品研发助手。另用带版本对比和冲突分析职责的产品研发助手与通用助手验证，实际进入产品研发助手线程。原 T-7 脚本另有需求分析专家，未配置同样的职责，C 的 MCP 记录实际选中需求分析专家。上述配置都不能代表日常生产目录。
- 任务执行与回传分开记录。DROP 的执行终态仍为 completed，历史回执为 0，进度返回 delivery_error=append_failed，任务卡显示“结果回传失败”。额外注入通知失败，区分已写入会话但通知失败与正常回传。回传指服务端处理，不保证用户已读。最近 2048 条记录保存在进程内，重启或淘汰后根据历史消息确认，证据不足显示待确认。未增加自动重试。

## 已知边界与建议

规则覆盖有限中英文句式，A/B 检查识别带冒号的分段材料，不验证文档语义完整性。只读工作区和复杂分段采取保守拒绝，需保留原文重新确认。能力匹配是有限主题规则，不能保证任意专业领域最优。未覆盖生产权限、真实审批恢复、浏览器到屏和真实模型自主决策。

建议另获授权后仅在隔离环境先测 OTeam。用同一虚构材料抽查禁派变体、缺席角色带引号、分段只读、缺一份材料、明确委托与同名续接。核对实际目录、审批、所选与执行角色、任务版本、原会话消息 ID 和任务卡。故障注入继续使用隔离替身。小样本通过再决定是否扩大到双端矩阵。

## 复跑命令和结果

在 octop-bot 内执行。

- `uv run pytest tests/unit/organization tests/integration/test_chief_handoffs.py tests/integration/test_octop_bot_workspace.py tests/unit/i18n -q --tb=short -rs` 通过 254，跳过 4（3 项需本机智能体，1 项需 Windows），20 条警告。
- 在 dashboard 内执行 `npm test -- src/pages/Chat/components/PublishedTaskMessagesBar.test.tsx src/architectureBoundaries.test.ts`，22 项通过。jsdom 给出样式模拟警告。另执行 `npx tsc -b` 和 `npx vite build --outDir <临时输出目录>`，均通过，构建有脚本加载方式警告。
- 变更范围 Ruff、严格 mypy、Prettier、12 对语言键、大小水位及 git diff --check 通过。
- 证据包内各组 observations.csv 对应各自 round 和 ws 原始 JSON。使用脚本副本和新的空临时目录运行，保留原始证据。以下命令在 octop-bot 下执行，QA 指向解压后选定分组的绝对路径。

```sh
OUT=$(mktemp -d)
cp "$QA"/*.py "$OUT/"
export PYTHONPATH="$PWD:$PWD/src" PYTHONDONTWRITEBYTECODE=1 UV_NO_SYNC=1 UV_OFFLINE=1
uv run pytest -c pyproject.toml -p tests.conftest -p tests.integration.conftest -p no:cacheprovider --basetemp "$OUT/pytest" -q --tb=short "$OUT/test_t7.py" "$OUT/test_ws_t7.py"
uv run python "$OUT/assess.py"
```

附带补丁为相对基线提交的累计变更，含首轮补丁，排除了工作区其他前端修改。当前工作区已包含改动，无需再次应用。
