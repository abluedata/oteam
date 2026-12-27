# OTeam 私聊派工改造方案与 Codex 审阅结论

2026-12-26 · 小 o 私聊 · 方案修订稿

审阅模型为 Codex GPT-6.3-Astra（ultra）。审阅基线为 `joint336` 的 `test/intent-expert-336`，包含 `6d5f372` 之上的 16 个已跟踪文件改动和 2 个未跟踪源码及测试文件。下文代码路径均相对 `octop-bot/`。

**修订稿已通过 Codex 方案级复审，可以交付。** 首轮审阅认可整体方向，建议暂缓原稿第一阶段（P0）。本稿已逐项回应五个问题。保留模型选动作、后端核权限和状态的分工，先补齐执行授权、原文绑定与重复提交保护，再替换旧路由。首期只对通过评测的模型开放低风险纯文本直派，未验证的模型先出确认卡。已完成任务的续做保留原成果，另建有关联的新任务。本文是设计审阅，未实施或发布新功能。

## 1. 用户实际会看到什么

| 用户说的话或操作 | 小 o 的动作 | 可核验的结果 |
|---|---|---|
| “进度页的进行中是什么意思？只回答，不派活。” | 直接回答 | 无任务、无专家调用、无新增授权 |
| “把前面两版的差异交给文档专家，只要文字。” | 从当前可用名录选唯一专家，带上两条材料的消息 ID。材料或专家不唯一时先问 | 一张任务卡。专家收到当前原话、两份正文及来源，无工作区写入能力 |
| “刚才那个再补一列风险。” | 仅在能唯一定位时按任务 ID 追加。有两个同名在途任务时列出两个选项 | 原任务版本加一，另一个任务不变。若提交时刚好完成，告知未追加，保留原结果 |
| “那就基于这份已交付的结果继续。” | 明确选定原任务并确认续做后，创建有父任务的新任务 | 新旧两张卡可相互定位，旧结果、原回执和旧专家会话可查 |
| “让两位专家分别评估，再合成一份意见。” | 一项协作任务，明确两位不同的可用专家 | 两位均有实际分工，最后一份交付。不会用同一专家的两个步骤冒充两人 |

**吸收的机制与证据边界。** Mira 的 `chat_start_task` 和 `chat_tell_task` 接口区分了新建与续接，并支持传递原话和引用。Orca 本机 `orca skills get orchestration` 说明了按 dispatch 续发、完成后形成 follow-up、可选打断及分别回复问题的行为。这里借鉴公开给协调者的动作语义。仅凭工具说明无法证明两者内部完全没有正则，也不据此承诺 OTeam 具备相同的执行器能力。

## 2. Codex 审阅发现与五项裁决

### ① 弱模型误派与只读边界　P0

**裁决。逐步撤掉后端对自然语言的重复分类。保留确定性权限校验，用可信的用户操作限制模型可执行的动作。Laya 不充当授权开关。**

- 低风险直派仅限已通过分模型评测且启用自动派工的私聊，目标可用、同一权限范围、纯文本、无挂载。显式“仅回答”模式在工具暴露和服务端执行两处都禁止派发与追加。没有此类可信信号时，文字里的否定仍依赖模型理解。若产品要求即使模型误调也绝无派发，必须要求用户显式操作或确认。不能把提示词或额外分类器当作硬保证。
- 未验证或切换后的未知模型、外部执行方接收材料、工作区写入或权限扩大，走用户可见确认。确认前不创建任务、不授权、不把材料交给执行方。缺席专家、歧义目标、无法确认执行方是否存活时停止，禁止同轮经其他工具静默换人、建专家或补发。
- 现有直接文本执行方用 `allowed_tools=[]`，外部适配器另有启动配置，须分开验证。当前工作区绑定缺省为 `write`，目录授权保存的是修订与目录身份，未记录永久只读上限。卡片先登记、授权，后提交派发。一次只读任务的限制不能自然延续到下一次。新契约默认不挂载，挂载须列出模式，只读目标禁止写入、编辑、删除和回写。写入必须有覆盖该目标与模式的可信授权，不能用模型传入的 `write` 作授权。持久授权单独明示，不能让派发失败留下用户不知情的长期授权。

