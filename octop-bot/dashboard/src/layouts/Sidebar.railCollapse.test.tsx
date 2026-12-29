import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Sidebar's import graph reaches pdfjs, which reads DOMMatrix at load time.
vi.hoisted(() => {
  if (typeof globalThis.DOMMatrix === "undefined") {
    globalThis.DOMMatrix = class DOMMatrix {} as unknown as typeof DOMMatrix;
  }
});
import { LayoutModeProvider } from "../context/LayoutModeContext";
import { CurrentUserProvider } from "../hooks/useCurrentUser";
import type { OctopUser } from "../api/modules/auth";
import { LAYOUT_MODE_KEY } from "./layoutModeStorage";
import Sidebar from "./Sidebar";
import styles from "./Sidebar.module.less";

vi.mock("../components/AvatarDropdown", () => ({
  default: () => null,
}));
vi.mock("../hooks/useUpdateStatus", () => ({
  useUpdateStatus: () => ({ hasUpdate: false }),
}));
vi.mock("../hooks/useServerCapabilities", () => ({
  useServerCapabilities: () => ({ mobileEnabled: false, loading: false }),
}));

const defaultUser = {
  id: 1,
  username: "xiaoli",
  role: "user",
  permissions: ["chat", "octop_bot", "octop_bot_myai", "octop_bot_exp"],
} as OctopUser;

function renderSidebar(opts: {
  collapsed: boolean;
  onToggle?: () => void;
  isMobile?: boolean;
  user?: OctopUser;
}) {
  return render(
    <CurrentUserProvider
      user={opts.user ?? defaultUser}
      setUser={() => undefined}
    >
      <LayoutModeProvider>
        <MemoryRouter initialEntries={["/chat"]}>
          <Sidebar
            selectedKey="chat"
            collapsed={opts.collapsed}
            onToggle={opts.onToggle ?? (() => undefined)}
            isMobile={opts.isMobile ?? false}
          />
        </MemoryRouter>
      </LayoutModeProvider>
    </CurrentUserProvider>,
  );
}

/**
 * Desktop fold control sits in the brand row, against the rail's right edge.
 */
