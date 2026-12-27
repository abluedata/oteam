import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { useSessionNavigation } from "./useSessionNavigation";
import { sessionDraftStore } from "./NewSessionHero";
import { describeSessionTabs } from "./describeSessionTabs";
import { resolvePaneSession, selectSplitVisiblePanes } from "./useSessionPanes";

afterEach(() => sessionDraftStore.clear());

function session(key: string, pending?: string): LocalSessionSummary {
  return {
    session_key: key,
    pending_session_key: pending,
    provider: key.split(":")[0],
  } as LocalSessionSummary;
}
const a = session("codex:a");
const b = session("codex:b");
const chief = session("oteam:chief:one");
const appRef = { id: "app_example", title: "Release board" };

function open(path: string, sessions = [a, b], narrow = false) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/sessions" element={children} />
          <Route path="/sessions/s/:sessionKey" element={children} />
          <Route path="/sessions/:agentId/:threadId?" element={children} />
        </Routes>
      </MemoryRouter>
    );
  }
  return renderHook(
    (list: LocalSessionSummary[]) => ({
      ...useSessionNavigation(list, list[0]?.session_key ?? null, narrow),
      path: useLocation().pathname,
      navigate: useNavigate(),
    }),
    { wrapper: Wrapper, initialProps: sessions },
  );
}

it("prepares the app session in a separate tab without overwriting a pending prompt", () => {
  const { result } = open("/sessions/s/codex%3Aa");
  act(() => result.current.openNewInPane("ws", { newTab: true }));
  const first = result.current.activePaneId;
  const original = { workspaceId: "ws", draft: "still writing" };
  sessionDraftStore.set(`new:${first}`, original);
  act(() => {
    expect(result.current.openDraft("apps-7", "my app", appRef)).toBe(true);
  });
  const second = result.current.activePaneId;
  expect(second).not.toBe(first);
  expect(result.current.activePane.newWorkspaceId).toBe("apps-7");
  expect(sessionDraftStore.get(`new:${first}`)).toEqual(original);
  expect(sessionDraftStore.get(`new:${second}`)).toEqual({
    workspaceId: "apps-7",
    draft: "my app",
  });
  expect(result.current.path).toBe("/sessions");
  act(() => result.current.openNewInPane("another", { newTab: true }));
  expect(result.current.activePaneId).not.toBe(second);
  expect(
    result.current.panes.find((pane) => pane.id === second)?.newWorkspaceId,
  ).toBe("apps-7");
  const empty = result.current.activePaneId;
  act(() => result.current.openNewInPane("chosen", { newTab: true }));
  expect(result.current.activePaneId).toBe(empty);
  expect(result.current.activePane.newWorkspaceId).toBe("chosen");
  const { tabDescriptors } = describeSessionTabs(
    result.current.panes,
    () => null,
    "New",
    "Untitled",
  );
  expect(tabDescriptors.find((tab) => tab.paneId === second)?.title).toBe(
    "Release board",
  );
  expect(tabDescriptors.find((tab) => tab.paneId === empty)?.title).toBe("New");
  act(() => result.current.assignPaneSession(second, "codex:created", true));
  act(() => result.current.focusPane(second));
  expect(result.current.activePane.app).toEqual(appRef);
  act(() => result.current.openSessionInActivePane("codex:elsewhere"));
  expect(result.current.activePane.app).toBeUndefined();
});

it("replaces a single unused placeholder and respects the session tab limit", () => {
  const { result } = open("/sessions", [], true);
  act(() => {
    expect(result.current.openDraft("apps-1", "first", appRef)).toBe(true);
  });
  expect(result.current.panes).toHaveLength(1);
  expect(result.current.mobileDetailOpen).toBe(true);
  for (let i = 1; i < 8; i++) {
    act(() => {
      expect(result.current.openDraft("apps-1", "another", appRef)).toBe(true);
    });
  }
  act(() => {
    expect(result.current.openDraft("apps-1", "overflow", appRef)).toBe(false);
  });
  expect(sessionDraftStore.size).toBe(8);
  const active = result.current.activePaneId;
  act(() => result.current.openNewInPane("wrong-workspace", { newTab: true }));
  expect(result.current.activePaneId).toBe(active);
  expect(result.current.activePane.newWorkspaceId).toBe("apps-1");
});

it("pins the initial thread across reordered snapshots and never substitutes an unrelated one", () => {
  const { result, rerender } = open("/sessions");
  rerender([b, a]);
  expect(result.current.activePane.sessionKey).toBe(a.session_key);
  act(() => result.current.openSessionInSplit(a, b.session_key));
  expect(result.current.panes).toHaveLength(1);
  expect(
    resolvePaneSession({
      pane: result.current.activePane,
      isPrimary: true,
      allSessions: [b],
      defaultSession: b,
    }),
  ).toBeNull();
});

