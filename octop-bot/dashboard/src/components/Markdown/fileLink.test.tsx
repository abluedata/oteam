import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import Markdown from "./index";
import { decodeFileUriHref } from "../../utils/workspaceIoPath";

describe("Markdown file:// workspace links", () => {
  it("decodes Windows and POSIX file:// URIs including spaces, CJK, and line anchors", () => {
    expect(
      decodeFileUriHref(
        "file:///D:/workspace/agent/.octop/workspaces/MRD11W/inbound/1796394051_ChatGPT%20Image%202026%E5%B9%B44%E6%9C%8824%E6%97%A5%2022_18_00.png",
      ),
    ).toBe(
      "D:/workspace/agent/.octop/workspaces/MRD11W/inbound/1796394051_ChatGPT Image 2026年4月24日 22_18_00.png",
    );
    expect(decodeFileUriHref("file:///Users/me/notes.md#L10-L20")).toBe(
      "/Users/me/notes.md",
    );
    expect(decodeFileUriHref("https://example.com/a.png")).toBeNull();
  });

  it("preserves file:// href for renderCustomLink while still blocking javascript: links", () => {
    const onOpen = vi.fn();
    render(
      <Markdown
        content={[
          "[board.png](file:///D:/workspace/agent/.octop/workspaces/MRD11W/inbound/board%201.png)",
          "[xss](javascript:alert(1))",
        ].join("\n\n")}
        renderCustomLink={(href, children) => {
          const path = decodeFileUriHref(href);
          if (!path) return null;
          return (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                onOpen(path);
              }}
            >
              {children}
            </a>
          );
        }}
      />,
    );

    const imgLink = screen.getByText("board.png").closest("a");
    expect(imgLink).not.toBeNull();
    expect(imgLink?.getAttribute("href")).toBe(
      "file:///D:/workspace/agent/.octop/workspaces/MRD11W/inbound/board%201.png",
    );
    fireEvent.click(imgLink!);
    expect(onOpen).toHaveBeenCalledWith(
      "D:/workspace/agent/.octop/workspaces/MRD11W/inbound/board 1.png",
    );

    const xssLink = screen.getByText("xss").closest("a");
    expect(xssLink?.getAttribute("href") || "").toBe("");
  });
});
