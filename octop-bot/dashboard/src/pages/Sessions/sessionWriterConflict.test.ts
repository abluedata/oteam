import { expect, it } from "vitest";
import { isCodexWriterConflict } from "./sessionWriterConflict";

it("recognizes resume conflicts in HTTP error details and streamed diagnostics", () => {
  const reason =
    "WARN icon path ERROR thread-store conflict: thread abc already has an active writer (code -32600)";
  const http = new Error(
    JSON.stringify({ error: { message: "执行失败", details: { reason } } }),
  );
  expect(isCodexWriterConflict("codex:abc", http)).toBe(true);
  expect(isCodexWriterConflict("codex:abc", reason)).toBe(true);
  expect(isCodexWriterConflict("codex:abc", "connection timed out")).toBe(
    false,
  );
  expect(isCodexWriterConflict("claude_code:abc", reason)).toBe(false);
});