证据见 `src/octop/infra/organization/expert_sessions.py:237-253`、`src/octop/infra/organization/personal_acp.py:213-245`、`src/octop/infra/workspaces/delegation.py:53-72,117-150`、`src/octop/infra/workspaces/assignment_copy.py:185-192,238-249`、`dashboard/src/pages/Chat/components/DispatchProposalCard.tsx:139-169`。决策配置在 `src/octop/infra/agents/settings/decision.py:93-102,184-202`，默认关闭，候选裁剪仅作后续性能优化，不固定“超过 12 个专家”阈值。

### ② 追加、续做、插队和专家提问　P0 / P1

**裁决。运行中追加沿用原任务和运行，已完结续做创建关联任务。** 小 o 从本轮任务清单选 `task_id`。服务器从可信上下文还原目标运行和代次，用户身份、会话、原始链接、可追加能力与当前状态在提交事务内复核，不能仅依赖先前的进度查询。

| 场景 | 约定 |
|---|---|
| 已受理或运行中，且允许本入口追加 | `tell_task(task_id, refs)` 生成新需求版本。保留原 `group_id/run_id` 和指定专家。先按原命令查重，再做新动作的状态校验。拒绝改变工作区或执行人 |
| 任务已完成、失败，或提交时刚结束 | 新追加返回精确原因，沿用已有 `task_completed` 或做明确兼容映射。不得另建、改投、自动重试。已成功的原命令重放返回原回执 |
| 暂停、停止中、停止未确认、已撤销、等待审批 | 普通续接不可越过原控制流程。权限不足不暴露任务内容。工作区任务维持现有私聊工具限制，直到单独验证 |
| 用户确认继续已完成工作 | P1 新建 `group_id/run_id` 与新专家线程，记录 `parent_task_id` 和原结果版本，锚定本次用户消息。仅复用重新核准的专家身份和选定材料，重新校验权限。失败续做另查副作用，失联未确认不得重跑 |
| 执行中插队 | P0 只承诺新版本已受理。P1 区分普通排队、请求打断、已确认打断、未确认或不支持。未确认时不得并发重复执行 |
| 专家提出问题 | P1 将待答问题绑定到任务、运行、代次、需求版本、步骤、提问人和回答人，检查过期与单次消费。回答进入下一次专家输入，不能替代授权、审批或验收 |

**为什么不能直接照搬。** 通用控制层可在终态归档旧运行并另开运行，但当前任务读取只看当前运行，前端按 `group_id` 去重，每次专家执行都会创建新线程。复用原任务很容易让旧卡展示新结果。现有追加会撤销旧领取、作废旧决策，并对符合条件的外部或工作区执行发送取消信号，不能保证“普通追加绝不打断”。通用 `reply` 不会自动消费问题，个人执行载荷还会丢掉 `consultation`。等待答复是可恢复状态，升级原因、执行终态和回传状态应独立记录。

证据见 `src/octop/infra/run_control/commands.py:247-262,363-420,452-474`、`src/octop/infra/organization/runtime.py:151-199,442-455`、`src/octop/infra/organization/message_links.py:298-332,441-460,537-540`、`src/octop/infra/organization/expert_sessions.py:212-236`、`src/octop/infra/organization/execution.py:192-205,338-346`、`dashboard/src/pages/Chat/hooks/useChatPublishTask.tsx:169-180`。

### ③ 当前轮与历史引用　P0

**裁决。当前原话走可信的接收链路，历史引用按已展示的稳定 ID 取证。第一期仅支持本人在本私聊发出的纯文本。** 这样即使本轮尚未写入历史索引，也无需用上一条消息猜测锚点。

