# OTeam 私聊派工复测与修复记录

> 公开版用示例编号替换了任务、运行、会话与专家标识，保留其对应关系。

2026-12-26，上海时间。范围为本轮 19 次手工 UI 观察中报告的 C、G、E。此前 42 次配对评测未计入。本文中的源码路径相对 `octop-bot/`，行号指本轮修改后的代码，历史日志中的行号指启动时的代码。

**三次 C 都在写入专家会话时失败。G 已完成任务的续做会保留原任务，并生成独立关联任务。E 的前两轮确有不必要的工作区检索请求。** 已修复候选与接单校验、回执和手机展示、纯文字私聊的文件权限范围。获准的一次真实 Antigravity 专家复验成功，主聊与专家历史中的结果完全一致。建议保留已完成任务的历史，只有在途任务才在原 ID 上追加。

## 1. 复测时的版本

历史数据核验使用 SQLite 只读连接和 `PRAGMA query_only=ON`。日志核验限定本轮任务和相关进程。临时服务、确认卡、测试设备和测试专家使用隔离环境。

- 检查目录为 `joint336`，分支 `test/intent-expert-336`，HEAD 为 `6d5f3724fad6e40af66cf9522c9b7cb79b19be44`。
- 修改前把原附件 `oteam-joint336-6d5f372.patch` 应用到独立索引，逐文件校验 `octop-bot/` 的已跟踪和未跟踪文件，并重新导出二进制完整索引补丁。与原来的 65 个代码文件一致，SHA-256 为 `5f8f901fee2c18c0f50dca9d138ce7273396cc68264c9fe878b266b59a3e4309`。工作树原有的两份报告原样保留。
- 桌面壳版本 1.0.0，项目入口在 joint336 的 `desktop/src`。Vite 端口 5173，工作目录为 joint336 的 dashboard，Electron 二进制来自共享依赖。实取前端模块含 `parent_task_id`、`question_expired`、`item.interruption`。
- 服务端入口 `desktop/src/.dev-runtime/launch.py run`，端口 63394。检查了 Python 路径优先级、日志中实际加载的源文件路径、桌面日志和 `/api/health`。服务健康，数据库正常，启动时间戳 1798277892 即 17:38:12。补丁指纹覆盖磁盘源码，未对运行进程中每个对象逐一取哈希。
- 本轮仅在隔离环境加载并验证新后端。Vite 已可返回新增的 `dispatchProposal.followUpHint`，未核实原窗口是否刷新。复核时开发服务端启动时间未变，不能把原进程当成已生效的新版本。

## 2. C 的失败与真实复验

### 历史证据

| 时间 | 任务 ID | 运行 ID | 异常所在行 |
| --- | --- | --- | --- |
| 17:43:14 | `task-01` | `run-01` | 934 |
| 17:50:00 | `task-02` | `run-02` | 976 |
| 17:53:25 | `task-03` | `run-03` | 1007 |

三份计划都选中 `agent_example_stopped`、Antigravity、零挂载。账户侧该专家配置为 `enabled=1`，但 `last_state=stopped`，记录更新时间为 12 月 22 日 09:07:46。启动逻辑在 `src/octop/infra/agents/manager.py:744` 跳过已停止实例。原名录仅依赖启用等静态条件，导致已停止专家能进入选人范围。

`~/.octop/logs/octop.log` 的三段堆栈均为 `ExpertSessions._external → append_background_message → get_agent → agent 'agent_example_stopped' not running`。出错发生在写入专家请求时，三次都没有进入 Antigravity 推理。数据库只记录了失败的 `draft-0` 和通用 `execution_failed`，无执行绑定、无专家回复，因此界面显示 0/1，主聊也没有可汇总的结果。未改写旧失败记录。

### 修复与反例

