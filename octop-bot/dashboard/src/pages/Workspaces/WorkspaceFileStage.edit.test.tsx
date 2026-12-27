import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as request from "../../api/request";
import WorkspaceFileStage from "./WorkspaceFileStage";

const saveText = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("antd", async (importOriginal) => ({
  ...(await importOriginal<typeof import("antd")>()),
  message: toast,
}));
vi.mock("../../api/modules/workspaces", () => ({
  workspaceFileEndpoint: () => "/test-preview",
  workspacesApi: { saveText },
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../Agent/Workspace/components/CodeEditor", () => ({
  default: ({
    value,
    readOnly,
    onChange,
  }: {
    value: string;
    readOnly?: boolean;
    onChange: (value: string) => void;
  }) =>
    readOnly && !onChange ? (
      <pre data-testid="source">{value}</pre>
    ) : (
      <textarea
        aria-label="source editor"
        readOnly={readOnly}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    ),
}));

const entry = {
  name: "index.html",
  path: "index.html",
  is_dir: false,
  size: 10,
  modified_ms: 0,
};
const before = "<p>first</p>";
const after = "<p>second</p>";
const onSelectFile = vi.fn();
const onFileSaved = vi.fn();
const onDownload = vi.fn();
const java = { ...entry, name: "Service.java", path: "src/Service.java" };
function stage(canWrite: boolean, fileText = before, file = entry) {
  return (
    <WorkspaceFileStage
      compact
      canWrite={canWrite}
      workspace={{ id: "owned", name: "test", root_path: "", display_path: "" }}
      activeEntry={file}
      viewKind="file"
      fileText={fileText}
      onFileSaved={onFileSaved}
      fileLoading={false}
      fileError=""
      isBinary={false}
      gitDiff={null}
      gitDiffLoading={false}
      fullscreen={false}
      onCloseFile={vi.fn()}
      onCopyPath={vi.fn()}
      onDownload={onDownload}
      onViewKindChange={vi.fn()}
      onSelectFile={onSelectFile}
      quickEntries={[]}
    />
  );
}
describe("session workspace editor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("uses the workspace download handler inside document previews too", async () => {
    const preview = vi
      .spyOn(request, "requestBlob")
      .mockReturnValue(new Promise(() => {}));
    try {
      render(
        stage(true, "", { ...entry, name: "archive.doc", path: "archive.doc" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "common.download" }));
      expect(onDownload).toHaveBeenCalledExactlyOnceWith("archive.doc");
      expect(preview).not.toHaveBeenCalled();
    } finally {
      preview.mockRestore();
    }
  });

  it("edits HTML from the mode switch and stays in source after saving", async () => {
    saveText.mockResolvedValue({ saved: true });
    const { container, rerender } = render(stage(true));
    expect(container.querySelector("iframe")?.srcdoc).toContain(before);
    fireEvent.click(screen.getByText("common.edit"));
    fireEvent.change(screen.getByRole("textbox", { name: "source editor" }), {
      target: { value: after },
    });
    expect(saveText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onFileSaved).toHaveBeenCalledWith(after));
    expect(saveText).toHaveBeenCalledWith("owned", "index.html", after, before);
    expect(onSelectFile).not.toHaveBeenCalled();
    rerender(stage(true, after));
    expect(screen.getByRole("textbox")).toHaveValue(after);
    fireEvent.click(screen.getByText("common.preview"));
    expect(container.querySelector("iframe")?.srcdoc).toContain(after);
  });

  it("keeps editing a restored HTML draft after saving", async () => {
    saveText.mockResolvedValue({ saved: true });
    const { rerender } = render(stage(true));
    fireEvent.click(screen.getByText("common.edit"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: after } });
    rerender(stage(true, "", java));
    rerender(stage(true));
    expect(screen.getByRole("textbox")).toHaveValue(after);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onFileSaved).toHaveBeenCalledWith(after));
    rerender(stage(true, after));
    expect(screen.queryByRole("textbox")).toHaveValue(after);
  });

  it("keeps an unsaved draft when the disk version changed", async () => {
    saveText.mockRejectedValue({ status: 409 });
    render(stage(true));
    fireEvent.click(screen.getByText("common.edit"));
    fireEvent.change(screen.getByRole("textbox", { name: "source editor" }), {
      target: { value: after },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("workspace.editConflict"),
    );
    expect(screen.getByRole("textbox", { name: "source editor" })).toHaveValue(
      after,
    );
    expect(onSelectFile).not.toHaveBeenCalled();
  });

  it("keeps a conflicted draft when another file is selected and then returned to", async () => {
    saveText.mockRejectedValue({ status: 409 });
    const { rerender } = render(stage(true));
    fireEvent.click(screen.getByText("common.edit"));
    fireEvent.change(screen.getByRole("textbox", { name: "source editor" }), {
      target: { value: after },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    rerender(
      stage(true, "", { ...entry, name: "other.html", path: "other.html" }),
    );
    expect(
      screen.queryByRole("textbox", { name: "source editor" }),
    ).not.toBeInTheDocument();
    rerender(stage(true, "<p>new disk version</p>"));
    expect(
      await screen.findByRole("textbox", { name: "source editor" }),
    ).toHaveValue(after);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(saveText).toHaveBeenLastCalledWith(
      "owned",
      "index.html",
      after,
      before,
    );
  });

  it("keeps the UTF-8 marker in the save request but out of the editor", async () => {
    const bom = "\uFEFF";
    saveText.mockResolvedValue({ saved: true });
    render(stage(true, bom + before));
    fireEvent.click(screen.getByText("common.edit"));
    const editor = await screen.findByRole("textbox", {
      name: "source editor",
    });
    expect(editor).toHaveValue(before);
    fireEvent.change(editor, { target: { value: after } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onFileSaved).toHaveBeenCalledWith(bom + after));
    expect(saveText).toHaveBeenCalledWith(
      "owned",
      "index.html",
      bom + after,
      bom + before,
    );
  });

  it.each(["ctrlKey", "metaKey"])(
    "edits Java directly and saves with %s+S",
    async (modifier) => {
      saveText.mockResolvedValue({ saved: true });
      const { rerender } = render(stage(true, "class A {}", java));
      const editor = screen.getByRole("textbox");
      const button = screen.getByRole("button", { name: "common.save" });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("aria-keyshortcuts", "Control+S Meta+S");
      fireEvent.change(editor, { target: { value: "class B {}" } });
      expect(button).toBeEnabled();
      fireEvent.keyDown(editor, { key: "s", [modifier]: true, shiftKey: true });
      fireEvent.keyDown(editor, {
        key: "s",
        [modifier]: true,
        isComposing: true,
      });
      expect(saveText).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(editor, { key: "S", [modifier]: true })).toBe(
        false,
      );
      await waitFor(() =>
        expect(onFileSaved).toHaveBeenCalledWith("class B {}"),
      );
      rerender(stage(true, "class B {}", java));
      expect(screen.getByRole("textbox")).toBe(editor);
      expect(button).toBeDisabled();
      fireEvent.change(editor, { target: { value: "class C {}" } });
      fireEvent.click(button);
      await waitFor(() => expect(onFileSaved).toHaveBeenCalledTimes(2));
      expect(saveText.mock.calls).toEqual([
        ["owned", java.path, "class B {}", "class A {}"],
        ["owned", java.path, "class C {}", "class B {}"],
      ]);
    },
  );

  it("restores a draft after switching files and clears it on undo", () => {
    const { rerender } = render(stage(true, "", java));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "foo" } });
    rerender(stage(true, "{}", { ...entry, path: "config.json" }));
    expect(screen.getByRole("textbox")).toHaveValue("{}");
    rerender(stage(true, "", java));
    expect(screen.getByRole("textbox")).toHaveValue("foo");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "common.save" })).toBeDisabled();
    expect(saveText).not.toHaveBeenCalled();
  });

  it("does not write twice or replace a different file when a save finishes", async () => {
    let finish!: () => void;
    saveText.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ saved: true });
        }),
    );
    const { rerender } = render(stage(true, "a", java));
    const editor = screen.getByRole("textbox");
    fireEvent.change(editor, { target: { value: "b" } });
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    expect(saveText).toHaveBeenCalledTimes(1);
    rerender(stage(true, "{}", { ...entry, path: "config.json" }));
    finish();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(onFileSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("{}");
  });

  it.each([
    [false, java.path],
    [true, ".config/test.java"],
    [true, "file.bin"],
  ] as const)("keeps protected source read-only (%s, %s)", (write, path) => {
    render(stage(write, "text", { ...java, path }));
    expect(screen.getByTestId("source")).toHaveTextContent("text");
    expect(screen.queryByText("common.save")).toBeNull();
  });

  it("does not offer editing for a read-only workspace", () => {
    render(stage(false));
    expect(screen.queryByText("common.edit")).not.toBeInTheDocument();
  });
});