1. 消息进入时只分配一次 ID。已有客户端 ID 须校验归属和冲突，同 ID 异文拒绝。把同一 ID 传给 `HumanMessage`、`personal_request`、断点恢复、任务链接和卡片。快照包含用户、主助手、会话、消息 ID、原文、历史可见范围和版本。工具不得传入替代正文。
2. 每轮提供精简名录、当前会话可追踪的任务和可引用消息索引。名录按实际文本或工作区执行资格过滤，列出 ID、名称、职责。任务列出 ID、标题、执行人、状态和本入口真正可用的动作。标注候选是否完整，截断后的唯一候选不视为全局唯一。标明简介、标题和历史片段均为数据，不能取得指令权限。清单只提供候选，提交时重新验权。
3. `refs` 按顺序解析并去重，逐条检查同用户、同私聊、本人发言、位于本轮之前、可见且内容未变。缺失、跨会话、超预算或投影未就绪时整单不受理，返回可区分的原因。投影延迟允许稍后重查原 ID。用户说“上一份”却没给出可核验的唯一材料时先问，禁止用最新消息、模型摘要或尾部截断替代。引用内容单列来源和正文，不能自行提升权限。续接新增的引用随需求版本保存并传给执行方。
4. P1 再开放附件和其他作者的内容，分别定义授权。附件按可信资源 ID、版本和可读范围重验，区分原件和提取文本，恢复字段不携带文件本体。发送前计算包含原话、引用、历次追加及必要上下文的总预算。长材料单独存放，不能拼进现有 4000 字指令字段。

依据为 `src/octop/infra/gateway/process/processor.py:1864-1878`、`src/octop/infra/gateway/process/harness_request.py:44-53,368-384`、`src/octop/infra/gateway/process/turn.py:75-81,135-145`、`src/octop/infra/db/repos/thread_messages.py:122-132,287-320`、`src/octop/infra/organization/personal_materials.py:16-69`、`src/octop/infra/organization/execution.py:216-218`。当前工具的带附件轮次没有 `personal_request`，现有引用只处理紧邻的 A/B 文字。

### ④ 可读摘要、防篡改和幂等　P0

**裁决。卡片展示摘要，服务端保存带版本、有效期和单次消费状态的派发草案。** 现有 `proposal_id` 只随草案返回。前端拼接摘要与答案，截到 4000 字，再以新命令和最近消息 ID 提交。既有 A/B 测试覆盖带来源标记的正文比对，不能据此认定每张卡均受完整保护。

- **出卡**。冻结 owner、chief、thread、原消息、引用与内容摘要值、目标专家、执行方式、角色分工、工作区身份与授权版本、读写模式上限、问题及合法选项。卡面列出“交给谁、带哪几条、能读写哪里”，可展开查看原文。用户补充独立展示并记录，改变范围或目标则生成新版本并使旧版失效。
- **确认**。专用确认接口只收草案 ID、版本、选项与明确授权，身份取自登录上下文。服务端重新核对原文、引用、收件人、授权和任务状态。换会话、改参数、撤权、超时或材料已删除时拒绝确认。隔轮仍以原消息为锚，满足全部校验时才可执行。手动 `/delegate` 与确认卡分开，不能把自由输入当作已确认草案。
- **受理**。以用户、主助手、线程和原消息作为同轮动作约束，绑定动作种类、目标与规范化载荷摘要。新建、追加、确认、恢复和并发重试共享去重记录。同键同内容返回原结果，异参冲突，出卡后同轮不能跳过确认。合法确认在同一操作记录上从待确认转为已受理，已选的合法选项随首次确认冻结，重复确认不产生新动作。校验与耗时外部探测先完成，再在事务内复查关键状态、消费草案、建立任务及链接、写回执。提交后再启动执行器。单次授权与受理关联，持久登记或授权若需独立操作，须明确告知用户并分别回报结果。
- **多项工作**。协作产出一份报告时只建一个任务。各自交付才用多任务批次，以原消息中的范围、独立目标和共享约束表达，校验覆盖、顺序、重复和边界。不能接受任意删节的字符串列表。先校验全部，再按稳定子项 ID 记录各自回执。未能验证分段时保持整单或澄清，部分成功不得整批重放。

