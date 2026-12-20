import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  localSessionsApi,
  type LocalSessionSummary,
  type LocalSessionsOverview,
} from "../../api/modules/localSessions";
import { clearSessionCaches, getCachedOverview } from "./sessionCaches";
import { useLocalSessionsStream } from "./useLocalSessionsStream";

const oldSession = {
  session_key: "codex:open",
  provider: "codex",
  title: "Open session",
  cwd: "/project",
  workspace_id: "local-old",
  workspace_name: "project",
  workspace_path: "/project",
  status: "running",
} as LocalSessionSummary;
function snapshot(session: LocalSessionSummary): LocalSessionsOverview {
  return {
    initialized: true,
    selected_workspace_ids: [session.workspace_id],
    selected_providers: [],
    total_sessions: 1,
    running_sessions: session.status === "running" ? 1 : 0,
    engines: [],
    recent: [session],
    workspaces: [
      {
        workspace_id: session.workspace_id,
        workspace_name: session.workspace_name,
        workspace_path: session.workspace_path,
        is_registered: !session.workspace_id.startsWith("local-"),
        session_count: 1,
        running_count: session.status === "running" ? 1 : 0,
        sessions: [session],
      },
    ],
  };
}

beforeEach(() => clearSessionCaches());
afterEach(() => vi.restoreAllMocks());

it("requests an initial stream snapshot when the first list request failed", async () => {
  vi.spyOn(localSessionsApi, "list").mockRejectedValue(new Error("offline"));
  const subscribe = vi
    .spyOn(localSessionsApi, "subscribe")
    .mockImplementation(() => vi.fn());
  const { result } = renderHook(() => useLocalSessionsStream("all"));
  await waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
  expect(subscribe.mock.calls[0][2]).toEqual({ skipInitial: false });
  act(() => subscribe.mock.calls[0][1].onSnapshot(snapshot(oldSession)));
  expect(result.current.error).toBe("");
  expect(result.current.overview?.recent[0]).toEqual(oldSession);
});

it("renders a created session immediately and replaces its pending key without duplication", async () => {
  vi.spyOn(localSessionsApi, "list").mockResolvedValue(snapshot(oldSession));
  vi.spyOn(localSessionsApi, "subscribe").mockImplementation(() => vi.fn());
  const { result } = renderHook(() => useLocalSessionsStream("all"));
  await waitFor(() => expect(result.current.overview).not.toBeNull());
  const pending = { ...oldSession, session_key: "codex:pending-1" };
  const real = {
    ...oldSession,
    session_key: "codex:real",
    pending_session_key: pending.session_key,
  };
  act(() => result.current.applyUpdatedSession(pending, true));
  expect(result.current.overview?.recent[0]).toEqual(pending);
  act(() => result.current.applyUpdatedSession(real));
  expect(result.current.overview?.recent).toEqual([real, oldSession]);
  expect(result.current.overview?.total_sessions).toBe(2);
  expect(result.current.overview?.workspaces[0].sessions).toEqual([
    real,
    oldSession,
  ]);
});

it("isolates cached data for session-only logins", async () => {
  const key = "auth_token";
  try {
    sessionStorage.setItem(key, "first QA session");
    vi.spyOn(localSessionsApi, "list").mockResolvedValue(snapshot(oldSession));
    vi.spyOn(localSessionsApi, "subscribe").mockImplementation(() => vi.fn());
    renderHook(() => useLocalSessionsStream("all"));
    await waitFor(() => expect(getCachedOverview("all")).not.toBeNull());
    sessionStorage.setItem(key, "second QA session");
    expect(getCachedOverview("all")).toBeNull();
  } finally {
    sessionStorage.removeItem(key);
  }
});

it("keeps an open session's repaired workspace when an older detail request finishes", async () => {
  let onSnapshot!: (value: LocalSessionsOverview) => void;
  vi.spyOn(localSessionsApi, "list").mockResolvedValue(snapshot(oldSession));
  vi.spyOn(localSessionsApi, "subscribe").mockImplementation(
    (_status, handlers) => {
      onSnapshot = handlers.onSnapshot;
      return () => {};
    },
  );
  const { result } = renderHook(() => useLocalSessionsStream("all"));
  await waitFor(() => expect(onSnapshot).toBeDefined());
  const repaired = {
    ...oldSession,
    workspace_id: "code-registered",
    workspace_name: "Registered",
  };
  act(() => onSnapshot(snapshot(repaired)));
  act(() =>
    result.current.applyUpdatedSession({
      ...oldSession,
      title: "Latest title",
      status: "idle",
    }),
  );
  const current = result.current.overview!;
  expect(current.recent[0].workspace_id).toBe("code-registered");
  expect(current.recent[0].workspace_name).toBe("Registered");
  expect(current.recent[0].title).toBe("Latest title");
  expect(current.workspaces[0].sessions[0]).toEqual(current.recent[0]);
  expect(current.running_sessions).toBe(0);
  expect(getCachedOverview("all")?.recent[0]).toEqual(current.recent[0]);
});
