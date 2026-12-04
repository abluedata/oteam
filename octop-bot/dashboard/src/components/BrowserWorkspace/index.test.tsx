import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BrowserWorkspace from "./index";

const stableT = (key: string) => key;
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: stableT,
    i18n: { language: "zh", changeLanguage: () => Promise.resolve() },
  }),
}));

const streamMock = vi.hoisted(() => ({
  status: "streaming" as const,
  tabs: [
    { id: "tab-1", url: "about:blank", title: "about:blank", active: true },
  ],
  sessionInfo: {
    session_id: "user-1-bot-a",
    state: "streaming",
    control_owner: "agent" as const,
    current_url: "about:blank",
    conversation_id: "user-1-bot-a",
    channel_source: "dashboard",
  },
  connect: vi.fn(),
  sendEvent: vi.fn(() => true),
  navigate: vi.fn(),
  switchTab: vi.fn(),
  closeTab: vi.fn(),
  newTab: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("../../hooks/useBrowserStream", () => ({
  useBrowserStream: () => streamMock,
}));

vi.mock("../../hooks/useAutoViewportResize", () => ({
  useAutoViewportResize: vi.fn(),
}));

vi.mock("../../api", () => ({
  api: {
    getSessions: vi.fn(async () => ({ ok: true, sessions: [] })),
    handoff: vi.fn(async () => ({ ok: true, session: null })),
  },
}));

vi.mock("../../api/modules/bridge", () => ({
  bridgeApi: {
    getBrowserSessions: vi.fn(async () => ({ ok: true, sessions: [] })),
    browserHandoff: vi.fn(async () => ({ ok: true, session: null })),
  },
}));

vi.mock("../BrowserViewer", async () => {
  const React = await import("react");
  const MockBrowserViewer = React.forwardRef(
    (
      props: {
        navUrl: string;
        onNavUrlChange: (v: string) => void;
        onNavigate: (v: string) => void;
      },
      ref: React.ForwardedRef<{ paintFrame: (d: string) => void }>,
    ) => {
      React.useImperativeHandle(ref, () => ({ paintFrame: vi.fn() }), []);
      return (
        <div>
          <input
            aria-label="browser-url"
            value={props.navUrl}
            onChange={(e) => props.onNavUrlChange(e.target.value)}
          />
          <button type="button" onClick={() => props.onNavigate(props.navUrl)}>
            go
          </button>
        </div>
      );
    },
  );
  return { default: MockBrowserViewer, BrowserViewer: MockBrowserViewer };
});

describe("BrowserWorkspace default URL", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    streamMock.tabs = [
      { id: "tab-1", url: "about:blank", title: "about:blank", active: true },
    ];
    streamMock.sessionInfo = {
      session_id: "user-1-bot-a",
      state: "streaming",
      control_owner: "agent",
      current_url: "about:blank",
      conversation_id: "user-1-bot-a",
      channel_source: "dashboard",
    };
  });

  it("defaults the address bar to the current site origin instead of cloud.tencent.com", async () => {
    const user = userEvent.setup();
    render(<BrowserWorkspace sessionId="user-1-bot-a" />);

    const input = screen.getByLabelText("browser-url") as HTMLInputElement;
    expect(input.value).toBe(window.location.origin);
    expect(input.value).not.toContain("cloud.tencent.com");

    await user.click(screen.getByRole("button", { name: "go" }));
    expect(streamMock.navigate).toHaveBeenCalledWith(window.location.origin);
  });

  it("resets back to the current site origin when switching sessions onto a blank browser", () => {
    streamMock.tabs = [
      {
        id: "tab-1",
        url: "https://example.org/page",
        title: "Example",
        active: true,
      },
    ];
    const { rerender } = render(<BrowserWorkspace sessionId="user-1-bot-a" />);
    const input = screen.getByLabelText("browser-url") as HTMLInputElement;
    expect(input.value).toBe("https://example.org/page");

    streamMock.tabs = [
      { id: "tab-2", url: "about:blank", title: "about:blank", active: true },
    ];
    streamMock.sessionInfo = {
      ...streamMock.sessionInfo,
      session_id: "user-1-bot-b",
      current_url: "about:blank",
    };
    rerender(<BrowserWorkspace sessionId="user-1-bot-b" />);
    expect(input.value).toBe(window.location.origin);
  });
});
