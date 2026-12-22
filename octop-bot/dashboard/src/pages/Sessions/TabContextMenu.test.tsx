import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PreviewTabs, type PreviewTab } from "./SessionWorkspacePreview";

it("closes tabs to the right of the clicked file without selecting it", async () => {
  const tabs = ["a.sql", "b.sql", "c.sql"].map((path) => ({
    key: path,
    kind: "file",
    entry: { path },
  })) as PreviewTab[];
  const onClose = vi.fn();
  const onSelect = vi.fn();
  render(
    <PreviewTabs
      tabs={tabs}
      active={tabs[0]}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  fireEvent.contextMenu(screen.getByRole("tab", { name: "b.sql" }));
  fireEvent.click(await screen.findByText("关闭右侧标签页"));
  expect(onClose).toHaveBeenCalledWith([tabs[2]]);
  expect(onSelect).not.toHaveBeenCalled();
});

it("distinguishes file types and marks only modified tabs", () => {
  const tabs = ["Service.java", "pom.xml", "app.ts", "config.json"].map(
    (path) => ({
      key: path,
      kind: "file",
      entry: { path },
    }),
  ) as PreviewTab[];
  render(
    <PreviewTabs
      tabs={tabs}
      active={tabs[1]}
      dirtyPaths={new Set(["Service.java"])}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const buttons = screen.getAllByRole("tab");
  expect(
    buttons.map(
      (button) => button.querySelector("svg")?.getAttribute("data-file-type"),
    ),
  ).toEqual(["java", "xml", "typescript", "json"]);
  expect(buttons[0].querySelector("[data-unsaved]")).toBeTruthy();
  expect(buttons[1].querySelector("[data-unsaved]")).toBeNull();
});
