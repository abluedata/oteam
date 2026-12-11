import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfigProvider, Dropdown } from "antd";
import { describe, expect, it } from "vitest";
import DirectoryMenuPortal from "./DirectoryMenuPortal";

function Actions({ name }: { name: string }) {
  return (
    <Dropdown
      trigger={["click"]}
      menu={{ items: [{ key: "item", label: name + " action" }] }}
    >
      <button type="button">{name}</button>
    </Dropdown>
  );
}

describe("directory menus", () => {
  it("portals only operations launched from a workspace directory", async () => {
    const user = userEvent.setup();
    render(
      <ConfigProvider prefixCls="octop">
        <DirectoryMenuPortal>
          <aside data-oteam-directory="conversations">
            <Actions name="directory" />
          </aside>
          <main>
            <Actions name="page" />
          </main>
        </DirectoryMenuPortal>
      </ConfigProvider>,
    );
    await user.click(screen.getByRole("button", { name: "directory" }));
    const inside = await screen.findByRole("menuitem", {
      name: "directory action",
    });
    expect(inside.closest(".oteam-directory-menu-layer")).toHaveAttribute(
      "data-oteam-nav-surface",
    );
    await user.click(inside);
    await user.click(screen.getByRole("button", { name: "page" }));
    const outside = await screen.findByRole("menuitem", {
      name: "page action",
    });
    expect(outside.closest(".oteam-directory-menu-layer")).toBeNull();
  });
});
