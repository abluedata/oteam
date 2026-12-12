import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import * as transport from "../../../api/request";
import { GoalInbox } from "./GoalInbox";

vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

const item = {
  entry_id: "a",
  group_id: "group a",
  workspace_id: "ws",
  owner_id: 1,
  run_id: "run-1",
  kind: "personal",
  router_id: "personal:1",
  assignee_id: 1,
  status: "stop_unconfirmed",
  event: "blocked",
  summary: "请核清原型步骤",
  updated_at: 1234,
  seq: 7,
  requirements_version: 2,
  rule_ids: [],
  can_act: false,
};

const snapshot = {
  target_type: "team_task",
  target_id: item.group_id,
  run_id: item.run_id,
  generation: 8,
  status: "stop_unconfirmed",
  steps: [
    { step_id: "step-0", node_id: "draft", status: "cancelled", generation: 7 },
    {
      step_id: "step-1",
      node_id: "prototype",
      status: "unknown",
      generation: 7,
    },
  ],
};

function show(userId = 1) {
  const open = vi.fn();
  render(
    <GoalInbox
      groupId={item.group_id}
      workspaceId={item.workspace_id}
      userId={userId}
      ownerId={item.owner_id}
      onControl={open}
    />,
  );
  expect(transport.request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("goalInbox.title"));
  return open;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(transport, "request");
});

it("limits personal entries and action links to the current user and task", async () => {
  vi.mocked(transport.request).mockResolvedValueOnce({
    items: [
      {
        ...item,
        can_act: true,
        status: "waiting",
        event: "decision",
        summary: "确认采购规则",
      },
      {
        ...item,
        entry_id: "b",
        kind: "organization",
        summary: "组织摘要",
        assignee_id: 2,
        can_act: true,
      },
      {
        ...item,
        entry_id: "c",
        kind: "agent",
        agent_id: "ai-executor",
        summary: "AI 摘要",
      },
      {
        ...item,
        entry_id: "d",
        router_id: "personal:2",
        assignee_id: 2,
        summary: "他人私密",
      },
      { ...item, entry_id: "e", group_id: "another", summary: "其他任务" },
      {
        ...item,
        entry_id: "f",
        workspace_id: "another",
        summary: "其他工作区",
      },
    ],
  });
  const open = show();
  await screen.findByText("确认采购规则");
  expect(transport.request).toHaveBeenCalledWith(
    "/organization/inbox?group_id=group+a",
    { cache: "no-store" },
  );
  expect(screen.getByText("组织摘要")).toBeVisible();
  expect(screen.getByText("AI 摘要")).toBeVisible();
  expect(
    screen.queryByText(/他人私密|其他任务|其他工作区/),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "goalInbox.act" }));
  expect(open).toHaveBeenCalledTimes(1);
});

it("requires explicit evidence for an uncertain step and does not resume after reconciliation", async () => {
  vi.mocked(transport.request)
    .mockResolvedValueOnce({ items: [item] })
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ ...snapshot, status: "stopped", steps: [] });
  show();
  await screen.findByText(item.summary);
  fireEvent.click(screen.getByRole("button", { name: "goalInbox.check" }));
  await screen.findByText(/step-1/);
  expect(screen.queryByText(/step-0/)).not.toBeInTheDocument();
  expect(transport.request).toHaveBeenLastCalledWith(
    "/remote/runs/run-1?target_type=team_task&target_id=group+a",
    { cache: "no-store" },
  );
  const submit = screen.getByRole("button", { name: "goalInbox.record" });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("goalInbox.outcome"), {
    target: { value: "cancelled" },
  });
  const evidence = screen.getByLabelText("goalInbox.evidence");
  expect(evidence).toHaveAttribute("maxlength", "2000");
  fireEvent.change(evidence, { target: { value: "   " } });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(submit).toBeDisabled();
  fireEvent.change(evidence, {
    target: { value: "  已核对工作进程退出记录 " },
  });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(submit);
  await screen.findByText("goalInbox.recorded");
  expect(transport.request).toHaveBeenCalledTimes(3);
  const [path, init] = vi.mocked(transport.request).mock.calls[2];
  expect(path).toBe("/organization/runs/run-1/reconcile");
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({
    step_id: "step-1",
    generation: 8,
    outcome: "cancelled",
    evidence: "已核对工作进程退出记录",
  });
  expect(
    screen.queryByRole("button", { name: "goalInbox.record" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("stopped")).toBeVisible();
});

it("keeps reconciliation unavailable to another authorized team member", async () => {
  vi.mocked(transport.request).mockResolvedValueOnce({
    items: [{ ...item, kind: "organization" }],
  });
  show(2);
  await screen.findByText(item.summary);
  expect(
    screen.queryByRole("button", { name: "goalInbox.check" }),
  ).not.toBeInTheDocument();
  expect(transport.request).toHaveBeenCalledTimes(1);
});

it.each([
  [{ ...snapshot, status: "running" }, "running"],
  [{ ...snapshot, steps: [] }, "stop_unconfirmed"],
  [{ ...snapshot, target_id: "elsewhere" }, "goalInbox.mismatch"],
  [{ ...snapshot, run_id: "previous" }, "goalInbox.mismatch"],
])(
  "does not submit for an ineligible or unrelated snapshot %#",
  async (result, message) => {
    vi.mocked(transport.request)
      .mockResolvedValueOnce({ items: [{ ...item, status: "waiting" }] })
      .mockResolvedValueOnce(result);
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "goalInbox.check" }),
    );
    await screen.findByText(message);
    expect(
      screen.queryByRole("button", { name: "goalInbox.record" }),
    ).not.toBeInTheDocument();
    expect(transport.request).toHaveBeenCalledTimes(2);
  },
);
