# Oteam v29 智能组织功能端到端验证报告（真实模型实测）

- **总体验证结果**：**✅ 全部检查项通过**（共 `10` 项）
- **真实模型解析**：`base_url = https://api.chiyi.cc` · `model = gpt-6.1-sol`
- **业务场景**：多级审批工单中心（Team A `ug_alpha_ticket` 4 角色协同 vs Team B `ug_beta_audit` 跨团队物理隔离）

## 一、分项验收清单

| 检查项 | 结果 | 关键观测值 |
|---|---|---|
| `migration_v29_schema` | ✅ PASS | `{"schema_version": 29, "has_user_group_id": {"threads": true, "project_requirements": true, "team_experiences": true, "bot_groups": true}}` |
| `llm_config_encrypted_at_rest` | ✅ PASS | `{"plaintext_hidden": true, "fernet_prefix_present": true}` |
| `native_provider_decrypted` | ✅ PASS | `{"base_url": "https://api.chiyi.cc", "model": "gpt-6.1-sol"}` |
| `default_private_thread_and_publish` | ✅ PASS | `{"thread_id": "thread_2_01m8caqgsq6fmydt6nqvaqyghn"}` |
| `my_ai_live_4_roles` | ✅ PASS | `{"modes": ["live", "live", "live", "live"]}` |
| `multi_team_bridge_and_outsider_isolation` | ✅ PASS | `{"no_bridge_leak": true, "outsider_403s": {"overview": 403, "tasks": 403, "requirements": 403, "experiences": 403, "public_threads": 403, "citation_ctx": 403}}` |
| `split_endpoints_sse_and_bot_groups_guardrails` | ✅ PASS | `{"sse_snapshot": true, "outsider_task_403": 403, "outsider_sse_403": 403, "bot_groups_guard_403s": [403, 403, 403]}` |
| `v1_async_pipeline_and_usage_log` | ✅ PASS | `{"group_id": "group_01m8carxm12cnrzxv4nxvq25bg", "stage": "awaiting_human", "v1_len": 28533, "budget_cents": 9, "usage_log": {"rows": 9, "input_tokens": 5996, "output_tokens": 12275}}` |
| `followup_reject_revise_experience_and_approve` | ✅ PASS | `{"follow_llm_mode": "live", "v2_version": 2, "v2_len": 30908, "exp_id": "E-27s9tkmhgk", "exp_team_id": "ug_alpha_ticket", "outsider_exp_pub_403": 403, "exp_isolated_from_team_b": true, "final_stage": "approved"}` |
| `req_stale_alert_and_budget_breaker` | ✅ PASS | `{"alerted_groups": ["group_01m8cb67h30kftx2skw3xej6bv"], "gid2_stage": "halted", "guard_llm_mode": "halted_budget_guard"}` |

## 二、协同产物与用量统计

- **v1 交付初稿**：`28533` 字符（[v29_deliverable_v1.md](artifacts/v29_deliverable_v1.md)）
- **v2 退回修订稿**：`30908` 字符，终审状态 `approved`，`budget_used_cents = 18`（[v29_deliverable_v2.md](artifacts/v29_deliverable_v2.md)）
- **`usage_log` 计费台账**：共 `9` 条，输入 `5996` tokens，输出 `12275` tokens
- **自动提炼并发布的团队经验**：`#E-27s9tkmhgk` — **全栈关键约束须落实为数据库、接口与前端的可执行代码和验收证据**
- **结构化流水记录**：[v29_transcript.json](artifacts/v29_transcript.json)