it("keeps the selected pane in the URL through split, focus, maximize, and close", () => {
  const { result } = open("/sessions/s/codex%3Aa");
  const first = result.current.activePaneId;
  act(() => result.current.openSessionInSplit(b, a.session_key));
  const second = result.current.activePaneId;
  expect(result.current.path).toBe("/sessions/s/codex%3Ab");
  act(() => result.current.focusPane(first));
  expect(result.current.path).toBe("/sessions/s/codex%3Aa");
  act(() => result.current.maximizePane(second));
  expect(result.current.path).toBe("/sessions/s/codex%3Ab");
  act(() => result.current.closePane(second));
  expect(result.current.path).toBe("/sessions/s/codex%3Aa");
});

it("leaves a new tab open in the background without hijacking or reviving a closed pane", () => {
  const { result } = open("/sessions/s/codex%3Aa");
  const first = result.current.activePaneId;
  act(() => result.current.openNewInPane("ws", { newTab: true }));
  const second = result.current.activePaneId;
  act(() => result.current.focusPane(first));
  act(() => result.current.assignPaneSession(second, b.session_key, true));
  expect(result.current.activePaneId).toBe(first);
  expect(result.current.panes[1].sessionKey).toBe(b.session_key);
  act(() => result.current.closePane(second));
  act(() => result.current.assignPaneSession(second, "codex:late", true));
  expect(result.current.panes).toHaveLength(1);
  expect(result.current.activePaneId).toBe(first);
  expect(result.current.path).toBe("/sessions/s/codex%3Aa");
});

it("uses the real ID after pending output and decodes a literal percent only once", () => {
  const pending = session("codex:pending-one");
  const { result, rerender } = open("/sessions/s/codex%3Apending-one", [
    pending,
  ]);
  const actual = session("codex:100%", pending.session_key);
  rerender([actual]);
  expect(result.current.activePane.sessionKey).toBe(actual.session_key);
  expect(result.current.path).toBe("/sessions/s/codex%3A100%25");
  expect(
    open(result.current.path, [actual]).result.current.activePane.sessionKey,
  ).toBe("codex:100%");
});

it("honors embedded chat navigation and does not mount competing Oteam hosts", () => {
  const other = session("oteam:worker:two");
  const { result } = open("/sessions/s/oteam%3Achief%3Aone", [chief, other]);
  act(() => result.current.navigate("/sessions/chief/new-thread"));
  expect(result.current.activePane.sessionKey).toBe("oteam:chief:new-thread");
  act(() => result.current.openSessionInSplit(other, chief.session_key));
  expect(result.current.panes).toHaveLength(1);
  act(() => result.current.openNewInPane("ws", { split: true }));
  act(() =>
    result.current.assignPaneSession(
      result.current.activePaneId,
      chief.session_key,
      true,
    ),
  );
  const visible = selectSplitVisiblePanes(
    result.current.panes,
    result.current.activePaneId,
  );
  expect(visible.map((p) => p.sessionKey)).toEqual([chief.session_key]);
});

it("keeps the phone list in history across detail changes and both back controls", () => {
  const { result } = open("/sessions", [a, b], true);
  act(() => {
    result.current.openSessionInActivePane(b.session_key);
    result.current.setMobileDetailOpen(true);
  });
  expect(result.current.path).toBe("/sessions/s/codex%3Ab");
  act(() => result.current.openSessionInActivePane(a.session_key));
  act(() => result.current.navigate(-1));
  expect(result.current.path).toBe("/sessions");
  expect(result.current.mobileDetailOpen).toBe(false);
  act(() => result.current.navigate(1));
  expect(result.current.mobileDetailOpen).toBe(true);
  expect(result.current.path).toBe("/sessions/s/codex%3Aa");
  act(() => result.current.backToList());
  expect(result.current.path).toBe("/sessions");
  expect(result.current.mobileDetailOpen).toBe(false);
});

it("returns mobile users to the list without a stale detail URL", () => {
  const { result } = open("/sessions/s/codex%3Aa", [a, b], true);
  act(() => result.current.backToList());
  expect(result.current.mobileDetailOpen).toBe(false);
  expect(result.current.path).toBe("/sessions");
});

it("closes a batch and leaves a blank workspace tab after closing all", () => {
  const { result } = open("/sessions/s/codex%3Aa");
  const first = result.current.activePaneId;
  act(() => result.current.openSessionInSplit(b, a.session_key));
  act(() => result.current.closePane([result.current.activePaneId]));
  expect(result.current.activePaneId).toBe(first);
  act(() => result.current.closePane([first], "ws"));
  expect(result.current.panes).toMatchObject([
    { mode: "new", newWorkspaceId: "ws" },
  ]);
  expect(result.current.path).toBe("/sessions");
});
