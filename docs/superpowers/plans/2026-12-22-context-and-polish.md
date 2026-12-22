# 会话压缩和提示词润色实施计划

**目标**　在消息和会话页为小 O、内置专家提供压缩进度、结果和超限恢复，两个页面的草稿均可主动润色。

**架构**　复用 Harness 摘要和归档、Dashboard 斜杠命令、LangChain 回调及 React 会话状态。沿用摘要中的任务意图、决策、产物和下一步四部分。润色复用文本辅助接口，外接引擎仅在用户主动润色且没有常规模型时使用已启用、策略允许的隔离文本通道。禁止自动发送、工具调用和跨会话回填。

## 实施顺序

- [x] 在 tests/unit/gateway/test_slash_compact.py 和 tests/unit/agents/test_compaction.py 先验证指定会话、状态事件和摘要契约。通过 infra/gateway/slash/handlers/composite.py 和 infra/gateway/process/processor.py 传递事件，手动命令不进入模型历史。运行 uv run --no-sync pytest tests/unit/gateway/test_slash_compact.py tests/unit/agents/test_compaction.py。
- [x] 在 dashboard/src/pages/Chat/components/ContextWindowRing.test.tsx 验证按钮、禁用和结果。由 hooks/chatStore.ts 跟踪单会话进度，ChatInput.tsx 在输入框上方展示状态，ContextWindowRing.tsx 提供操作。用 Vitest 验证切换会话、超限与审批中行为。
- [x] 在 tests/unit/agents/test_execution_engine.py 验证仅 chat.prompt 可以主动使用受限外接通道。更新 api/routers/text_assist.py 和 infra/text_assist.py。运行 uv run --no-sync pytest tests/unit/agents/test_execution_engine.py tests/unit/text_assist。
- [x] 测试 dashboard/src/components/PromptPolish 和 pages/Sessions/SessionComposer.test.tsx，接入消息和会话编辑框。用 Vitest 验证请求仅包含草稿、忽略过期响应和保持草稿。
- [x] 在 octop-bot 下验证中英文文案、相关集成用例和文件大小，在 dashboard 下执行 npx tsc -b 和 Vite 临时目录构建。保留现有工作区修改，不提交。
