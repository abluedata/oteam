# Oteam 智能组织与手机远控双线验收矩阵

2026-12-12 · 集成分支 `integration/oteam-control` · 初审 `9024022..5620065` · 应用代码复核至 `4276ada`，试用与取证复核至 `c935802`；2026-12-13 · `1.0` 分支补充核对至 `64252d7`（多仓按仓读写、委派交集与单仓撤权清单，迁移 `036`）

**电脑新建受控团队目标后，已配对的手机网页可以追加要求、叫停、确认或拒绝本人有权处理的待办。两端能同步版本，电脑可撤销设备。** 已跑通的双屏是同机两个 Chrome 页面，手机视口为 390 × 844，使用隔离 SQLite、回环 TLS 中继和固定输出的 `LocalModel`。个人会话与自由群聊在手机端只读。尚无真机、公网、真实跨仓研发或 Mira 同条件对测结论。

对照 [并行计划第 6 节](archive/2026-12-12-oteam-parallel-delivery.md)、[组织方案第 11 节及附录 A](archive/Oteam智能组织协作架构设计.md#acceptance) 和 [手机方案第 10 节](archive/oteam手机远程操控与实时同步技术方案.md)。「定向」仅表示列出的隔离检查已通过，「部分」仍缺原场景的关键环节，「待测」缺少合格样本，「未接入」表示目标路径尚不可用。复验栏列出入口与应核对的结果，用例存在不代表场景已验收。全量回归、数据库分组、审查修复及实测证据见[双端联调报告](oteam双端联调与代码审查.md)。表中行号按初审版本记录，后续补测按文件和测试名定位。

## 优先补齐

1. **真实动作与撤权**　给每个引擎分别留存停止受理、工具启动、子任务退出和外部结果。补齐个人、群聊、审批续流与旧入口试验，无法核实的入口维持只读。
2. **跨仓交付与验收**　同一目标下按仓授权（前端可写、后端只读）、只读仓拦截申请、委派链交集与单仓撤权已写清单已在 `1.0` 分支定向落地；下一步补齐真实变更、接口回包与自动化测试证据的强制过关绑定（`V14/J08`）。
3. **人员与业务规则**　验证独立复核失败或超时、负责人离职与交接、规则替代后的影响分析。核对无依赖步骤能否在等待人工决定时继续。
4. **手机可达与质量**　先在 iOS、Android 验证主屏幕冷启动、锁屏、换网和撤销，再做公网中继与两种网络的性能对测。局域网监听选项不能证明公网可用。

## 如何复验

路径相对 `octop-bot/`。表内 `I/` 指 [tests/integration/](../octop-bot/tests/integration/)，`U/` 指 [tests/unit/organization/](../octop-bot/tests/unit/organization/)，`O/` 指 [src/octop/infra/organization/](../octop-bot/src/octop/infra/organization/)，`F/` 指 [dashboard/src/pages/Remote/](../octop-bot/dashboard/src/pages/Remote/)。L 后是核对起始行。按 `run_id` 对齐命令、代次、要求版本、事件序号与步骤记录，额外核对执行器调用或隔离文件计数。

初审在 `5620065` 独立抽查，后端定向测试 116 项通过，PostgreSQL 参数 1 项跳过，前端 7 个文件共 47 项通过。后端使用现有虚拟环境和隔离目录，前端有 jsdom 伪元素样式提示。以下复验命令在 `octop-bot/` 执行，最后一组浏览器回归单独计数，需已构建的 Dashboard 和本机 Chrome。手机服务默认关闭，详情见 [回环与内网试用说明](../octop-bot/docs/phone-relay.md)。

```sh
(
  set -e
  work="$(mktemp -d)"
  export OCTOP_HOME="$work/home"
  unset OCTOP_TEST_DATABASE_URL
  uv run --frozen pytest -q -rs tests/unit/organization \
    tests/integration/test_run_control*.py tests/integration/test_team_control_compat.py \
    tests/integration/test_prototype_delivery.py tests/integration/test_remote_control_sync.py \
    tests/integration/test_control_upgrade.py tests/integration/test_organization_model.py \
    tests/integration/test_remote_access.py tests/integration/test_remote_device_scope.py \
    tests/integration/test_legacy_control_isolation.py tests/integration/test_remote_split.py \
    tests/integration/test_remote_snapshot_parts.py
  (cd dashboard && npm test -- src/pages/Remote src/api/modules/remote \
    src/pages/OctopBot/AiTeamWorkspace.controlled.test.tsx src/pages/OctopBot/workspace/Goal)
  OTEAM_PHONE_BROWSER=chrome OTEAM_DUAL_EVIDENCE="$work/screens" \
    uv run --frozen pytest -q -rs tests/integration/test_control_browser.py \
    tests/integration/test_remote_relay*.py tests/integration/test_remote_journal_browser.py
  echo "$work/screens"
)
```

升级用例从 033 历史数据出发，重复迁移后竞争确认同一席位。上述命令排除外部数据库，PostgreSQL 参数会跳过。该参数会重建 `public`，仅限单独确认可丢弃的专用库。回环 SSE 用例使用本机固定响应，不能评价商业模型的推理质量。

## J01–J08 双线合流

| 编号 | 能力与判断 | 复验入口与判据 | 缺口 |
|---|---|---|---|
| J01 | 定向 · 停止回执丢失后能按原命令查件 | `I/test_run_control.py` L54 和 `I/test_remote_control_sync.py` L36。发送停止 C7 并丢弃回执，提交旧确认 C8，查 C7 再重发。样例 R3 代次 7 → 8，停止 1 次，写启动 0 次，接口旧确认返回 409 | 两连接样例与认证 WS 分项核对。双屏演示未注入此丢包 |
| J02 | 部分 · 停止优先，追加保留，恢复校验要求版本 | `I/test_run_control.py` L99、L283 和 `I/test_team_control_compat.py` L110。交换顺序，旧恢复与旧认领应失败，新步骤带「只读操作」 | 用例选择了复核步骤或检查提示词。缺真实写工具对「仅查看」的强制约束 |
| J03 | 定向 · 答疑、确认和执行授权分开 | `I/test_run_control.py` L127、L255。答疑后旧版无效，两连接竞争 v2，临时文件仅写 1 次。另设无写权账号，启动数应为 0 | 允许与拒绝分用例验证，未覆盖真机并发与业务写入 |
| J04 | 部分 · 失联动作保留待核查状态 | `I/test_run_control.py` L162 和 `I/test_run_control_recovery.py` L120、L177、L229。重启、迟到回调、提前恢复，核实前不解锁，同一操作号不能再启动 | 拒绝取消用阻塞执行器模拟，真实外部进程与派生任务待测 |
| J05 | 部分 · 设备、目标、按仓读写与执行授权分别校验 | `I/test_remote_access.py` L277、`I/test_run_control_revocation.py` L85、`U/test_coordination.py` L284、`U/test_repo_grants.py`（`O/repo_grants.py`、`O/repo_files.py`）。越界读写被拒，撤销设备后待用追加冻结，单仓撤权阻断该仓后续写入并输出已写清单，不影响其他授权仓 | 仍需在真实外部进程写仓在途中联调并发撤权，设备撤销与外部动作结果需分开记录 |
| J06 | 部分 · 乱序补齐、慢端换快照、切换隔离 | `F/useRemoteStream.test.ts` L62、`I/test_remote_access.py` L418 和 `I/test_remote_snapshot_parts.py` L64。乱序 40 → 42 → 40 → 41 只续 41、42，慢端换快照，长正文按 UTF-8 分片重组，期间可叫停 | 超过 32 MiB 的快照无法取回全文。缺 A 输出、B 待办、C 完成时锁屏换网的真机记录 |
| J07 | 部分 · 受控目标限制旧入口，另两类手机入口只读 | `I/test_legacy_control_isolation.py`、`I/test_team_control_compat.py` L70、`I/test_run_control.py` L183。旧房间不能改材料，旧问答不能启动预检，旧恢复被拒，停止前已认领的步骤不能再启动 | 参数化的三种目标类型只验证公共调度。旧 WS、审批续流、重试、倒计时及成员接力仍需逐引擎实测 |
| J08 | 部分 · 冲突裁决、原型、授权、验收和带读可分段验证 | `U/test_coordination.py` L202 用积分规则检查选择后另行确认。`I/test_prototype_delivery.py` L51、L94 用采购撤回检查先确认、再授权生成示例，验收后自选带读 | [双临时仓与本机 HTTP 示例](verification/oteam-control/contract-example/README.md)已通过。两套测试数据仍分开运行。人工节点会阻塞整个串行计划，缺自动找人、真实双仓改造和业务环境联调 |

## V01–V18 智能组织

| 编号 | 能力与判断 | 复验入口与判据 | 缺口 |
|---|---|---|---|
| V01 | 定向 · 单人可用默认角色创建目标 | `U/test_routing.py` L10、`I/test_remote_control_sync.py` L97。不指定角色，默认执行者为 `ai-executor`，决策人为本人 | 仍依赖内置角色和可用模型，未验全新单人组织从安装到真实交付 |
| V02 | 部分 · 简单目标采用单 Agent | `U/test_routing.py` L10。输入「定位待办接口」，计划应只有一个起草节点 | 只核对路由。缺在普通对话中检索真实代码并返回可核对调用链的证据 |
| V03 | 定向 · 多代码源按仓分别授权，支持可写仓受控落盘与只读仓拦截申请 | `O/repo_grants.py`、`O/repo_files.py`、`U/test_repo_grants.py`、`GoalRepoGrantsPanel.test.tsx`。同一目标绑定前端可写仓与后端只读仓：前端仓原子落盘并记清单，后端只读仓写入被程序拦下（0 字节写入）并生成待审批申请，批准后放行，期间不阻断前端仓继续写入 | 已通过单测与全链路浏览器实测；待与真实引擎多轮研发自动提交/证据过关串联（`J08`） |
| V04 | 部分 · 受控目标可选工作区、事项或私人范围 | `U/test_goals.py` L33、L69 和 `U/test_conversations.py` L93。团队成员可读共享目标，其他成员看不到私有目标，外部账号不能访问 | 工作区范围沿用团队成员关系。未验证所有新个人 AI 对话的默认共享、跨成员检索与附件权限 |
| V05 | 部分 · 过滤不合格来源，同题有效规则冲突须人工选择 | `U/test_coordination.py` L189、L202。助手发言和越界来源不能充当有效规则，冲突时仅答疑不能放行 | 检测基于规范化标题和不同规则正文。未从两条未确认历史发言自动抽取候选及依据 |
| V06 | 定向 · 咨询与同意分开记录 | `U/test_coordination.py` L82、`I/test_team_control_compat.py` L130。回复后收件箱同时保留咨询和决策，模型调用仍为 0 | 未覆盖独立问题逐条标已答及重开旧验收页。历史任务按旧流程解释 |
| V07 | 定向 · 一位决策人可放行，执行与成果另行确认 | `I/test_prototype_delivery.py` L51、`I/test_team_control_compat.py` L70。决策人确认原型后仍由所有者授权示例，验收后没有执行倒计时 | 决策人与验收人共用同一指定人，缺按组织职责匹配及可配置多人会签 |
| V08 | 部分 · 可安排不同角色复核，禁止同角色兼任 | `U/test_routing.py` L54、`O/runtime.py` L341。让执行者包含 `ai-checker` 再要求独立复核，应拒绝创建 | 未实现无人可用或超时后持续待复核。复核输出为文本，缺独立结论阻断逻辑 |
| V09 | 定向 · 同版本已完成节点可复用 | `I/test_run_control.py` L317 和 `I/test_team_control_compat.py` L70。读取、停止、恢复、重新确认，临时写入 1 次，旧原型不重跑 | 尚无第三方操作的实际查证及多分支依赖恢复证据 |
| V10 | 定向 · 确认绑定席位和修订号，重复命令去重 | `I/test_run_control.py` L127、L228，`I/test_run_control_revocation.py` L68。新版本拒旧确认，终态重投原命令返回旧回执，拒绝新追加 | 限受控目标内的确认与记录。跨事项长期规则发布未覆盖 |
| V11 | 定向 · 委派链按仓与动作取交集并拦截越权写入 | `U/test_routing.py` L78、`U/test_repo_grants.py`（`O/repo_grants.py`）。父级可写而委派子级仅获只读或限仓范围时，受控写仓被程序直接拒绝（`delegation_narrowed`，0 字节写入，不触发越权升级申请）并留存审计记录 | 真实外部 CLI 子进程触发的外部推送动作仍待与阶段 3 动作核查合流 |
| V12 | 定向 · 目标撤销停调度，按单仓撤回写权限即时生效并输出已写文件清单 | `I/test_team_control_compat.py` L157、`U/test_repo_grants.py`、`GoalRepoGrantsPanel.test.tsx`。目标所有者可在详情页单独撤回某一可写仓的写权限，撤权后该仓立即降级为只读（保留读权与其他仓写权），并返回带 SHA-256 摘要的撤权前已写清单回执 | 已通过单测与全链路浏览器实测；外部长驻进程在途并发撤权待阶段 3 联调 |
| V13 | 部分 · 有动作次数上限、缺工具和上下文超限检查 | `O/runtime.py` L299、`U/test_coordination.py` L249。要求缺失工具或输入不可安全拆分，检查失败原因且模型调用为 0 | 缺跨轮重复错误、无进展判定和面向用户的下一步输入提示 |
| V14 | 部分 · 可显式要求系统证据并阻止纯文本过关 | `I/test_team_control_compat.py` L170、`O/runtime.py` L341。设置 `require_evidence=true`，仅有文稿时失败且无验收待办 | 默认只核对文本。新建表单未提供该开关，缺真实证据采集、绑定和通过路径 |
| V15 | 部分 · 绑定规则版本，变更使旧验收失效 | `U/test_coordination.py` L148、L320。更新规则后看收件箱，旧确认拒绝，追加后核对 v2 引用与确认人 | 影响分析只到已绑定事项，缺代码、测试定位和选择性复验 |
| V16 | 未接入 · 已有成员变更检查 | `U/test_goals.py` L33、`U/test_coordination.py` L82。移出成员后旧账号不可读或确认 | 移出决策人与组织 AI 创建人离职是两种场景。缺组织 AI 所有权、凭据替换及在途事项交接 |
| V17 | 定向 · 同一 Agent 可跨人工步骤再次起草 | `U/test_routing.py` L32、`U/test_routing_contract.py` L6、`I/test_prototype_delivery.py` L51。原型确认、动作授权齐全前不可获取契约包 | 工具仅生成前端、后端与测试示例内容，未执行真实后端研发 |
| V18 | 部分 · 已验收示例支持自选提问、讲解和追问 | `O/study.py` L39、`I/test_prototype_delivery.py` L94。所有者按摘要提问，错版本或他人访问被拒，答后任务快照不变 | 替身只验证请求与隔离。未评估真实模型对本版仓库差异、错误回答和迁移追问的讲解质量 |

## Q1–Q17 手机远控与同步

| 编号 | 能力与判断 | 复验入口与判据 | 缺口 |
|---|---|---|---|
| Q1 | 待测 · 仅有自身回放和本机双屏 | 手机方案 §8.2。冻结两产品版本与配置，交替运行同一输入，逐项按允许误差比较 | 没有 Mira 配对样本。无须证明提速 100 倍 |
| Q2 | 待测 · 回放可看首片及全文 | 手机方案 §8.1。同框标注 M1 首个可读正文字素、M2 持续速度与停顿、M3 同一锚点两端显示差 | 缺真实双屏逐帧原始数据，页面回调时间不能代替肉眼可见时刻 |
| Q3 | 待测 · 支持 `--phone-bind` 指定手机站点私网 IPv4 | 手机方案 §8.2。固定电脑和设备，分别跑同一 Wi-Fi 组 W 和移动网络组 M 的 T2，逐次记录实际路径 | 回环未经过这两种网络，不能合并或代替两组结果 |
| Q4 | 部分 · 已有受控目标支持双端追加与叫停 | `I/test_control_browser.py` L88、`F/Remote.test.tsx` L176。原型待确认时追加，两端见新版本再叫停。另查追加在途时停止按钮 | 真机、真实工具执行中与非受控引擎未验。手机不能新建受控目标 |
| Q5 | 部分 · 任务驻留电脑，手机重连读回原运行 | `I/test_remote_relay_site.py` L148、L360 和 `I/test_remote_journal_browser.py` L59。刷新或发送中关页再开，恢复原目标并查件，命令只发一次 | 仍需锁屏 30 秒和 5 分钟、系统回收后检查执行中、已完成、待确认三种状态 |
| Q6 | 待测 · 有固定输出与回环 SSE 数据 | `I/test_organization_model.py` L10 核对单次请求和中文偏移。按手机方案 §8.2 同模型同强度比对 T2 全文与 T3 盲评 | 缺真实模型、上下文、缓存条件和质量评审记录 |
| Q7 | 待测 · 尚无可用慢尾统计 | 手机方案 §8.3。每层列样本数、中位数、时长 P95、速度 P5、最差 5% 均值及置信区间 | 每条回答内的锚点不能算独立试验，不能从单次回放推算 |
| Q8 | 部分 · 收件、开始与正文在事件层可区分 | `/remote/replay` 和 `F/useRemoteStream.test.ts` L101。回放 200 条，间隔 50 毫秒，第 80 条后多停 1 秒。另查实际命令、`started` 和首条回答 `delta` | 浏览器双栏实测全文一致。回放状态为静态示例。没有真实发送、收件、执行、首字的同框时序 |
| Q9 | 部分 · 追加递增要求版本并记录采用步骤 | `I/test_run_control.py` L283、`I/test_control_browser.py` L88。旧认领失效，新要求进入下一轮提示词，核对 `applied_step_id`。终态拒收或本地加密失败时，原文可在当前页面复制，切换或刷新后不保留 | 启动步骤时即标采用，不能证明模型遵守指令或真实工具降为只读 |
| Q10 | 部分 · 停止冻结新动作，未知结果需人工核清 | `I/test_team_control_compat.py` L110、`I/test_run_control_recovery.py` L177。阻塞中应显示正在停止，失联时保持停止未确认，核查与恢复分开 | 未实际中止外部引擎、并行工具和子进程，缺完整未启动动作清单 |
| Q11 | 定向 · 加密保存待核对命令，先查件再恢复，手动重发沿用原 ID | `F/useRemoteStream.test.ts` L141、L205 和 `I/test_remote_control_sync.py` L36。在收件前后分别断开，核对查件先于快照，已收不重发，未收重发同 ID。查件超时仅为叫停提供重发入口，需核对最新快照、权限和代次并手动确认 | 仍需验证服务不可达、记录过期和第三方结果未知，查件去重只约束电脑端 |
| Q12 | 定向 · 受控团队任务可批准或拒绝本人待办 | `I/test_control_browser.py` 的 accept 和 reject 两条路径、`I/test_remote_device_scope.py` 及 `F/Remote.test.tsx`。取消无决定，拒绝后两端均待修订，旧版不能恢复，错目标拒绝。批准原型后单独验收 | 个人、群聊审批不可在手机处理。未实测真机和真实工具写入 |
| Q13 | 部分 · 有独立手机页、安装清单与图标 | `I/test_remote_relay_site.py` L130、L148。核对手机包与 `/phone` 配对刷新，再用两种系统添加到主屏幕冷启 | 缺 iOS、Android 设备版本、独立窗口凭据与网页恢复对照 |
| Q14 | 部分 · 一次性邀请、设备签名、电脑确认与撤销 | `I/test_remote_access.py` L184、L230、L330 和 `I/test_remote_split.py`。旧邀请、被替代连接和撤销设备均应失效。另核对分进程中继仅转发受限站点 | 未验证公网可达、同源跨网免配对、直连与中继切换及双路径撤销 |
| Q15 | 部分 · 前台按序接正文，其他任务接摘要 | `F/Remote.test.tsx` L305、`F/useRemoteStream.test.ts`、`I/test_remote_access.py` L418。重排列表、切换再注入旧回调，当前任务不能串流 | 手机周期比对摘要，桌面轮询。缺独立摘要游标、短时待办无遗漏证明及三任务追平耗时 |
| Q16 | 定向 · 停止压过追加，未核清不能恢复 | `I/test_run_control.py` L54、L99、L162 和 `I/test_remote_device_scope.py`。交换顺序，插入旧批准和旧恢复。撤权后桌面所有者须核对失效设备的全部未采用追加，漏项应返回 409 | 限受控执行。真实双网并发、追加内容冲突的编辑合并仍待验证 |
| Q17 | 待测 · 尚不能判定追平 | 手机方案 §8.2–8.3。建议每网 10 对试测，正式主测每网至少 200 对且跨 3 个时段。差值按落后方向计算，逐格核对 95% 区间上界不超过预定误差，加入单项落后反例 | 缺分层样本、测量误差校准与反例复核。任一必测项落后均阻止整体通过 |

## A01–A53 原则分组追踪

按并行计划 §6.2 分配主责批次。下列映射用于追踪范围，每项结论仍取决于上表对应的证据。

| 主责批次 | 原则 | 关联场景 | 已覆盖边界与剩余工作 |
|---|---|---|---|
| A1–A2 / B2 | A12、A13、A21–A27 | J01–J05、V09–V13、Q4、Q9–Q11、Q16 | 程序校验席位、版本、动作与停止状态。自主级别、多期限授权和真实工具委派未全接入 |
| A1–A2 / B2 | A41–A45、A48、A49、A51、A52 | J03、J08、V05–V07、V10、Q12 | 人工决策与咨询、执行、验收分开。缺跨事项决策生命周期、批量逐项确认和强制多人席位 |
| A3 / B3 | A01、A07、A08、A28–A33 | J05、V01、V03、V16、Q13、Q14 | 工作区以归属和项目确定，目标关联团队任务。缺多目录实际操作、自然语言授权草案及三类 AI 生命周期 |
| A3 / B3 | A14、A15、A34–A40、A46、A47 | J05、J08、V04、V05、V15 | 有规则来源过滤、引用和失效提示。待核对知识提升审核、组织范围、跨工作区检索和影响通知 |
| A4 / B4 | A02–A06、A18–A20、A50 | J06、J08、V01、V02、V08、Q5、Q15 | 三类收件箱来自同一运行记录。默认一名执行者，支持按授权拆稿后汇总。缺独立记忆、主动协调和职责自动匹配 |
| A4 / B4 | A09–A11、A53 | J02、J08、V13、V17 | 六类节点按预设流程展开，有动作预算。缺运行时动态规划、任意子流程复用、周期目标和按证据修复 |
| A5 / B1、B5 | A16、A17 | J08、V14、V18、Q1–Q3、Q6–Q8、Q17 | 原型驱动受控示例，验收后可带读。真实研发交付与手机性能对测分别验收 |
