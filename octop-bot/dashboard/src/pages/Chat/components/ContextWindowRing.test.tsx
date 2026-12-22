import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import {
  getSnapshot,
  ingestHarnessChunk,
  removeSession,
} from "../hooks/chatStore";
import ContextWindowRing from "./ContextWindowRing";
import { ContextNotice } from "./ContextNotice";
import { octopThreadsApi } from "../../../api/modules/octopThreads";

afterEach(() => {
  removeSession("one");
  removeSession("two");
  vi.restoreAllMocks();
});

it("opens a keyboard-accessible control and respects busy sessions", async () => {
  const onCompact = vi.fn();
  vi.spyOn(octopThreadsApi, "contextUsage").mockResolvedValue({
    max_tokens: 1000,
    used_tokens: 850,
    segments: [],
  });
  const props = {
    usedTokens: 850,
    maxTokens: 1000,
    agentId: "a",
    threadId: "one",
    onCompact,
  };
  const { rerender } = render(<ContextWindowRing {...props} compactDisabled />);
  fireEvent.click(screen.getByRole("button"));
  const button = await screen.findByText("chat.contextWindow.compact");
  expect(button.closest("button")).toBeDisabled();
  rerender(<ContextWindowRing {...props} />);
  fireEvent.click(button);
  expect(onCompact).toHaveBeenCalledTimes(1);
});

it("keeps manual usage and automatic progress on their own thread, ignoring old snapshots", async () => {
  const usage = (input_tokens: number) =>
    ingestHarnessChunk("one", {
      type: "state_update",
      node: "model",
      data: { messages: [{ usage_metadata: { input_tokens } }] },
    });
  usage(850);
  ingestHarnessChunk("one", {
    type: "slash_action",
    action: "context_compacted",
    removed_tokens: 690,
  });
  expect(getSnapshot("one").contextUsage?.input_tokens).toBe(160);
  expect(getSnapshot("two").compaction).toBeUndefined();
  ingestHarnessChunk("one", {
    type: "state_snapshot",
    data: { _summarization_event: { cutoff_index: 1 } },
  });
  expect(getSnapshot("one").compaction).toEqual({
    phase: "done",
    before: 850,
    after: 160,
  });
  usage(920);
  ingestHarnessChunk("one", {
    type: "custom",
    data: { kind: "context_compaction", phase: "started" },
  });
  expect(getSnapshot("one").compaction?.phase).toBe("started");
  ingestHarnessChunk("one", {
    type: "state_update",
    node: "model",
    data: {
      _summarization_event: { cutoff_index: 10 },
      messages: [{ usage_metadata: { input_tokens: 110 } }],
    },
  });
  await waitFor(() =>
    expect(getSnapshot("one").compaction).toEqual({
      phase: "done",
      before: 920,
      after: 110,
    }),
  );
});

it("offers overflow recovery only when allowed and reports measured changes", () => {
  const onCompact = vi.fn();
  const { rerender } = render(
    <ContextNotice
      max={1000}
      error="Context remains above the input budget after compaction"
      onCompact={onCompact}
      disabled
    />,
  );
  const action = screen.getByRole("button");
  expect(action).toBeDisabled();
  rerender(
    <ContextNotice
      max={1000}
      error="context_length_exceeded"
      onCompact={onCompact}
    />,
  );
  fireEvent.click(action);
  expect(onCompact).toHaveBeenCalledTimes(1);
  rerender(
    <ContextNotice
      max={1000}
      progress={{ phase: "done", before: 850, after: 160 }}
      onCompact={onCompact}
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent("85% → 16%");
});

it("uses the live post-compaction snapshot even when the archived text exceeds the old estimate", () => {
  ingestHarnessChunk("one", {
    type: "slash_action",
    action: "context_compacted",
    removed_tokens: 900,
    before_tokens: 850,
    after_tokens: 160,
    max_tokens: 1000,
  });
  expect(getSnapshot("one").contextUsage?.input_tokens).toBe(160);
  expect(getSnapshot("one").compaction).toMatchObject({
    before: 850,
    after: 160,
    max: 1000,
  });
});

it("does not let a slow usage response replace another session's breakdown", async () => {
  let resolve!: (data: {
    used_tokens: number;
    max_tokens: number;
    segments: [];
  }) => void;
  vi.spyOn(octopThreadsApi, "contextUsage").mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const props = {
    usedTokens: 200,
    maxTokens: 1000,
    agentId: "a",
    threadId: "one",
    onCompact: vi.fn(),
  };
  const { rerender } = render(<ContextWindowRing {...props} />);
  fireEvent.click(screen.getByRole("button"));
  rerender(<ContextWindowRing {...props} threadId="two" />);
  await act(async () =>
    resolve({ used_tokens: 9999, max_tokens: 10000, segments: [] }),
  );
  expect(screen.getByRole("button")).toHaveTextContent("20");
});
