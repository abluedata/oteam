import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import WorkspaceMoreMenu from "./WorkspaceMoreMenu";
import {
  menuTop,
  railMenuLeft,
  workspacePopupBounds,
} from "../utils/popupLayer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const item = (key: string) => ({
  key,
  labelKey: "nav." + key,
  path: "/" + key,
  icon: null,
});
const sections = [
  { items: [item("chat"), item("experts"), item("admin-plugins")] },
  { id: "admin", items: [item("models"), item("tasks")] },
];

describe("workspace navigation menu", () => {
  it("shows grouped items like knowledge-bases in More without duplicating pinned Apps", () => {
    const navigate = vi.fn();
    render(
      <WorkspaceMoreMenu
        sections={[
          { items: [item("sessions"), item("apps")] },
          { id: "settings", items: [item("knowledge-bases")] },
        ]}
        excludeKeys={["sessions", "apps"]}
        selectedKey="apps"
        onNavigate={navigate}
        onCustomize={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "common.more" }));
    expect(screen.queryByRole("menuitem", { name: "nav.apps" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "workspaceApps.title" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "nav.knowledge-bases" }),
    );
    expect(navigate).toHaveBeenCalledWith("/knowledge-bases");
  });

  it("picks up Apps in More when the user moves it into a group", () => {
    const navigate = vi.fn();
    render(
      <WorkspaceMoreMenu
        sections={[
          { items: [item("sessions")] },
          { id: "settings", items: [item("apps")] },
        ]}
        excludeKeys={["sessions"]}
        selectedKey="sessions"
        onNavigate={navigate}
        onCustomize={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "common.more" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "nav.apps" }));
    expect(navigate).toHaveBeenCalledWith("/apps");
  });

  it("keeps accessible business items in More and routes admin destinations to the account menu", async () => {
    const user = userEvent.setup(),
      navigate = vi.fn(),
      customize = vi.fn();
    render(
      <WorkspaceMoreMenu
        sections={sections}
        excludeKeys={["chat"]}
        selectedKey="experts"
        onNavigate={navigate}
        onCustomize={customize}
      />,
    );
    const trigger = screen.getByRole("button", { name: "common.more" });
    await user.click(trigger);
    expect(screen.queryByRole("menuitem", { name: "nav.models" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "nav.chat" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "workspaceApps.title" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "nav.admin-plugins" }),
    ).toBeNull();
    expect(screen.getByRole("menuitem", { name: "nav.experts" })).toHaveFocus();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(navigate).toHaveBeenCalledWith("/tasks");
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "nav.customize" }));
    expect(customize).toHaveBeenCalledOnce();
    await user.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("places overlays after the visible directory and clamps the menu to the viewport", () => {
    const { container } = render(
      <>
        <div data-oteam-navigation />
        <div data-oteam-directory />
        <div data-oteam-directory />
      </>,
    );
    const [rail, directory, hidden] = Array.from(container.children);
    const box = (right: number, width: number, height: number) => ({
      x: right - width,
      y: 0,
      width,
      height,
      left: right - width,
      right,
      top: 0,
      bottom: height,
      toJSON: () => ({}),
    });
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(box(54, 54, 700));
    vi.spyOn(directory, "getBoundingClientRect").mockReturnValue(
      box(339, 285, 700),
    );
    vi.spyOn(hidden, "getBoundingClientRect").mockReturnValue(box(838, 0, 0));
    expect(workspacePopupBounds().left).toBe(339);
    vi.spyOn(directory, "getBoundingClientRect").mockReturnValue(box(0, 0, 0));
    expect(workspacePopupBounds().left).toBe(54);
    expect(
      menuTop({ ...box(54, 54, 40), top: 700, bottom: 740 }, 500, false),
    ).toBe(window.innerHeight - 506);
    expect(menuTop(box(54, 54, 40), 500, true)).toBe(6);
    vi.spyOn(directory, "getBoundingClientRect").mockReturnValue(
      box(window.innerWidth, window.innerWidth - 54, 600),
    );
    expect(workspacePopupBounds()).toMatchObject({ left: 54, top: 210 });
    expect(menuTop(box(54, 54, 40), 500, true, 210)).toBe(216);
  });

  it("anchors rail popover menus flush beside the left rail instead of past the directory", () => {
    const box = (right: number, width: number, height: number) => ({
      x: right - width,
      y: 0,
      width,
      height,
      left: right - width,
      right,
      top: 0,
      bottom: height,
      toJSON: () => ({}),
    });
    expect(railMenuLeft({ right: 66 }, 220, 76)).toBe(84);
    expect(railMenuLeft({ right: 220 }, 240, 220)).toBe(228);
    expect(railMenuLeft({ right: window.innerWidth - 20 }, 240, 0)).toBe(
      Math.max(8, window.innerWidth - 248),
    );

    const { container } = render(
      <>
        <nav data-oteam-navigation="">
          <WorkspaceMoreMenu
            sections={sections}
            excludeKeys={["chat"]}
            selectedKey="experts"
            onNavigate={vi.fn()}
            onCustomize={vi.fn()}
          />
        </nav>
        <aside data-oteam-directory="" />
      </>,
    );
    const [rail, directory] = Array.from(container.children);
    const trigger = screen.getByRole("button", { name: "common.more" });
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(box(76, 76, 800));
    vi.spyOn(directory, "getBoundingClientRect").mockReturnValue(
      box(340, 264, 800),
    );
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      ...box(66, 56, 56),
      top: 420,
      bottom: 476,
    });
    fireEvent.click(trigger);
    const surface = screen.getByRole("menu", { name: "common.more" });
    expect(surface.style.left).toBe("84px");
  });
});
