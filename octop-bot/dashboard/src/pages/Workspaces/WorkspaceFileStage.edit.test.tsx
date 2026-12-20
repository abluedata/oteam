import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("../../components/CodePreview", () => ({
  default: ({ value }: { value: string }) => (
    <pre data-testid="source">{value}</pre>
  ),
}));
vi.mock("../Agent/Workspace/components/CodeEditor", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label="source editor"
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
function stage(canWrite: boolean, fileText = before, file = entry) {
  return (
    <WorkspaceFileStage
      compact
      canWrite={canWrite}
      workspace={{ id: "owned", name: "test", root_path: "", display_path: "" }}
      activeEntry={file}
      viewKind="file"
      fileText={fileText}
      fileLoading={false}
      fileError=""
      isBinary={false}
      gitDiff={null}
      gitDiffLoading={false}
      fullscreen={false}
      onCloseFile={vi.fn()}
      onCopyPath={vi.fn()}
      onDownload={vi.fn()}
      onViewKindChange={vi.fn()}
      onSelectFile={onSelectFile}
      quickEntries={[]}
    />
  );
}
describe("session HTML file editor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("uses read-only source view until edit and reloads the saved HTML", async () => {
    saveText.mockResolvedValue({ saved: true });
    const { container, rerender } = render(stage(true));
    expect(container.querySelector("iframe")?.srcdoc).toContain(before);
    fireEvent.click(screen.getByText("workspace.source"));
    expect(screen.getByTestId("source").textContent).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "source editor" }), {
      target: { value: after },
    });
    expect(saveText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onSelectFile).toHaveBeenCalledWith(entry));
    expect(saveText).toHaveBeenCalledWith("owned", "index.html", after, before);
    rerender(stage(true, after));
    expect(container.querySelector("iframe")?.srcdoc).toContain(after);
  });

  it("keeps an unsaved draft when the disk version changed", async () => {
    saveText.mockRejectedValue({ status: 409 });
    render(stage(true));
    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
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
    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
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
    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
    const editor = await screen.findByRole("textbox", {
      name: "source editor",
    });
    expect(editor).toHaveValue(before);
    fireEvent.change(editor, { target: { value: after } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onSelectFile).toHaveBeenCalledWith(entry));
    expect(saveText).toHaveBeenCalledWith(
      "owned",
      "index.html",
      bom + after,
      bom + before,
    );
  });

  it("does not offer editing for a read-only workspace", () => {
    render(stage(false));
    expect(
      screen.queryByRole("button", { name: "common.edit" }),
    ).not.toBeInTheDocument();
  });
});