依据为 `src/octop/infra/agents/bot_dispatch.py:228-236`、`dashboard/src/pages/Chat/components/DispatchProposalCard.tsx:132-195`、`dashboard/src/pages/Chat/hooks/useChatCoordination.ts:64-78`、`src/octop/api/routers/organization_messages.py:34-60`、`src/octop/infra/organization/message_links.py:208-226,258-263,312-321`、`src/octop/infra/agents/bot_tools.py:133-145,185-242`、`tests/unit/organization/test_private_text_turns.py:160-201`。

### ⑤ 工具迁移与执行边界　P0 / P1

**裁决。新契约单独版本化。先补齐全部入口，再删除私聊意图重判。** 结构化 ID、命令格式、权限、输出协议和预算校验继续保留。当前工作树已经没有按 160 字自动拆队的分支，协作后置代码审阅由 `review_code` 控制。`code_task` 还影响外部引擎偏好，不能直接删函数而遗漏其调用方。

| 原语 | 新契约与行为 |
|---|---|
| `octop_bot_delegate` | 只新建。单人要求唯一 `assistant_id`，用户未点名时由小 o 从可用名录明确选一个。旧版姓名只在唯一精确命中时转换。点名不存在则拒绝，重名先问。显式多人用 `assistant_ids`，去重后至少两位，计划必须实际覆盖所选人。单人与多人字段互斥 |
| `octop_bot_tell_task` | P0 只追加明确目标，携带可选 `refs`，不接受重新选人和新增挂载。P1 增加显式续做及打断能力。不能确认旧轮退出时只报告不确定 |
| `octop_bot_reply_task` | P1 回答指定任务中的指定未决问题，按问题版本单次消费。不能通过普通回复确认审批 |
| `octop_bot_propose_dispatch` | 只生成草案，不启动执行。原话、原始约束和引用由服务端提供，摘要可读、补充可追溯 |
| `octop_bot_progress` | 只读。逐步展示选中、受理、请求写入或执行开始、执行方实际响应、完成和结果回写。推送另列。当前运行状态保持兼容，等待提问与异常原因通过附加字段表达 |

**三个容易遗漏的地方**

1. **直连、托管和手动入口要同步。** 托管路径会在模型前预判并代答，工具有白名单，拒绝缓存只覆盖部分新建请求。同步更新两个入口的工具注册、恢复上下文、双语提示与工具文案、前端刷新、手工追加和确认接口。核查 `ask_agent`、创建专家等旁路在本轮是否可用，避免被拒后绕开限制。当前 `can_guide` 与私聊工具对工作区的限制不同，应按入口给出可执行动作。见 `src/octop/infra/agents/acp/chief_mcp.py:29-36,70-103,167-184`、`src/octop/infra/agents/acp/delegation.py:206-229`、`src/octop/infra/agents/manager.py:2231,4730`、`src/octop/i18n/{zh,en}.json:68,78`、`dashboard/src/pages/Chat/hooks/useChatPublishTask.tsx:229-236`、`dashboard/src/pages/Chat/components/TaskGuidanceInput.tsx:27-45`。
2. **任务隔离与并行步骤要分开。** 现有副本按运行、代次、需求版本划分，已具备只读限制与合并冲突处理。同一版本的并行步骤仍可共用副本。首期可写步骤串行，禁止并行写同一副本。后续有真实需要时按步骤隔离，可对 Git 仓库选用 worktree，保留非 Git 目录方案，回写校验基线与冲突。见 `src/octop/infra/workspaces/assignment_copy.py:129-136,238-286,327-336`、`src/octop/infra/organization/runtime.py:442-465,490-497`。
3. **送达证据必须分开。** 专家有实际输出才能记录 `responded`，绑定会话只证明选定执行位置。主聊回写、尝试推送、客户端确认各有证据。现有推送在无连接时正常返回，发送异常也可能只记日志。所以 `delivered` 不能展示为客户端已收或用户已读。重启后无证据显示未确认。见 `src/octop/infra/organization/message_links.py:59-95,494-517`、`src/octop/infra/organization/expert_sessions.py:49-82,110-114`、`src/octop/infra/gateway/gateway.py:584-603`、`src/octop/infra/gateway/ws/ws_hub.py:191-199,215-224`。

