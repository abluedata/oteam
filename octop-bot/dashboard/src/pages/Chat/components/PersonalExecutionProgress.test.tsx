import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { it, expect, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { PersonalExecutionProgress } from "./PersonalExecutionProgress";

it("groups repeated failures, sanitizes unknown errors and leaves instructions to the drawer", () => {
  const onOpenDetail = vi.fn();
  const item = {
    status: "failed",
    execution_steps: ["质量专家", "开发专家", "开发专家", "测试工程师"].map(
      (expert_name, i) => ({
        node: "draft-" + i,
        agent: "dev",
        expert_name,
        assignment: "检查风险",
        model: "private-model",
        runner: "direct",
        status: "failed",
        error: i === 3 ? "raw_token" : "incomplete_output",
      }),
    ),
  } as LinkedTaskMessage;
  const { container } = render(
    <PersonalExecutionProgress item={item} onOpenDetail={onOpenDetail} />,
  );
  expect(screen.getByText(/未收到完整的文本结果/).textContent).toBe(
    "未收到完整的文本结果。 · 质量专家、开发专家 · 该步骤未完成，请查看任务详情。 · 测试工程师",
  );
  expect(container).not.toHaveTextContent(
    /检查风险|private-model|raw_token|查看分工和模型/,
  );
  expect(container.querySelector("details")).toBeNull();
  fireEvent.click(screen.getByText("查看明细"));
  expect(onOpenDetail).toHaveBeenCalledOnce();
});

it("opens private expert threads without exposing external session IDs or duplicating assignments", () => {
  function Path() {
    return <output>{useLocation().pathname}</output>;
  }
  const item = {
    status: "running",
    execution_steps: [
      {
        node: "draft-0",
        agent: "qa",
        expert_name: "质量专家",
        session_id: "thr_qa",
        runner: "direct",
        status: "running",
        assignment: "写用例",
      },
      {
        node: "draft-1",
        agent: "dev",
        expert_name: "开发专家",
        session_id: "thr_dev",
        runner: "codex",
        status: "running",
        assignment: "提出方案",
      },
      {
        node: "draft-2",
        agent: "ai-checker",
        expert_name: "外部",
        session_id: "external",
        runner: "antigravity",
        status: "running",
      },
    ],
  } as LinkedTaskMessage;
  render(
    <MemoryRouter>
      <Path />
      <PersonalExecutionProgress item={item} />
    </MemoryRouter>,
  );
  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(screen.queryByText(/写用例|提出方案|外部/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "打开开发专家的独立会话" }),
  );
  expect(screen.getByText("/chat/dev/thr_dev")).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "打开质量专家的独立会话" }),
  );
  expect(screen.getByText("/chat/qa/thr_qa")).toBeVisible();
});

it("shows a short active summary and external share hint without the latest completed step", () => {
  const item = {
    strategy: "partition",
    status: "running",
    can_guide: true,
    external_runners: ["codex"],
    execution_steps: [
      {
        node: "draft-0",
        agent: "ai-executor",
        status: "running",
        assignment: "处理请求",
      },
      {
        node: "code-review",
        agent: "ai-checker",
        status: "completed",
        feedback: "service.py:1",
      },
    ],
  } as LinkedTaskMessage;
  render(<PersonalExecutionProgress item={item} />);
  expect(screen.getByText("子任务 1 · 执行")).toBeVisible();
  expect(screen.getByText(/后续引导将发送给 Codex/)).toBeVisible();
  expect(screen.queryByText(/代码审阅|处理请求|service.py/)).toBeNull();
});

it("offers the result and completed expert threads without conflicts, removing them after revocation", () => {
  const open = vi.fn();
  const item = {
    status: "completed",
    result_excerpt: "交付内容",
    execution_steps: [
      {
        node: "draft-0",
        agent: "dev",
        expert_name: "开发专家",
        session_id: "thr_dev",
        runner: "direct",
        status: "completed",
      },
    ],
  } as LinkedTaskMessage;
  const { rerender } = render(
    <MemoryRouter>
      <PersonalExecutionProgress item={item} onOpenDetail={open} />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("button", { name: "打开开发专家的独立会话" }),
  ).toBeVisible();
  fireEvent.click(screen.getByText("交付内容"));
  expect(open).toHaveBeenCalledOnce();
  rerender(
    <MemoryRouter>
      <PersonalExecutionProgress item={{ ...item, revoked: true }} />
    </MemoryRouter>,
  );
  expect(screen.queryByText("交付内容")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "打开开发专家的独立会话" }),
  ).toBeNull();
});
