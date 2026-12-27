import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
} from "../../../api/modules/executionEngine";
import { WorkspaceModelButton } from "./ChatModelControls";

afterEach(() => vi.restoreAllMocks());
async function openGlobal() {
  const state = {
    engine: {
      kind: "external_agent",
      runner: "codex",
      model: "chosen",
      thought_level: "high",
    },
    can_manage: true,
    policy_allowed: true,
    external_agents: [
      {
        runner: "codex",
        label: "Codex",
        ready: true,
        available_models: ["chosen", "default"],
        default_model: "default",
        default_thought_level: "low",
        thought_level_options: [{ id: "high", name: "High" }],
      },
    ],
  } as unknown as ExecutionEnginePayload;
  vi.spyOn(executionEngineApi, "get").mockResolvedValue(state);
  const save = vi.spyOn(executionEngineApi, "set").mockResolvedValue(state);
  render(
    <WorkspaceModelButton
      inlineSwitch
      name="Codex"
      model="chosen"
      effort="high"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Codex.*chosen/ }));
  await screen.findByRole("button", { name: "default" });
  return save;
}
it.each(["Codex", "chosen", "High"])(
  "keeps the chosen model and effort when reselecting %s",
  async (name) => {
    const save = await openGlobal();
    fireEvent.click(screen.getByRole("button", { name }));
    expect(save).not.toHaveBeenCalled();
  },
);
it("explains global scope and preserves effort when changing only the model", async () => {
  const save = await openGlobal();
  expect(screen.getByText("handoffPane.globalScope")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "default" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      kind: "external_agent",
      runner: "codex",
      model: "default",
      thought_level: "high",
    }),
  );
});