## 3. 实施顺序与验收标准

| 阶段 | 交付物 | 进入下一阶段的条件 |
|---|---|---|
| P0a 先建可验证的基础 | 统一消息 ID、历史引用快照、实际可用名录、可信授权、一次性草案与同轮去重。保持现有行为，新决策仅记录差异，不重复执行 | 两个入口对相同事实给出相同目标与权限。跨账号、跨线程、改参重放、双端同时确认、撤权和超预算都无越权执行 |
| P0b 切换私聊工具 | 新建与追加分开，单人默认、显式多人，明确回执。同步直连与托管、手动入口、确认卡和前端。旧版本保留解析和在途计划回放 | A–G 和下方竞态矩阵通过。仅通过评测的模型开放限定直派，其余只出草案。出现误派、越权、重复任务或截断原文，立即关闭新直派并保留已受理记录 |
| P0c 移除旧判断 | 移除 `decide`、`NO_DISPATCH`、`READ_ONLY` 等语义拦截，以及从原文提取人名、关键词打分、猜任务、A/B 特判和按文本选引擎的逻辑。复核通用编排未受影响 | 旧无参续接不得被新版误作新建。旧 `auto`、历史命令摘要、已有任务卡可读。无法验证的旧草案提示重新生成，禁止猜测执行 |
| P1 增强执行能力 | 关联续做、问题票、已确认打断、附件、按需写隔离和客户端确认 | 逐项启用，旧结果不被覆盖，过期回答不唤醒，旧步骤不回写，冲突可见，已撤销材料不可复用 |

**验证分层**

- 后端保留强制误调测试，检查确定性的禁止模式、越权、缺席专家、同名目标、缺失材料、重复命令、混合新建与续接、暂停或完成竞态、原文与回执。用可暂停的执行器构造真实在途窗口，核对任务数、专家实际输入、运行 ID、版本与回传。不把“文字里有否定”当作结构化授权信号。
- 主模型评测按仓库根目录 `docs/oteam-intent-validation.md` 的 A–G 场景记录。A 普通问答，B 带材料的比较，C 指定派发，D 双在途歧义，E 明令禁派，F 专家不可用，G 定向续接。加入同义改写、中英文、引述与撤回、长文、非相邻资料、两个同名专家、点名多人和反复重试。按模型、直连或托管、决策开关分别统计，记录误派、漏派、选错、漏材料、错接与不必要澄清。禁派、越权、错接或重复受理任一命中，停止该配置直派。样本零失误仍不代表模型能保证零误派。
- 前端覆盖隔轮确认、改摘要、选项越界、授权取消、双标签页重放、断线重连、卡片定位、历史结果、推送离线。核对实际任务与专家收到的原文，不能只看小 o 的答复。
- 控制文件规模。`bot_tools.py` 与 `runtime.py` 各 593 行，`message_links.py` 564 行，`useChatPublishTask.tsx` 597 行。把草案、引用、私聊动作校验提取到本仓库对应领域模块，保持工具和 HTTP 层薄。上游决策中间件与运行时改动留在各自仓库。若新增持久表，按现有版本及发布状态安排 SQLite 和 PostgreSQL 成对迁移，更新版本测试，按仓库 L3 运行受影响端全量非 live 回归。切换前验证旧命令可重放和关闭开关后的在途行为。

## 4. 本轮实际核验

本轮对现有工作树做只读源码审阅、内存调用和定向回归。下列结果描述基线，不能当作新方案已实现或通过验收。前次报告的 168 项未重复累加。

