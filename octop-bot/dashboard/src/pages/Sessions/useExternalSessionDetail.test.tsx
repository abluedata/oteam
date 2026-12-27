import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  localSessionsApi,
  type LocalSessionDetail,
  type LocalSessionTurnEvent,
} from "../../api/modules/localSessions";
import { useExternalSessionDetail } from "./useExternalSessionDetail";

import { message } from "../../utils/antdMessage";
import { clearSessionCaches, rememberAcceptedTurn } from "./sessionCaches";

vi.mock("../../utils/antdMessage", () => ({
  message: { warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const noop = () => {};
let callbacks: {
  onEvent: (event: LocalSessionTurnEvent) => void;
  onError?: () => void;
  onClose?: () => void;
};
const detail = (active: boolean): LocalSessionDetail => ({
  session: {
    session_key: "codex:trace",
    provider: "codex",
    provider_label: "Codex",
    native_id: "trace",
    title: "Trace",
    cwd: "/repo",
    workspace_id: "repo",
    workspace_name: "Repo",
    workspace_path: "/repo",
    is_turn_active: active,
  } as LocalSessionDetail["session"],
  messages: [],
  has_more: false,
});
function mount(onTurnEnd?: (conflict: boolean) => void) {
  return renderHook(() =>
    useExternalSessionDetail({
      onTurnEnd,
      sessionKey: "codex:trace",
      sessionTurnActive: true,
      onSessionUpdated: noop,
    }),
  );
}

beforeEach(() => {
  clearSessionCaches();
  vi.spyOn(localSessionsApi, "detail").mockResolvedValue(detail(true));
  vi.spyOn(localSessionsApi, "subscribeTurn").mockImplementation(
    (_key, handlers) => {
      callbacks = handlers;
      return vi.fn();
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("live session execution recovery", () => {
  it("replaces replayed snapshots and updates tools without repeating steps", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.detailLoading).toBe(false));
    const snapshot: LocalSessionTurnEvent = {
      type: "snapshot",
      activities: [
        { id: "t", kind: "text", text: "Check" },
        { id: "c", kind: "tool", title: "npm test", status: "running" },
      ],
    };
    act(() => {
      callbacks.onEvent(snapshot);
      callbacks.onEvent(snapshot);
      callbacks.onEvent({
        type: "activity",
        activity: {
          id: "c",
          kind: "tool",
          title: "npm test",
          status: "completed",
          output: "passed",
        },
      });
      callbacks.onEvent({ type: "delta", text: "Done" });
    });
    expect(result.current.liveActivities).toHaveLength(3);
    expect(result.current.liveActivities[1].output).toBe("passed");
    expect(result.current.liveDelta).toBe("CheckDone");
  });

  it("retains live process until completed history has loaded", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.detailLoading).toBe(false));
    act(() => callbacks.onEvent({ type: "delta", text: "working" }));
    let finish!: (value: LocalSessionDetail) => void;
    vi.mocked(localSessionsApi.detail).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => callbacks.onEvent({ type: "done" }));
    expect(result.current.liveActivities[0].text).toBe("working");
    await act(async () => {
      finish({
        ...detail(false),
        messages: [
          {
            message_id: "answer",
            role: "assistant",
            content: "working",
            model: "",
            thinking: "",
            tool_summary: "",
            created_at: null,
          },
        ],
      });
    });
    expect(result.current.liveActivities).toEqual([]);
    expect(result.current.turnActive).toBe(false);
  });

  it("reconnects after a broken stream and cancels retry after unmount", async () => {
    const { unmount } = mount();
    await waitFor(() =>
      expect(localSessionsApi.subscribeTurn).toHaveBeenCalledTimes(1),
    );
    vi.useFakeTimers();
    act(() => callbacks.onError?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(localSessionsApi.subscribeTurn).toHaveBeenCalledTimes(2);
    act(() => callbacks.onClose?.());
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(localSessionsApi.subscribeTurn).toHaveBeenCalledTimes(2);
  });
});

it("keeps a finished trace while successful history responses are still empty", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.detailLoading).toBe(false));
  act(() => callbacks.onEvent({ type: "delta", text: "new answer" }));
  vi.mocked(localSessionsApi.detail).mockResolvedValue(detail(false));
  await act(async () => callbacks.onEvent({ type: "done" }));
  expect(result.current.turnActive).toBe(false);
  expect(result.current.liveActivities[0]?.text).toBe("new answer");
});

