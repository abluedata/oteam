import { describe, expect, it } from "vitest";
import {
  chatExternalEngine,
  supportsSmartApproval,
} from "./chatExternalEngine";

const selected = {
  engine: {
    kind: "external_agent" as const,
    runner: "codex",
    provider_name: "",
    model: "codex-model",
    thought_level: "high",
    activated_at: 1,
    activated_by: 1,
  },
  ready: true,
  label: "Codex",
};
const t = (key: string) =>
  key === "acp.runner_antigravity" ? "Antigravity" : key;
const expert = { kind: "expert", config: {} };

describe("the agent shown in chat and expert details", () => {
  it("keeps a managed expert's own label when the global engine differs or is off", () => {
    const bound = {
      kind: "managed",
      config: { managed_runner: "antigravity" },
    };
    for (const current of [selected, null]) {
      expect(chatExternalEngine(bound, current, t)).toEqual({
        bound: true,
        runner: "antigravity",
        label: "Antigravity",
        model: undefined,
        effort: undefined,
      });
    }
    const custom = {
      kind: "managed",
      config: { managed_runner: "test-remote" },
    };
    expect(chatExternalEngine(custom, selected, t)?.label).toBe("test-remote");
  });

  it("only applies selected model and effort to the matching runner", () => {
    const managed = { kind: "managed", config: { managed_runner: "codex" } };
    for (const agent of [expert, managed]) {
      expect(chatExternalEngine(agent, selected, t)).toEqual({
        bound: agent === managed,
        runner: "codex",
        label: "Codex",
        model: "codex-model",
        effort: "high",
      });
    }
    expect(chatExternalEngine(expert, null, t)).toBeNull();
  });

  it("never assigns the local global engine to team, remote or unbound managed rows", () => {
    for (const row of [
      { kind: "team" },
      { bridge: true },
      { kind: "managed" },
    ]) {
      expect(chatExternalEngine({ ...expert, ...row }, selected, t)).toBeNull();
    }
  });
});

it("limits Pi smart approval to the global built-in engine", () => {
  const engine = {
    ...selected,
    engine: { ...selected.engine, runner: "pi" },
    label: "Pi",
  };
  expect(supportsSmartApproval(chatExternalEngine(expert, engine, t))).toBe(
    true,
  );
  expect(
    supportsSmartApproval(
      chatExternalEngine(
        { kind: "managed", config: { managed_runner: "pi" } },
        engine,
        t,
      ),
    ),
  ).toBe(false);
  expect(supportsSmartApproval(null)).toBe(false);
});