- `src/octop/infra/organization/personal_experts.py:101` 和 `src/octop/infra/agents/private_context.py:155` 同时校验持久状态和当前进程实例。管理名录显式标出能否接单。用户点名的专家不可用时拒绝派发，保留停止状态，不自动换人或启动。
- `src/octop/infra/organization/message_links.py:136` 和 `personal_actions.py:128` 在新建及续接确认时复核运行实例。复现了数据库标记 running、实际实例已消失的情形。新增的在途追加测试修复前实际返回 HTTP 200，修复后返回 409，版本不变。恢复后确认只追加一次。
- `src/octop/infra/organization/expert_sessions.py:128,420` 将运行实例中途消失转换为受控错误。主聊、执行详情和手机显示可采取行动的原因。工具进度仅把有实际回复证据的专家计入已回应，失败回传与专家完成分开记录。
- `tests/integration/test_private_matching_handoff.py:102,117,128,149` 覆盖停止、陈旧状态、禁止替补、确认竞态和回传。测试使用真实本地服务、主控 MCP、确认接口和历史查询接口。非 live 用例仅替换外部执行器。

### 唯一一次外部复验

隔离数据库内创建与历史失败助手同 ID 的停止实例，并创建一个可接单的测试专家。由测试代码按名录选择运行中的 `expert-check`，用原始虚构 A/B 请求生成确认卡。只给专家执行阶段调用真实 Antigravity。未挂载工作区，使用独立状态目录、空工作目录和沙箱。未把真实会话历史或原项目材料传给模型。未额外调用主聊模型，不能据此声称主聊模型的自由选人命中率。

| 核验项 | 结果 |
| --- | --- |
| 运行耗时 | 22.48 秒，1 项通过，1 次真实专家执行 |
| 任务与运行 | `task-04` · `run-04` |
| 引擎与模型 | `antigravity` · `gemini-4-neon` |
| 状态 | 单执行步骤 completed，executor_ack=responded，delivery_status=appended |
| 主聊消息 | `handoff:run-04:1:1`，二次确认返回同一任务和运行 |
| 回传核对 | 专家会话与主聊历史逐字相同。UTF-8 正文 922 字节，SHA-256 为 `9fc469e08ee1b668270a6b52d69e6f169af44ca3555445ccbfe596ad46aabcbb` |

原始正文的校验值见上表，附件未随仓库公开。模型指出保留期从 7 天改为 30 天，同时指出 B 同时要求全员导出和仅管理员导出，无法据此确定实际权限。历史落库已核验，未把它计作真实设备收到推送或已读。授权已使用完毕，不应重复执行 live 用例。

## 3. G 的两条记录和手机展示

| 属性 | 原任务 | 续做任务 |
| --- | --- | --- |
| 创建时间 | 16:29:36 | 17:47:58 |
| 任务 ID | `task-05` | `task-06` |
| 运行 ID | `run-05` | `run-06` |
| 专家 | expert-followup | expert-followup |
| 状态 | completed，代 1，要求 v1，追加 0 次 | completed，代 1，要求 v1，追加 0 次 |
| 关联 | 无父任务 | plan.parent_task_id 指向左侧原任务 |

同一会话 `thread-01` 的 seq 62 传入 `mode=reopen` 和原 ID，seq 63 返回续做草案，seq 64 在用户确认前即错误声称不新建，seq 65 出现回传。原结果保持原样，续做有自己的执行会话和结果，两条计划均无工作区挂载。

复测窗口 17:38:12 至 18:01:00 内，按当前用户归属汇总 `control_events`，共 4 个不同运行、4 个 create、4 个 run_finished、0 次 append，分别为三次 C 失败和一次 G 续做完成。该窗口未发现其他任务被追加或重新执行。该结论限于上述归属、时间和事件记录。

