import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import WorkspacePopupBoundary from "./WorkspacePopupBoundary";

describe("workspace popup lifecycle", () => {
  it("releases the directory edge when a mounted directory collapses", async () => {
    const rail = document.createElement("nav");
    const directory = document.createElement("aside");
    rail.dataset.oteamNavigation = "";
    directory.dataset.oteamDirectory = "conversations";
    const rect = (left: number, width: number) =>
      ({ left, right: left + width, width, height: 800, top: 0 }) as DOMRect;
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(rect(0, 54));
    vi.spyOn(directory, "getBoundingClientRect").mockReturnValue(rect(54, 280));
    document.body.append(rail, directory);
    const view = render(<WorkspacePopupBoundary />);
    const html = document.documentElement;
    const edge = () => html.style.getPropertyValue("--oteam-popup-edge");
    try {
      expect(edge()).toBe("334px");
      delete directory.dataset.oteamDirectory;
      await waitFor(() => expect(edge()).toBe("54px"));
      directory.dataset.oteamDirectory = "conversations";
      await waitFor(() => expect(edge()).toBe("334px"));
    } finally {
      view.unmount();
      rail.remove();
      directory.remove();
    }
    expect(edge()).toBe("");
  });
});