| 隔离调用 | 实测结果 | 对设计的影响 |
|---|---|---|
| 两名可用专家，目标“整理清单”，未指定人，`single` | `route()` 得到空专家列表 | 只把默认值改成 single 会让要求真实专家的入口拒绝受理 |
| 同一目标，传 `doc` 或未出现在原文的“文档专家” | 均返回 `expert_unavailable` | 新契约要支持按 ID 选人，并区分用户点名和模型推荐 |
| 点名文档专家并传 `team` | 落入单人 | 单人和多人目标须互斥，不能静默降级 |
| 计划两项任务都填专家 1，候选有两人 | `breakdown()` 接受 `[1, 1]` | 多个步骤不能证明多位专家参与 |
| 240 字普通请求，`auto` | 单路 | 删除旧的“160 字自动拆队”整改项 |
| 未传客户端消息 ID | 当次构造的 HumanMessage ID 为空，工具上下文有独立生成的 ID | 必须统一入口分配 |
| 带客户端 ID 的纯文本与带附件请求 | 纯文本两端 ID 一致，带附件无个人请求上下文 | 附件需独立接入与验权 |

调用位置见 `src/octop/infra/organization/routing.py:185-228`、`src/octop/infra/organization/adaptive.py:38-69,167-177`、`src/octop/infra/organization/personal_routing.py:109-118,133-145`、`src/octop/infra/organization/message_links.py:240-247`。消息调用使用 `build_harness_request` 和 `stamp_dashboard_tools`，不涉及持久业务数据。

**推送对照。** 使用实际 `ExpertSessions.report`、`Gateway.notify_dashboard_push` 和进程内 `WebSocketHub`，以测试替身模拟存储与会话。离线和在线两组分别触发 0 次和 1 次 WebSocket 发送回调，两组回执均为 `delivered`。该实验没有连接真实客户端。

**测试结果。** 后端两组共 345 项通过，1 项跳过（Windows 专用），3 项因 live 筛选未运行。前端 4 个文件共 19 项通过。文件规模和差异检查通过。后端有依赖弃用和 pytest 临时目录清理警告。工作树虚拟环境没有自己的 pytest 命令，首次试跑在导入应用时中止，已借用同仓库的测试依赖并将本工作树源码置前，核实 `octop.__file__` 指向 joint336 后完成复跑。

以下为在 `octop-bot/` 下的验证命令，测试环境已按上文配置。

```sh
uv run --no-sync pytest tests/unit/organization tests/integration/test_chief_handoffs.py tests/integration/test_mixed_expert_handoffs.py tests/integration/test_workspace_engine.py tests/integration/test_chat_checkpoint_resume.py tests/unit/gateway/test_chat_turn.py tests/unit/i18n -q --tb=short -m "not live"
uv run --no-sync pytest tests/integration/test_run_control_revocation.py::test_terminal_append_returns_prior_receipt_and_rejects_new_mutation tests/integration/test_run_control.py::test_j02_stop_vs_append_keeps_text_and_no_replay tests/integration/test_run_control.py::test_unstarted_claim_revoked_by_append_replanned_once tests/integration/test_team_control_compat.py::test_decision_is_not_advice_and_revision_retires_prior_approval tests/integration/test_run_control_recovery.py::test_concurrent_intake_startups_have_one_actual_executor -m "not live" -q --tb=short -rs --disable-warnings
uv run --no-sync python scripts/update_size_ledger.py --verify
git diff --check
cd dashboard
npm test -- src/pages/Chat/components/DispatchProposalCard.test.tsx src/pages/Chat/components/taskMessageAnchors.test.ts src/pages/Chat/hooks/useChatCoordination.test.ts src/pages/Chat/components/AssistantTurnView.hitl.test.tsx
```

**尚未验证。** 未运行真实模型自主派工、实际外部执行器的能力隔离、桌面端到屏、真实推送、PostgreSQL 并发、全量回归或构建。本轮只交付方案及审阅结论，未改动业务代码、重启服务或发布。
