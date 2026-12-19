import { afterEach, describe, expect, it } from "vitest";
import { getSnapshot, ingestHarnessChunk, removeSession } from "./chatStore";

const SESSION = "test-stream-error-finalize";

describe("finalizeStreamingMessages stream-error promotion", () => {
  afterEach(() => {
    removeSession(SESSION);
  });

  it("does not promote a normal answer that mentions rate limits", () => {
    ingestHarnessChunk(SESSION, {
      type: "token",
      node: "agent",
      content: "If you hit Error code: 429 rate_limit, wait a minute.",
    });
    ingestHarnessChunk(SESSION, { type: "done" });
    const msgs = getSnapshot(SESSION).messages.filter(
      (message) => message.role === "assistant",
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.status).toBe("done");
  });

  it("promotes model-retry envelopes to error", () => {
    ingestHarnessChunk(SESSION, {
      type: "token",
      node: "agent",
      content: "Model call failed after 3 attempts with RuntimeError: boom",
    });
    ingestHarnessChunk(SESSION, { type: "done" });
    const msgs = getSnapshot(SESSION).messages.filter(
      (message) => message.role === "assistant",
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.status).toBe("error");
    expect(msgs[0]?.errorInfo).toEqual({
      code: "stream_error",
      source: "model_retry",
    });
  });

  it("marks an external executor failure as an error and retains its details", () => {
    const raw =
      "⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found";
    ingestHarnessChunk(SESSION, {
      type: "token",
      node: "agent",
      content: raw.slice(0, 40),
    });
    ingestHarnessChunk(SESSION, {
      type: "token",
      node: "agent",
      content: raw.slice(40),
    });
    ingestHarnessChunk(SESSION, { type: "done" });
    const state = getSnapshot(SESSION);
    const assistant = state.messages.filter(
      (message) => message.role === "assistant",
    );
    expect(assistant).toHaveLength(1);
    expect(assistant[0]).toMatchObject({
      content: raw,
      status: "error",
      errorInfo: { code: "stream_error", source: "external_agent" },
    });
    expect(state.isStreaming).toBe(false);
  });

  it("renders an explicit authentication error and stops loading", () => {
    ingestHarnessChunk(SESSION, {
      type: "error",
      message: "模型服务鉴权失败，请检查 API Key。",
    });
    ingestHarnessChunk(SESSION, { type: "done" });
    const state = getSnapshot(SESSION);
    const errors = state.messages.filter(
      (message) => message.status === "error",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.content).toContain("鉴权失败");
    expect(state.isStreaming).toBe(false);
  });
});
