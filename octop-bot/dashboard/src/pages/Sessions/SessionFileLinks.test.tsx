import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExternalSessionMessages } from "./ExternalSessionMessages";
import { parseSessionFileLink } from "./sessionFileLink";
import { localSessionsApi } from "../../api/modules/localSessions";

vi.mock("../../components/DocumentPreviewCore", () => ({
  default: ({ filename, kind }: { filename: string; kind: string }) => (
    <div data-testid="document-preview" data-kind={kind}>
      {filename}
    </div>
  ),
}));

vi.mock("../../components/CodePreview", () => ({
  default: (props: { value: string; highlightRange?: unknown }) => (
    <pre
      data-testid="file-source"
      data-range={JSON.stringify(props.highlightRange)}
    >
      {props.value}
    </pre>
  ),
}));

function show(content: string, sessionKey = "codex:first", live = false) {
  return render(
    <ExternalSessionMessages
      sessionKey={sessionKey}
      provider="codex"
      workspacePath="/repo"
      messages={
        live
          ? []
          : [
              {
                message_id: "m1",
                role: "assistant",
                content,
                thinking: "",
                tool_summary: "",
                model: "",
                created_at: 0,
              },
            ]
      }
      turnActive={live}
      liveDelta={live ? content : ""}
      liveThinking=""
      liveTool=""
    />,
  );
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("desktop file menus", () => {
  it.each([
    [
      "darwin",
      "file:///repo/output/hello%20%E9%A1%B9%E7%9B%AE.dmg",
      "在访达中显示",
      "/repo/output/hello 项目.dmg",
    ],
    ["darwin", "./dist/oteam.zip#L5", "在访达中显示", "/repo/dist/oteam.zip"],
    [
      "darwin",
      "/other/.gemini/config.ts:6:1",
      "在访达中显示",
      "/other/.gemini/config.ts",
    ],
    [
      "win32",
      "file:///D:/release/setup%20x64.exe",
      "在文件资源管理器中显示",
      "D:/release/setup x64.exe",
    ],
  ])(
    "reveals %s %s without previewing it",
    async (platform, href, label, path) => {
      const reveal = vi.fn().mockResolvedValue(true);
      const copy = vi.fn().mockResolvedValue(true);
      vi.stubGlobal("octopDesktop", { localFiles: { platform, reveal, copy } });
      const fetch = vi.spyOn(localSessionsApi, "fetchMediaBlob");
      show(`[安装包](${href})`);
      const link = await screen.findByRole("link", { name: "安装包" });
      fireEvent.contextMenu(link);
      fireEvent.click(await screen.findByRole("menuitem", { name: label }));
      expect(reveal).toHaveBeenCalledExactlyOnceWith(path);
      fireEvent.contextMenu(link);
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "复制文件" }),
      );
      expect(copy).toHaveBeenCalledExactlyOnceWith(path);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("keeps external targets and browser-only sessions on their normal menus", async () => {
    show("[下载](https://example.com/app.dmg) [本地](./app.dmg)");
    fireEvent.contextMenu(await screen.findByText("本地"));
    expect(screen.queryByRole("menu")).toBeNull();
    vi.stubGlobal("octopDesktop", { localFiles: { platform: "darwin" } });
    fireEvent.contextMenu(await screen.findByText("下载"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("local session file links", () => {
  it.each([
    ["report.pdf", "lucide-file-text", "#ef4444"],
    ["report.DOCX", "lucide-file-type", "#2563eb"],
    ["report.xlsx", "lucide-file-spreadsheet", "#16a34a"],
    ["slides.pptx", "lucide-presentation", "#ea580c"],
    ["notes.md", "lucide-notebook-text", "#3b82f6"],
    ["data.csv", "lucide-table", "#16a34a"],
    ["data.json", "lucide-file-braces", "#ca8a04"],
    ["chart.png", "lucide-file-image", "#8b5cf6"],
    ["clip.mp4", "lucide-file-play", "#7c3aed"],
    ["audio.mp3", "lucide-file-headphone", "#0d9488"],
    ["bundle.zip", "lucide-file-archive", "#78716c"],
    ["main.ts:12:3", "lucide-code-xml", "#3178c6"],
    ["output.unknown", "lucide-file-text", "var(--fn-text-tertiary)"],
  ])("shows a file type icon for %s", async (filename, iconClass, color) => {
    show(`[${filename}](/repo/output/${filename})`);
    const link = await screen.findByRole("link", { name: filename });
    const icon = link.querySelector("svg");
    expect(icon).toHaveClass(iconClass);
    expect(icon).toHaveAttribute("stroke", color);
    expect(icon).toHaveAttribute("aria-hidden", "true");
  });

  it.each([false, true])(
    "opens a Codex output citation as a PDF (live: %s)",
    async (live) => {
      const fetch = vi
        .spyOn(localSessionsApi, "fetchMediaBlob")
        .mockResolvedValue(new Blob(["%PDF-1.3"], { type: "application/pdf" }));
      show(
        ':codex-file-citation{path="/repo/output/preview.pdf" purpose="output"}',
        "codex:first",
        live,
      );
      expect(
        (
          await screen.findByRole("link", { name: "preview.pdf" })
        ).querySelector("svg"),
      ).toHaveClass("lucide-file-text");
      fireEvent.click(await screen.findByRole("link", { name: "preview.pdf" }));
      expect(await screen.findByTestId("document-preview")).toHaveAttribute(
        "data-kind",
        "pdf",
      );
      expect(fetch).toHaveBeenCalledWith("codex:first", "output/preview.pdf");
      expect(screen.queryByTestId("file-source")).not.toBeInTheDocument();
    },
  );

  it.each([
    ["/repo/src/main.ts:12:3", 12, 12],
    ["file:///repo/src/main.ts#L8-L10", 8, 10],
    ["src/main.ts#L2", 2, 2],
    ["main.ts:9", 9, 9],
  ])(
    "previews %s inside the app with line selection",
    async (href, startLine, endLine) => {
      const fetch = vi
        .spyOn(localSessionsApi, "fetchMediaBlob")
        .mockResolvedValue(new Blob(["source contents"]));
      show(`[源码](${href})`);
      fireEvent.click(await screen.findByText("源码"));
      expect(await screen.findByTestId("file-source")).toHaveTextContent(
        "source contents",
      );
      expect(fetch).toHaveBeenCalledWith(
        "codex:first",
        href === "main.ts:9" ? "main.ts" : "src/main.ts",
      );
      expect(screen.getByTestId("file-source")).toHaveAttribute(
        "data-range",
        JSON.stringify({ startLine, endLine }),
      );
    },
  );

  it("uses the current session for live output and shows read failures", async () => {
    const fetch = vi
      .spyOn(localSessionsApi, "fetchMediaBlob")
      .mockRejectedValue(new Error("missing"));
    show("[源码](./missing.ts:7)", "codex:second", true);
    fireEvent.click(await screen.findByText("源码"));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(fetch).toHaveBeenCalledWith("codex:second", "./missing.ts");
  });

  it("keeps web links external and reports files outside the session workspace", async () => {
    const fetch = vi.spyOn(localSessionsApi, "fetchMediaBlob");
    show("[网站](https://example.com) [外部文件](/other/secret.ts:1)");
    expect((await screen.findByText("网站")).closest("a")).toHaveAttribute(
      "target",
      "_blank",
    );
    fireEvent.click(await screen.findByText("外部文件"));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("source reference paths", () => {
  it.each([
    [
      "file:///D:/repo/%E4%B8%AD%E6%96%87%20file.ts#L3",
      "D:/repo",
      "中文 file.ts",
    ],
    ["D:/repo/main.ts:3:4", "D:/repo", "main.ts"],
    ["/main.ts#L3", "/", "main.ts"],
    ["./main.ts", "/repo", "./main.ts"],
    ["/repo-other/main.ts", "/repo", null],
  ])("resolves %s against its session root", (href, root, relativePath) => {
    expect(parseSessionFileLink(href, root)?.relativePath).toBe(relativePath);
  });
  it.each([
    "https://example.com",
    "mailto:user@example.com",
    "javascript:alert(1)",
    "#heading",
    "//example.com/file.ts",
  ])("does not handle %s as a file", (href) => {
    expect(parseSessionFileLink(href, "/repo")).toBeNull();
  });
});

it("does not show a previous file response after another file is opened", async () => {
  let finishFirst!: (blob: Blob) => void;
  vi.spyOn(localSessionsApi, "fetchMediaBlob")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValueOnce(new Blob(["second file"]));
  show("[第一份](src/first.ts#L1) [第二份](src/second.ts#L2)");
  fireEvent.click(await screen.findByText("第一份"));
  fireEvent.click(await screen.findByText("第二份"));
  expect(await screen.findByTestId("file-source")).toHaveTextContent(
    "second file",
  );
  await act(async () => {
    finishFirst(new Blob(["stale first file"]));
  });
  expect(screen.getByTestId("file-source")).toHaveTextContent("second file");
});

it("clears the preview on session change and reads from the new session", async () => {
  const fetch = vi
    .spyOn(localSessionsApi, "fetchMediaBlob")
    .mockResolvedValue(new Blob(["first session"]));
  const view = show("[源码](src/main.ts:5)");
  fireEvent.click(await screen.findByText("源码"));
  expect(await screen.findByTestId("file-source")).toHaveTextContent(
    "first session",
  );
  view.rerender(
    <ExternalSessionMessages
      sessionKey="codex:next"
      provider="codex"
      workspacePath="/another"
      messages={[]}
      turnActive
      liveDelta="[新源码](/another/src/main.ts#L3)"
      liveThinking=""
      liveTool=""
    />,
  );
  expect(screen.queryByTestId("file-source")).not.toBeInTheDocument();
  fetch.mockResolvedValue(new Blob(["next session"]));
  fireEvent.click(await screen.findByText("新源码"));
  expect(await screen.findByTestId("file-source")).toHaveTextContent(
    "next session",
  );
  expect(fetch).toHaveBeenLastCalledWith("codex:next", "src/main.ts");
});
