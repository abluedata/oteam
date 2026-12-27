import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { controlledGoalsApi } from "../../../api/modules/octopBot/controlledGoals";
import {
  ControlledExecutionFields,
  createDefaultControlledOptions,
  submitControlledGoalFromModal,
} from "./ControlledExecutionFields";

it("clears fixed agents in automatic mode and does not serialize an old selection", async () => {
  const change = vi.fn();
  const options = {
    ...createDefaultControlledOptions(true),
    agents: ["ai-planner"],
    mode: "fixed" as const,
  };
  render(
    <ControlledExecutionFields
      enabled
      options={options}
      hasTeam
      availableRoles={[]}
      onToggle={vi.fn()}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "controlledGoal.auto" }));
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ mode: "auto", agents: [] }),
  );
  const create = vi
    .spyOn(controlledGoalsApi, "create")
    .mockResolvedValue({ target_id: "team" });
  try {
    await submitControlledGoalFromModal({
      goalText: "自动组织角色",
      teamId: "team",
      projectId: "default",
      deciderId: 2,
      ownerId: 1,
      materials: "",
      options: { ...options, mode: "auto" },
      commandRef: { current: undefined },
      requiredMsg: "required",
      failedMsg: "failed",
    });
    expect(create.mock.calls[0][0].intent).toMatchObject({
      mode: "auto",
      agents: [],
      allow_delegate: true,
      independent_inputs: false,
      independent_review: true,
    });
  } finally {
    create.mockRestore();
  }
});

it("shows the actual default workflow before publishing and keeps independent review optional", () => {
  const opts = createDefaultControlledOptions(true);
  const { rerender } = render(
    <ControlledExecutionFields
      enabled
      options={opts}
      hasTeam
      availableRoles={[]}
      onToggle={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText(/controlledGoal.teamWithReview/)).toBeVisible();
  rerender(
    <ControlledExecutionFields
      enabled
      options={{ ...opts, independent_review: false }}
      hasTeam
      availableRoles={[]}
      onToggle={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText(/controlledGoal.teamDraft/)).not.toHaveTextContent(
    "检查 AI",
  );
});