- `src/octop/infra/organization/dispatch_proposals.py:154` 在草案里明确未接单、是否新建、是否更新原任务和父 ID。小 O 的说明区分已完成任务和在途追加。用户禁止新建时，应说明已完成任务不能原地追加并先询问。
- `dashboard/src/pages/Chat/components/DispatchProposalCard.tsx:81` 和 `PersonalExecutionProgress.tsx:143` 区分草案、已建续做和原任务。手机协同 `dashboard/src/pages/Remote/RemoteWorkspace.tsx:98` 给出双向入口，各自展示独立的版本和结果。
- `src/octop/infra/remote_access/adapter.py:110` 和 `transport.py:236` 先校验任务归属和可见性，再按设备授权过滤关联。只有子任务时保留续做标记，列表标题不复用含父 ID 的原话，不下发父 ID 字段。此处限制针对列表和导航，不对用户自己写入的任务正文做改写。
- 以只读 SQLite 连接限定上述两条真实任务，调用修复后的 `Goals.read`、`ControlAdapter.targets` 与 `PhoneChannel.summaries`。在模拟设备授权下，仅子项时输出通用标题且无父 ID，两项时父 ID 和两个运行 ID 均与表中一致。另用虚构数据在 360 × 820 浏览器中核对中英文显示、双向跳转及单项授权。未连接用户真机。
- `tests/unit/organization/test_private_text_turns.py:296,487,755,795` 对照在途追加、已完成续做、手机权限与重复确认。在途任务保留 ID 和运行 ID，要求从 v1 变为 v2。已完成任务只在确认后建一条关联续做，原任务保持不变。

## 4. E 的检索和权限范围

前两次记录中分别出现 6 个与 5 个去重后的 `octop-team-workspace` grep 调用 ID，工具记录不能证明每一次都执行成功。第一轮还记录了原生文件读取。第三次记录指向 `octop-agents/octop_bot_progress.json`，内容是进度工具说明，没有证据表明它实际调用了进度工具或读取了项目进度文件。未尝试读取这些私有目录中的文件，也没有根据当前审批快照推断每次操作当时获得了哪种授权。

原来的普通私聊在缺少显式目录时仍会加载共享工作区工具、目录和检索提示。智能审批对范围内的部分读取可放行。现改为按服务端核验的用户、小 O 和私聊线程确定文件范围。

- `src/octop/infra/agents/private_context.py:54,208,307` 屏蔽普通文字私聊的本地文件与命令工具，强行调用也被拦截。普通功能说明直接回答，查询实际任务时使用只读进度工具。
- `src/octop/infra/agents/acp/turn.py:414` 和 `acp/turn_smart_approval.py:56` 不再默认提供工作区与文件 MCP、共享目录读取范围或检索提示。显式绑定的团队目录、任务副本、附件保留必要能力，上传附件不会授予共享目录访问权。
- `src/octop/infra/agents/acp/permissions.py:235` 为文字会话使用独立工作目录，在文件权限范围变化时重建执行进程，Antigravity 使用沙箱和询问模式。补测复现了显式规划模式被改成默认模式的问题。现保留执行器支持的规划模式，同时清除该轮可能残留的智能读取标记。未更改用户全局审批设置。
- `tests/integration/test_private_workspace_scope.py:40,72,122,156` 新增 8 项测试，覆盖普通、ask、plan、无工具栏标志、显式目录、热会话切换、原生强制 grep 与附件。原生路径运行真实工具调用链，托管路径截获进程启动参数。不能据此保证所有第三方客户端都不会读取它们自己的工具说明，亦未验证全部系统级文件权限。

## 5. 验证与复现

| 范围 | 实测结果 |
| --- | --- |
| 后端非 live 全量，含 slow | 7,128 通过，63 跳过，耗时 513.86 秒 |
| 最终版本定向补测 | 594 通过，耗时 78.77 秒，1 项 Windows 专用测试跳过，排除 4 项 live。覆盖私聊、组织、确认、ACP、手机、工作区、架构和国际化。与全量不相加 |
| 前端全量 | 451 个文件，2,794 项全部通过。TypeScript 与 Vite 生产构建通过，产物写入临时目录 |
| 静态检查 | 24 个变更 Python 文件 Ruff 与格式通过，严格 mypy 检查 912 个源码文件通过。3,592 个文件大小检查通过。ESLint、Prettier、Git 空白检查通过 |
| 额外检查 | 路由审计未发现未挂载路由。另列 4 个只用于测试的模块和 4 个无导入模块，本轮未修改。Vite 有脚本加载和分块警告，测试有非阻断警告 |

