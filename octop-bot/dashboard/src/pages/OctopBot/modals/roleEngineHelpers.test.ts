import { describe, expect, it } from "vitest";
import {
  buildTaskRoleEnginesMap,
  decodeCompactEngineValue,
  encodeCompactEngineValue,
  resolveEffectiveRoleEngineSummary,
} from "./roleEngineHelpers";
import {
  hydrateLiveActivitySnapshot,
  reduceLiveActivityFromEvent,
} from "../workspace/workspaceReducers";

describe("roleEngineHelpers 4-tier priority & compact option codecs", () => {
  it("resolves 4-tier priority: task_override > team_role > managed_default > global_default", () => {
    const globalCodex = {
      kind: "external_agent" as const,
      runner: "codex",
      provider_name: "",
      model: "gpt-5.4",
      activated_at: 100,
      activated_by: 1,
    };

    // 4. Global default when role has no managed_runner, team_engine, or task_engine
    const rGlobal = resolveEffectiveRoleEngineSummary(
      { managed_runner: "", team_engine: { mode: "inherit" } },
      globalCodex,
    );
    expect(rGlobal.source).toBe("global_default");
    expect(rGlobal.kind).toBe("external");
    expect(rGlobal.runner).toBe("codex");
    expect(rGlobal.shortBadge).toBe("Codex");

    // 3. Managed assistant (+ 外部助手) defaults to its own bound runner over global
    const rManaged = resolveEffectiveRoleEngineSummary(
      { managed_runner: "antigravity", team_engine: { mode: "inherit" } },
      globalCodex,
    );
    expect(rManaged.source).toBe("managed_default");
    expect(rManaged.runner).toBe("antigravity");
    expect(rManaged.shortBadge).toBe("Antigravity");

    // 2. Team role default overrides managed_runner & global
    const rTeam = resolveEffectiveRoleEngineSummary(
      {
        managed_runner: "antigravity",
        team_engine: { mode: "external", runner: "codex", model: "gpt-5.4" },
      },
      globalCodex,
    );
    expect(rTeam.source).toBe("team_role");
    expect(rTeam.runner).toBe("codex");

    // 1. Per-task temporary override wins over team_engine
    const rTask = resolveEffectiveRoleEngineSummary(
      {
        managed_runner: "antigravity",
        team_engine: { mode: "external", runner: "codex" },
        task_engine: { mode: "model", model: "deepseek/deepseek-chat" },
      },
      globalCodex,
    );
    expect(rTask.source).toBe("task_override");
    expect(rTask.kind).toBe("model");
    expect(rTask.shortBadge).toBe("API · deepseek/deepseek-chat");
  });

  it("round-trips compact selector values and builds task role_engines payload", () => {
    const agy = decodeCompactEngineValue("external:antigravity");
    expect(agy).toEqual({
      mode: "external",
      runner: "antigravity",
      model: "",
      thought_level: "",
    });
    expect(encodeCompactEngineValue(agy)).toBe("external:antigravity");

    const preserved = decodeCompactEngineValue("external:codex", {
      mode: "external",
      runner: "codex",
      model: "gpt-5.4",
      thought_level: "high",
    });
    expect(preserved.model).toBe("gpt-5.4");
    expect(preserved.thought_level).toBe("high");

    const createPayload = buildTaskRoleEnginesMap(
      ["r1", "r2"],
      {
        r1: { mode: "inherit" },
        r2: { mode: "external", runner: "codex" },
      },
      false,
    );
    expect(createPayload).toEqual({
      r2: { mode: "external", runner: "codex", model: "", thought_level: "" },
    });

    const patchPayload = buildTaskRoleEnginesMap(
      ["r1", "r2"],
      {
        r1: { mode: "inherit" },
        r2: { mode: "model", model: "openai/gpt-4.1" },
      },
      true,
    );
    expect(patchPayload).toEqual({
      r1: { mode: "inherit", runner: "", model: "", thought_level: "" },
      r2: {
        mode: "model",
        runner: "",
        model: "openai/gpt-4.1",
        thought_level: "",
      },
    });
  });
});

describe("workspaceReducers liveActivity engineLabel, snapshot restore, and stale run filtering", () => {
  it("hydrates live_activity snapshot including pure API model engineLabel and ignores stale request_id/seq", () => {
    const snap = hydrateLiveActivitySnapshot({
      request_id: "ai-team:task:run2",
      seq: 5,
      stage: "executing",
      role_name: "API 润色员",
      runner: "",
      engine_kind: "model",
      engine_label: "API 模型 · deepseek/deepseek-v3",
      thinking: "",
      tools: [{ id: "c1", title: "read_file: app.py", status: "done" }],
    });
    expect(snap).not.toBeNull();
    expect(snap?.engineLabel).toBe("API 模型 · deepseek/deepseek-v3");
    expect(snap?.tools[0]?.status).toBe("completed");

    // Stale event from old run1 is ignored
    const afterStaleRun = reduceLiveActivityFromEvent(snap, {
      type: "thinking_progress",
      group_id: "g1",
      request_id: "ai-team:task:run1",
      seq: 99,
      text: "旧轮次残余事件",
    });
    expect(afterStaleRun?.thinking).toBe("");

    // Out-of-order smaller seq in same run is ignored
    const afterOldSeq = reduceLiveActivityFromEvent(snap, {
      type: "thinking_progress",
      group_id: "g1",
      request_id: "ai-team:task:run2",
      seq: 3,
      text: "乱序旧序号",
    });
    expect(afterOldSeq?.thinking).toBe("");

    // Fresh seq in current run updates thinking while preserving engineLabel
    const afterValid = reduceLiveActivityFromEvent(snap, {
      type: "thinking_progress",
      group_id: "g1",
      request_id: "ai-team:task:run2",
      seq: 6,
      text: "正在核对接口返回结构",
    });
    expect(afterValid?.thinking).toBe("正在核对接口返回结构");
    expect(afterValid?.engineLabel).toBe("API 模型 · deepseek/deepseek-v3");
  });
});

it("keeps Pi provider IDs through task overrides and managed defaults", () => {
  const pi = {
    mode: "external" as const,
    runner: "pi",
    model: "local/vendor/code",
    thought_level: "high",
  };
  expect(encodeCompactEngineValue(pi)).toBe("external:pi");
  expect(decodeCompactEngineValue("external:pi", pi)).toEqual(pi);
  expect(
    decodeCompactEngineValue("external:pi", { ...pi, runner: "codex" }),
  ).toEqual({ ...pi, model: "", thought_level: "" });
  expect(buildTaskRoleEnginesMap(["expert"], { expert: pi })).toEqual({
    expert: pi,
  });
  expect(
    resolveEffectiveRoleEngineSummary({ managed_runner: "pi" }),
  ).toMatchObject({
    source: "managed_default",
    shortBadge: "Pi",
    runner: "pi",
  });
  expect(
    resolveEffectiveRoleEngineSummary({
      managed_runner: "codex",
      team_engine: pi,
    }),
  ).toMatchObject({ source: "team_role", shortBadge: "Pi", model: pi.model });
  expect(encodeCompactEngineValue({ ...pi, runner: "constructor" })).toBe(
    "inherit",
  );
});
