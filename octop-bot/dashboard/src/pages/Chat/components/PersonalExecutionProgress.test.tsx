import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { it, expect } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { PersonalExecutionProgress } from "./PersonalExecutionProgress";

it("opens each private expert thread, keeps earlier failures visible and excludes external sessions", () => {
  function Path() {
    return <output>{useLocation().pathname}</output>;
  }
  const item = {
    strategy: "partition",
    execution_steps: [
      {
        node: "draft-0",
        agent: "qa",
        expert_name: "质量专家",
        runner: "direct",
        session_id: "thr_qa",
        status: "failed",
        error: "incomplete_output",
        assignment: "写用例",
      },
      {
        node: "draft-1",
        agent: "pm",
        expert_name: "需求专家",
        runner: "direct",
        session_id: "thr_pm",
        status: "completed",
        assignment: "写规则",
      },
      {
        node: "draft-2",
        agent: "ai-checker",
        runner: "codex",
        session_id: "external",
        status: "running",
      },
      {
        node: "draft-3",
        agent: "dev",
        expert_name: "开发专家",
        runner: "codex",
        session_id: "thr_dev",
        status: "completed",
        assignment: "提出方案",
      },
      {
        node: "draft-4",
        agent: "review",
        expert_name: "检查专家",
        runner: "antigravity",
        session_id: "thr_review",
        status: "completed",
        assignment: "独立验证",
      },
    ],
  } as LinkedTaskMessage;
  render(
    <MemoryRouter>
      <Path />
      <PersonalExecutionProgress item={item} />
    </MemoryRouter>,
  );
  expect(screen.getByText(/未收到完整的文本结果/)).toBeVisible();
  expect(screen.getAllByText("写规则")[0]).toBeVisible();
  expect(screen.getAllByRole("button")).toHaveLength(4);
  fireEvent.click(screen.getByText("开发专家 · Codex"));
  expect(screen.getByText("/chat/dev/thr_dev")).toBeVisible();
  fireEvent.click(screen.getByText("检查专家 · Antigravity"));
  expect(screen.getByText("/chat/review/thr_review")).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "打开质量专家的独立会话" }),
  );
  expect(screen.getByText("/chat/qa/thr_qa")).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "打开需求专家的独立会话" }),
  );
  expect(screen.getByText("/chat/pm/thr_pm")).toBeVisible();
});

it("names each selected expert and keeps the reviewer's role when the expert is unavailable", () => {
  const item = {
    strategy: "partition",
    execution_steps: [
      {
        node: "draft-0",
        agent: "design",
        expert_name: "交互设计师",
        role: "executor",
        runner: "direct",
        model: "chat",
        assignment: "设计流程",
        status: "completed",
      },
      {
        node: "draft-1",
        agent: "qa",
        expert_name: "测试工程师",
        role: "checker",
        after: [1],
        assignment: "检查流程",
        status: "failed",
        error: "expert_unavailable",
      },
    ],
  } as LinkedTaskMessage;
  render(<PersonalExecutionProgress item={item} />);
  expect(screen.getByText(/交互设计师 · 执行 · 直连模型/)).toBeInTheDocument();
  expect(screen.getAllByText(/测试工程师 · 独立核查/)[0]).toBeVisible();
  expect(screen.getByText(/参与分工的专家已不可用/)).toBeVisible();
});

it("shows dependencies, review feedback and a blocked second review", () => {
  const item = {
    execution_steps: [
      {
        node: "draft-1",
        agent: "ai-executor",
        after: [1],
        assignment: "处理请求",
        status: "completed",
      },
      {
        node: "code-review",
        agent: "ai-checker",
        feedback: "service.py:1 状态错误",
        status: "completed",
      },
      { node: "revision", agent: "ai-executor", status: "completed" },
      {
        node: "recheck",
        agent: "ai-checker",
        status: "failed",
        error: "review_unresolved",
      },
    ],
  } as LinkedTaskMessage;
  render(<PersonalExecutionProgress item={item} />);
  expect(screen.getByText(/依赖子任务 1/)).toBeInTheDocument();
  expect(screen.getByText(/service.py:1/)).toBeInTheDocument();
  expect(screen.getByText(/返工修订/)).toBeInTheDocument();
  expect(screen.getByText(/复审仍有问题/)).toBeVisible();
});

it("shows all running steps and assignments directly without expanding details", () => {
  const item = {
    strategy: "partition",
    execution_steps: [
      {
        node: "draft-0",
        agent: "ai-executor",
        runner: "codex",
        assignment: "检查后端日志",
        status: "running",
      },
      {
        node: "draft-1",
        agent: "ai-checker",
        runner: "antigravity",
        assignment: "核对前端状态",
        status: "running",
      },
    ],
  } as LinkedTaskMessage;
  render(<PersonalExecutionProgress item={item} />);
  expect(screen.getAllByText(/检查后端日志/)[0]).toBeVisible();
  expect(screen.getAllByText(/核对前端状态/)[0]).toBeVisible();
});
