import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
} from "../../../api/modules/executionEngine";
import { WorkspaceModelButton } from "./ChatModelControls";

afterEach(() => vi.restoreAllMocks());
async function openGlobal(canManage = true) {
  const state = {
    engine: {
      kind: "external_agent",
      runner: "codex",
      model: "chosen",
      thought_level: "high",
    },
    can_manage: canManage,
    regular_model_available: true,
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
      {
        runner: "antigravity",
        label: "Antigravity",
        ready: true,
        model_options: [
          { id: "gemini-helium", name: "Gemini Helium" },
          { id: "gemini-carbon", name: "Gemini Carbon" },
        ],
        default_model: "gemini-carbon",
        default_thought_level: "medium",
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

it("previews another agent without applying its defaults and saves its model ID only on selection", async () => {
  const save = await openGlobal();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "chosen" } });
  fireEvent.click(screen.getByRole("button", { name: "Antigravity" }));
  expect(search).toHaveValue("");
  expect(screen.queryByRole("button", { name: "High" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: "HELIUM" } });
  expect(screen.queryByText("Gemini Carbon")).toBeNull();
  fireEvent.keyDown(search, { key: "Enter", isComposing: true });
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(search, { key: "Enter" });
  expect(save).toHaveBeenCalledWith({
    kind: "external_agent",
    runner: "antigravity",
    model: "gemini-helium",
    thought_level: "medium",
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("refreshes the previewed agent without changing the global model", async () => {
  const save = await openGlobal();
  const probe = vi
    .spyOn(executionEngineApi, "probe")
    .mockResolvedValue({ ready: true } as Awaited<
      ReturnType<typeof executionEngineApi.probe>
    >);
  fireEvent.click(screen.getByRole("button", { name: "Antigravity" }));
  fireEvent.click(
    screen.getByRole("button", { name: "workspaceSessions.refreshModels" }),
  );
  expect(probe).toHaveBeenCalledWith("antigravity");
  await waitFor(() => expect(executionEngineApi.get).toHaveBeenCalledTimes(2));
  expect(screen.getByText("Gemini Helium")).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

it("requires a model choice before switching back to native chat", async () => {
  const save = await openGlobal();
  fireEvent.click(screen.getByRole("button", { name: "Oteam" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "handoffPane.nativeEngine" }),
  );
  expect(save).toHaveBeenCalledWith({ kind: "model" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps read-only catalogs browsable without writing models or probing accounts", async () => {
  const save = await openGlobal(false);
  const probe = vi.spyOn(executionEngineApi, "probe");
  expect(screen.getByRole("button", { name: "default" })).toBeDisabled();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "default" },
  });
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  fireEvent.click(
    screen.getByRole("button", { name: "workspaceSessions.refreshModels" }),
  );
  await waitFor(() => expect(executionEngineApi.get).toHaveBeenCalledTimes(2));
  expect(probe).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
