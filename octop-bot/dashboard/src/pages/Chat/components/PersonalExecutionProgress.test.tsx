import { render, screen } from "@testing-library/react";
import { it, expect } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { PersonalExecutionProgress } from "./PersonalExecutionProgress";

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