describe("minimal layout rail fold control", () => {
  beforeEach(() => {
    localStorage.setItem(LAYOUT_MODE_KEY, "minimal");
  });

  it("places the fold button at the end of the brand row", async () => {
    const onNavFold = vi.fn();
    const { container } = render(
      <LayoutModeProvider>
        <MemoryRouter initialEntries={["/chat"]}>
          <Sidebar
            selectedKey="chat"
            collapsed={false}
            onToggle={() => undefined}
            onNavFold={onNavFold}
            isMobile={false}
          />
        </MemoryRouter>
      </LayoutModeProvider>,
    );
    const button = screen.getByRole("button", { name: "收起导航栏" });
    const row = container.querySelector(`.${styles.brandRow}`);
    expect(row?.lastElementChild).toBe(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button.querySelector("svg")?.getAttribute("class")).toContain(
      "panel-left-close",
    );

    await userEvent.setup().click(button);
    expect(onNavFold).toHaveBeenCalledTimes(1);
  });

  it("expands the rail when clicking the collapsed brand mark", async () => {
    const onNavFold = vi.fn();
    const { container } = render(
      <LayoutModeProvider>
        <MemoryRouter initialEntries={["/chat"]}>
          <Sidebar
            selectedKey="chat"
            collapsed
            onToggle={() => undefined}
            onNavFold={onNavFold}
            isMobile={false}
          />
        </MemoryRouter>
      </LayoutModeProvider>,
    );
    const button = screen.getByRole("button", { name: "展开导航栏" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button.querySelector(`.${styles.brandMarkCollapsed}`)).toBeTruthy();
    expect(button.querySelector("svg")?.getAttribute("class")).toContain(
      "panel-left-open",
    );
    expect(
      container.querySelector(`.${styles.brandRow}`)?.contains(button),
    ).toBe(true);

    await userEvent.setup().click(button);
    expect(onNavFold).toHaveBeenCalledTimes(1);
  });

  it("leaves room for the traffic lights", () => {
    const { container } = renderSidebar({ collapsed: true });
    const rail = container.querySelector<HTMLElement>(`.${styles.navRail}`)!;
    expect(rail.style.minWidth).toContain(
      "var(--window-controls-inset-start, 0px)",
    );
    expect(rail.style.paddingLeft).toBe("");
    expect(
      container.querySelector(`.${styles.brandMarkCollapsed}`),
    ).toBeTruthy();
  });

  it("keeps the mobile close control in its drawer header", async () => {
    const onToggle = vi.fn();
    renderSidebar({ collapsed: false, isMobile: true, onToggle });
    expect(
      screen.queryByRole("button", { name: /收起导航栏|展开导航栏/ }),
    ).not.toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "nav.collapseSidebar" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe("会话工作区入口", () => {
  beforeEach(() => {
    localStorage.removeItem(LAYOUT_MODE_KEY);
    localStorage.setItem("octop:chat-sidebar:open", "false");
  });

  it("小屏默认收进侧滑抽屉，展开后可分别进入消息、会话、工作区和看板", () => {
    const { container, rerender } = renderSidebar({
      collapsed: true,
      isMobile: true,
    });
    const drawer = container.querySelector(`.${styles.mobileDrawer}`)!;
    expect(drawer).toHaveStyle({ transform: "translateX(-100%)" });

    rerender(
      <CurrentUserProvider user={defaultUser} setUser={() => undefined}>
        <LayoutModeProvider>
          <MemoryRouter initialEntries={["/chat"]}>
            <Sidebar
              selectedKey="chat"
              collapsed={false}
              onToggle={() => undefined}
              isMobile
            />
          </MemoryRouter>
        </LayoutModeProvider>
      </CurrentUserProvider>,
    );
    const openRail = container.querySelector("[data-oteam-navigation]")!;
    expect(openRail).toHaveStyle({ transform: "translateX(0)" });
    expect(screen.getByText("nav.chat")).toBeInTheDocument();
    expect(screen.getByText("nav.sessions")).toBeInTheDocument();
    expect(screen.getByText("nav.octopBotBoard")).toBeInTheDocument();
  });
});

describe("极简布局的选中态动效", () => {
  beforeEach(() => {
    localStorage.setItem(LAYOUT_MODE_KEY, "minimal");
  });

  it("展开态在当前选中项渲染微渐变胶囊、品牌指示条与流光层，切换路由后跟随迁移", () => {
    const { container, rerender } = render(
      <CurrentUserProvider user={defaultUser} setUser={() => undefined}>
        <LayoutModeProvider>
          <MemoryRouter initialEntries={["/chat"]}>
            <Sidebar
              selectedKey="chat"
              collapsed={false}
              onToggle={() => undefined}
              isMobile={false}
            />
          </MemoryRouter>
        </LayoutModeProvider>
      </CurrentUserProvider>,
    );

    const chatRow = container.querySelector('[data-nav-key="chat"]')!;
    expect(chatRow.querySelector(`.${styles.navActivePill}`)).toBeTruthy();
    expect(chatRow.querySelector(`.${styles.navActiveBar}`)).toBeTruthy();
    expect(chatRow.querySelector(`.${styles.navActiveSheen}`)).toBeTruthy();
    expect(chatRow.querySelector(`.${styles.navItemMain}`)).toHaveAttribute(
      "aria-current",
      "page",
    );

    rerender(
      <CurrentUserProvider user={defaultUser} setUser={() => undefined}>
        <LayoutModeProvider>
          <MemoryRouter initialEntries={["/octop-bot"]}>
            <Sidebar
              selectedKey="octop-bot"
              collapsed={false}
              onToggle={() => undefined}
              isMobile={false}
            />
          </MemoryRouter>
        </LayoutModeProvider>
      </CurrentUserProvider>,
    );

    expect(
      container
        .querySelector('[data-nav-key="chat"]')
        ?.querySelector(`.${styles.navActivePill}`),
    ).toBeFalsy();
    const tasksRow = container.querySelector('[data-nav-key="octop-bot"]')!;
    expect(tasksRow.querySelector(`.${styles.navActivePill}`)).toBeTruthy();
    expect(tasksRow.querySelector(`.${styles.navIconPopDefault}`)).toBeTruthy();
  });

  it("收起态在当前选中图标按钮渲染微渐变胶囊与流光层", () => {
    const { container } = renderSidebar({ collapsed: true });
    const chatBtn = container.querySelector('[data-nav-key="chat"]')!;
    expect(
      chatBtn.querySelector(`.${styles.collapsedNavActivePill}`),
    ).toBeTruthy();
    expect(chatBtn.querySelector(`.${styles.navActiveSheen}`)).toBeTruthy();
  });
});

describe("组织协作导航平铺项", () => {
  beforeEach(() => {
    localStorage.removeItem(LAYOUT_MODE_KEY);
  });

  it("提供独立消息、会话、工作区、看板与应用按钮，通过更多进入团队要求与知识库", async () => {
    const userWithKb = {
      ...defaultUser,
      permissions: [...(defaultUser.permissions ?? []), "knowledge_bases"],
    } as OctopUser;
    render(
      <CurrentUserProvider user={userWithKb} setUser={() => undefined}>
        <LayoutModeProvider>
          <MemoryRouter initialEntries={["/chat"]}>
            <Sidebar
              selectedKey="chat"
              collapsed={false}
              onToggle={() => undefined}
              isMobile={false}
            />
          </MemoryRouter>
        </LayoutModeProvider>
      </CurrentUserProvider>,
    );

    expect(
      screen.queryByRole("group", { name: "Octop Bot 功能目录" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("nav.octopBot")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "nav.octopBotTeam" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "nav.octopBotMyAi" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "nav.teamTasks" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.chat" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.sessions" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.workspaces" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.octopBotBoard" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.apps" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "nav.knowledgeBases" }),
    ).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "common.more" }));
    expect(
      screen.getByRole("menuitem", { name: "nav.octopBotExp" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "nav.knowledgeBases" }),
    ).toBeInTheDocument();
  });

  it("按用户权限隐藏对话与未授权的团队目录树项", () => {
    const teamTasksOnly = {
      id: 2,
      username: "member",
      role: "user",
      permissions: ["octop_bot"],
    } as OctopUser;
    renderSidebar({ collapsed: false, user: teamTasksOnly });
    expect(
      screen.queryByRole("button", { name: "nav.chat" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.octopBotBoard" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "nav.octopBotExp" }),
    ).not.toBeInTheDocument();
  });
});