it("retries incomplete history and stops polling after the current answer is saved", async () => {
  const { result, unmount } = mount();
  await waitFor(() => expect(result.current.detailLoading).toBe(false));
  vi.useFakeTimers();
  act(() => {
    callbacks.onEvent({
      type: "snapshot",
      started_at: 100,
      prompt: "fix",
      activities: [{ id: "t", kind: "text", text: "final answer" }],
    });
  });
  const user = {
    message_id: "u",
    role: "user" as const,
    content: "fix",
    created_at: 100,
    thinking: "",
    tool_summary: "",
    model: "",
  };
  vi.mocked(localSessionsApi.detail).mockResolvedValue({
    ...detail(false),
    messages: [user],
  });
  await act(async () => callbacks.onEvent({ type: "done" }));
  expect(result.current.liveActivities).toHaveLength(1);
  vi.mocked(localSessionsApi.detail).mockResolvedValue({
    ...detail(false),
    messages: [
      user,
      { ...user, message_id: "a", role: "assistant", content: "final answer" },
    ],
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500);
  });
  expect(result.current.liveActivities).toEqual([]);
  const calls = vi.mocked(localSessionsApi.detail).mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(localSessionsApi.detail).toHaveBeenCalledTimes(calls);
  unmount();
});

it("cancels pending history retries when the pane unmounts", async () => {
  const { unmount } = mount();
  await waitFor(() =>
    expect(localSessionsApi.subscribeTurn).toHaveBeenCalled(),
  );
  vi.useFakeTimers();
  act(() => callbacks.onEvent({ type: "delta", text: "answer" }));
  vi.mocked(localSessionsApi.detail).mockResolvedValue(detail(false));
  await act(async () => callbacks.onEvent({ type: "done" }));
  const calls = vi.mocked(localSessionsApi.detail).mock.calls.length;
  unmount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(localSessionsApi.detail).toHaveBeenCalledTimes(calls);
});

it("reports a Codex writer conflict without dumping CLI stderr", async () => {
  const onEnd = vi.fn();
  const warn = vi.mocked(message.warning);
  const { result } = mount(onEnd);
  await waitFor(() => expect(result.current.detailLoading).toBe(false));
  vi.mocked(localSessionsApi.detail).mockResolvedValue(detail(false));
  await act(async () =>
    callbacks.onEvent({
      type: "error",
      message:
        "WARN icon path ERROR thread-store conflict: thread trace already has an active writer",
    }),
  );
  expect(onEnd).toHaveBeenCalledWith(true);
  expect(warn).toHaveBeenCalledOnce();
  expect(warn.mock.calls[0][0]).not.toContain("WARN");
});

it("keeps accepted text while the pending key resolves and native history is empty", async () => {
  const base = detail(true);
  const pending = "codex:pending-first";
  const sent = {
    message_id: "optimistic-1",
    role: "user" as const,
    content: "星河-42",
    provider: "codex" as const,
    created_at: 100,
    model: "gpt-6.3-astra",
    thinking: "",
    tool_summary: "",
  };
  rememberAcceptedTurn(
    { ...base, session: { ...base.session, session_key: pending } },
    sent,
  );
  const onSessionUpdated = vi.fn();
  vi.mocked(localSessionsApi.detail).mockResolvedValue({
    ...base,
    session: { ...base.session, pending_session_key: pending },
  });
  const { result } = renderHook(() =>
    useExternalSessionDetail({
      sessionKey: base.session.session_key,
      pendingSessionKey: pending,
      sessionTurnActive: true,
      onSessionUpdated,
    }),
  );
  expect(result.current.messages).toEqual([sent]);
  await waitFor(() => expect(onSessionUpdated).toHaveBeenCalled());
  act(() =>
    callbacks.onEvent({
      type: "snapshot",
      prompt: sent.content,
      started_at: 100,
      activities: [],
    }),
  );
  expect(result.current.messages).toEqual([sent]);
});
