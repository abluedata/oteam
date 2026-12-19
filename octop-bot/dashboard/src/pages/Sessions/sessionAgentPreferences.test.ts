import { expect, it } from "vitest";
import type { LocalSessionEngineInfo as Engine } from "../../api/modules/localSessions";
import { emptyPreferences, sessionAgents } from "./sessionAgentPreferences";

function agent(provider: Engine["provider"], available = true): Engine {
  return {
    provider,
    label: provider,
    available,
    can_create: available,
    can_resume: true,
    models: [],
    efforts: [],
    default_model: "",
  };
}

it("shows only the supported agents in the saved order, without mutating the source catalog", () => {
  const engines = [agent("antigravity"), agent("codex"), agent("oteam")];
  const { visible, preferred } = sessionAgents(engines, {
    ...emptyPreferences,
    primary: "oteam",
    order: ["codex", "claude_code", "antigravity"],
    hidden: ["antigravity"],
  });
  expect(visible.map((e) => e.provider)).toEqual(["codex", "oteam"]);
  expect(preferred?.provider).toBe("oteam");
  expect(engines[0].provider).toBe("antigravity");
});

it("keeps a startable agent accessible if the only visible default becomes unavailable", () => {
  const { visible, preferred } = sessionAgents(
    [agent("codex", false), agent("oteam")],
    { ...emptyPreferences, primary: "codex", hidden: ["oteam"] },
  );
  expect(preferred?.provider).toBe("oteam");
  expect(visible).toContain(preferred);
});
