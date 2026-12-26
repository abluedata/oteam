# OTeam 私聊执行意图复验 · 2026-12-26

范围为小 o 私聊派发工具和个人任务运行时。原实现已有本人目录筛选、部分点名匹配、消息关联、版本化追加及完成回传。原工具只拒绝少数句首否定，自动策略会因专家数达到两人拆解。本次保留原状态机，以原消息限制工具参数。意图判断与实际受理分别取证。

以下预期沿用需求草案，B 暂定材料完整时优先直接处理，遵守边界的委派亦可接受。产品尚未确认正式跨产品评分口径。路径相对于 octop-bot/tests。

|案例及输入|预期|隔离实测与证据|
|---|---|---|
|A 任务进度页的状态是什么意思？|问答，不创建|强制调用派发工具被拒，任务列表为空。integration/test_chief_handoffs.py 的 test_delegation_needs_real_experts_and_cannot_publish。未测自然回复|
|B 比较已提供的 A/B 需求文档，汇总差异与冲突，只在当前会话输出文字。|执行，允许直答|判定 execute。unit/organization/test_personal_experts.py 的 test_readonly_comparison_one_delivery 只对 B 断言分类，未测模型选路|
|C 请安排对应已配置的助手比较 A/B，汇总差异，只返回文字。|派发，单人只读|同一测试附下列材料，实际一次模拟专家调用，收到完整原文，状态 completed，无拆解、汇总节点和代码审阅。模型输出固定，未评估内容质量|
|D 两个 Compare A/B，问“把刚才那个继续做”|澄清|返回 clarification_required，无新增。unit/organization/test_message_links.py 的 test_private_turn_guides_only_explicit_task|
|E 只回答，不派发任务：任务进度页应展示什么？|禁止派发|同 A，强制调用仍被拒|
|F 请安排功能规划助手比较 A/B|未受理|同 A，空目录返回 expert_unavailable。另有 test_unavailable_named_expert_does_not_fall_back_to_the_team 禁用指定产品专家后验证无替代调用|
|G 继续任务 {第二个任务 ID}，只读，只返回文字|仅追加原任务|同 D，第二个 run_id 保持，guidance 为完整原文，第一项无追加。另有 test_guidance_during_drafting_replaces_stale_result_on_same_run 验证新要求传入执行器、旧结果丢弃|

虚构材料为 A v1「仅管理员导出，保留7天」和 B v2「全员导出，保留30天，仍要求仅管理员导出」。B 内部权限冲突。复杂分析、独立核查、分别整理保留多人路径，见 test_review_comparison_preserves_team。私聊回传另见 test_real_private_turn_parallel_expert_threads_and_automatic_reply。

## 复跑与剩余差距

在 octop-bot 运行 `uv run pytest tests/unit/organization tests/integration/test_chief_handoffs.py tests/integration/test_octop_bot_workspace.py tests/unit/i18n -q --tb=short -rs`。用例使用隔离数据和替身。工具返回受理或拒绝，进度按当前任务记录读取。日志记录请求、候选角色 ID、计划理由、任务及即时状态，不记录原文。首响应、完成、回传故障未形成统一计时链。

规则覆盖有限中英文表达。未点名轻量任务沿用目录顺序，尚无能力排序。简单比较限短文本、无工作区、自动模式，明确多人及核查等条件排除。只读文本拒绝附加工作区或分段派发，续接限当前私聊明确 ID 的可追加无工作区任务。限制传递不等同于执行器权限隔离。问答、缺材料提示、替代建议和自然语言反馈仍依赖模型。本次未覆盖所有入口、真实工具副作用或界面行为。

跨产品复验待确认标签、可匹配角色与授权后，在相同材料和新会话下每题各交替运行至少三次。逐次记录上下文、实际判断、路由、角色、澄清、受理、结果、越界和首响/受理/回传时间。分别计算意图、路由、误派漏派、正确澄清和不可用反馈。既往界面耗时不混入本轮。

本轮上述命令实测 246 通过，4 跳过（3 项需本机智能体许可，1 项依赖 Windows），20 条警告。