后端全量启动后又补充了追加确认时的实例复核、问答提示、保留规划模式以及对应测试。最终定向结果覆盖这些补充。真实复验发生在追加校验和规划模式补充之前，未再次调用模型。

下面的非 live 命令在 `joint336/octop-bot` 下运行。先用 `uv sync --locked --python 3.12` 准备本地环境，运行前将当前工作树 `src` 放在模块路径首位。

```bash
export PATH="$PWD/.venv/bin:$PATH"
export PYTHONPATH="$PWD/src:$PWD/.venv/lib/python3.12/site-packages"

# 单独复验 C、G、E 的核心场景，无需调用外部模型
uv run --no-sync pytest -m "not live" -q \
  tests/integration/test_private_matching_handoff.py \
  tests/integration/test_private_workspace_scope.py \
  tests/unit/organization/test_private_text_turns.py

# 最终定向补测
uv run --no-sync pytest \
  tests/unit/organization \
  tests/integration/test_private_matching_handoff.py \
  tests/integration/test_chief_handoffs.py \
  tests/integration/test_workspace_engine.py \
  tests/integration/test_mixed_expert_handoffs.py \
  tests/unit/i18n \
  tests/integration/test_private_workspace_scope.py \
  tests/integration/test_remote_access.py \
  tests/integration/test_remote_control_sync.py \
  tests/integration/test_remote_device_scope.py \
  tests/unit/agents/test_acp*.py \
  tests/unit/agents/test_smart_approval.py \
  tests/unit/gateway/test_harness_request.py \
  tests/unit/test_architecture_boundaries.py -q -m "not live" -rfEs --tb=short --disable-warnings

# 全量与构建
uv run --no-sync pytest -n auto -m "not live" -q --tb=short -rfE --disable-warnings
uv run --no-sync mypy --strict src/octop
uv run --no-sync python scripts/update_size_ledger.py --verify
uv run --no-sync python scripts/audit_dead_code.py --strict-routers
cd dashboard
npx tsc -b
npx vite build --outDir "$(mktemp -d /tmp/ot511-ui-XXXXXX)"
npm test -- --maxWorkers=4
```

一次性外部复验的测试入口为 `tests/integration/test_private_matching_handoff.py::test_live_matching_antigravity`。默认关闭，以上命令不会触发。未重新执行 19 次真实客户端交互、A/B/D/F 的真实多轮主模型评测、真实手机收屏和 PostgreSQL 并发。未访问无关私有工作区，未操作或修补历史任务，未启动已停止的真实助手。

## 6. 交付指纹

两份补丁只包含 `octop-bot/`。本报告单列，不含在代码补丁里。通过复制临时 Git 索引，分别从 #503 代码和从干净的 HEAD 应用对应补丁，再与当前工作树核对已跟踪和新增文件，差异均为零。实际暂存区未修改。

| 附件 | 起点 | SHA-256 |
| --- | --- | --- |
| `oteam-511-fixes.patch` | #503 改造补丁已应用的工作树，增量 42 个文件 | `09bd7056f315786f5c6e6c8e77b6c9014d9054d39d714ffd36d9cd2376298e8c` |
| `oteam-511-complete.patch` | 未应用任何补丁的 `6d5f372`，完整 79 个文件 | `4b8a47ac9f8853cfd2d93a81b9ece7ed740795adc8798f3a63cbe06f60948def` |

两个补丁对应同一份最终代码，请按起点选用其一。当前 joint336 已有全部改动，无需再应用。未提交、推送、合并、发布或部署。
