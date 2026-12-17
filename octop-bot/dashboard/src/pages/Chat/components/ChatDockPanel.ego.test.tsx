import { useBrowserOpeners } from "../hooks/useBrowserOpeners";
import type { EgoBrowser } from "../../../hooks/useEgoBrowser";
import {
  act,
  renderHook,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi, afterEach } from "vitest";
import { useChatDockPanel } from "../hooks/useChatDockPanel";
it("opens the ego dock without navigating or mounting a built-in browser tab", () => {
  const before = location.href;
  const { result } = renderHook(() => useChatDockPanel(false, "a"));
  act(() => result.current.openFileAt("notes.txt"));
  act(() => {
    result.current.openEgoTab();
    result.current.openEgoTab();
  });
  expect(result.current.openTabs.map((tab) => tab.kind)).toEqual([
    "file",
    "ego",
  ]);
  expect(result.current.activeTabId).toBe("ego");
  expect(result.current.dockMode).toBe("right");
  expect(location.href).toBe(before);
});
const check = vi.hoisted(() => vi.fn(async () => ({ browsers_ok: true })));
vi.mock("../../../api/modules/browser", () => ({
  browserApi: { checkEnvStatus: check },
}));
vi.mock("../ChatRouteContext", () => ({ useChatNavigate: () => vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
});
it("only probes Chrome for the built-in path", async () => {
  // jsdom does not implement pseudo-element measurements used by Ant Modal.
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el) => computed(el));
  const openEgoTab = vi.fn(),
    toggleBrowserPanel = vi.fn();
  function Host({ available }: { available: boolean }) {
    const { handleToggleBrowserPanel, enginePicker } = useBrowserOpeners({
      browserSessionId: null,
      bridgeConnectionId: null,
      isMobile: false,
      resolvedAgentId: "agent",
      ego: { available, scope: "scope" } as EgoBrowser,
      toggleBrowserPanel,
      openBrowserTab: vi.fn(),
      openEgoTab,
    });
    return (
      <>
        <button onClick={handleToggleBrowserPanel}>choose</button>
        {enginePicker}
      </>
    );
  }
  const { rerender } = render(<Host available />);
  fireEvent.click(screen.getByText("choose"));
  fireEvent.click(await screen.findByText("ego-lite"));
  expect(check).not.toHaveBeenCalled();
  expect(openEgoTab).toHaveBeenCalledOnce();
  rerender(<Host available={false} />);
  fireEvent.click(screen.getByText("choose"));
  await waitFor(() => expect(toggleBrowserPanel).toHaveBeenCalledOnce());
  expect(check).toHaveBeenCalledOnce();
});
