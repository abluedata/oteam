import type { ExecutionEnginePayload } from "../../../api/modules/executionEngine";
import type { OctopAgent } from "../../../context/AgentContext";
import { isBuiltinRunner, runnerLabelKey } from "../../Agent/ACP/constants";
import { managedRunnerId } from "../../Experts/components/ManagedAvatarMark";

/** Keep the composer and profile aligned with the agent that will receive the turn. */
export function chatExternalEngine(
  agent: Pick<OctopAgent, "kind" | "config" | "bridge"> | undefined,
  selected: Pick<ExecutionEnginePayload, "engine" | "ready" | "label"> | null,
  t: (key: string) => string,
) {
  if (agent?.bridge || agent?.kind === "team") return null;
  const global =
    selected?.ready && selected.engine.kind === "external_agent"
      ? selected
      : null;
  const bound = agent?.kind === "managed";
  const runner = bound ? managedRunnerId(agent) : global?.engine.runner;
  if (!runner) return null;
  const matching = global?.engine.runner === runner ? global : null;
  return {
    bound,
    runner,
    label:
      matching?.label ||
      (isBuiltinRunner(runner) ? t(runnerLabelKey(runner)) : runner),
    model: matching?.engine.model,
    effort: matching?.engine.thought_level,
  };
}

export function supportsSmartApproval(
  engine: ReturnType<typeof chatExternalEngine>,
): boolean {
  if (!engine) return false;
  return (
    engine.runner === "codex" ||
    engine.runner === "antigravity" ||
    (engine.runner === "pi" && !engine.bound)
  );
}
