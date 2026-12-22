import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { useState } from "react";
import WorkspaceFileStage from "./WorkspaceFileStage";
import { workspacesApi } from "../../api/modules/workspaces";

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("../Agent/Workspace/components/CodeEditor", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (text: string) => void;
  }) => (
    <textarea
      aria-label="source"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
const original =
  "# 仓储系统\r\n\r\n**模块**说明\r\n\r\n| 模块 | 端口 |\r\n| --- | --- |\r\n| 网关 | 8080 |\r\n";
function Document({ initial = original }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <WorkspaceFileStage
      compact
      canWrite
      workspace={{ id: "demo", name: "demo", root_path: "", display_path: "" }}
      activeEntry={{
        name: "README.MD",
        path: "README.MD",
        size: 100,
        modified_ms: 0,
        is_dir: false,
      }}
      fileText={value}
      onFileSaved={setValue}
      fileLoading={false}
      fileError=""
      isBinary={false}
      gitDiff={null}
      gitDiffLoading={false}
      viewKind="file"
      onViewKindChange={vi.fn()}
      fullscreen={false}
      onCloseFile={vi.fn()}
      onCopyPath={vi.fn()}
      onDownload={vi.fn()}
      quickEntries={[]}
      onSelectFile={vi.fn()}
    />
  );
}
async function editorInstance() {
  const box = await screen.findByRole("textbox", {
    name: "workspace.markdownDocument",
  });
  return (box as HTMLElement & { editor: Editor }).editor;
}
it("edits a rendered table and keeps Markdown, line endings and the editor after saving", async () => {
  const save = vi
    .spyOn(workspacesApi, "saveText")
    .mockResolvedValue({ saved: true });
  render(<Document />);
  const editor = await editorInstance();
  expect(screen.getByRole("heading", { name: "仓储系统" })).toBeVisible();
  expect(screen.getByText("模块", { selector: "strong" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "8080" })).toBeVisible();
  let start = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.text === "8080") start = pos;
  });
  act(() => {
    editor.commands.insertContentAt({ from: start, to: start + 4 }, "9090");
  });
  fireEvent.keyDown(editor.view.dom, { key: "s", metaKey: true });
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      "demo",
      "README.MD",
      original.replace("8080", "9090"),
      original,
    ),
  );
  expect(await editorInstance()).toBe(editor);
  expect(screen.getByRole("cell", { name: "9090" })).toBeVisible();
  expect(screen.getByRole("button", { name: "common.save" })).toBeDisabled();
  save.mockRestore();
});
it("zooms locally without changing content and keeps drafts across document, source and split view", async () => {
  render(<Document initial="# 测试" />);
  const editor = await editorInstance();
  fireEvent.click(screen.getByRole("button", { name: "workspace.pdfZoomIn" }));
  expect(screen.getByText("110%")).toBeVisible();
  fireEvent.keyDown(editor.view.dom, { key: "-", ctrlKey: true });
  expect(screen.getByText("100%")).toBeVisible();
  expect(screen.getByRole("button", { name: "common.save" })).toBeDisabled();
  act(() => {
    editor.commands.insertContentAt(3, "文档");
  });
  fireEvent.click(screen.getByText("workspace.source"));
  expect(screen.getByLabelText("source")).toHaveValue("# 测试文档");
  fireEvent.click(screen.getByText("workspace.splitMode"));
  fireEvent.change(screen.getByLabelText("source"), {
    target: { value: "# 新标题" },
  });
  expect(await screen.findByRole("heading", { name: "新标题" })).toBeVisible();
  fireEvent.click(screen.getByText("workspace.documentMode"));
  await editorInstance();
  expect(screen.getByRole("heading", { name: "新标题" })).toBeVisible();
});

it("resets the rendered document after discarding a draft", async () => {
  render(<Document initial="# 原文" />);
  const editor = await editorInstance();
  act(() => {
    editor.commands.insertContentAt(3, "草稿");
  });
  expect(screen.getByRole("heading")).toHaveTextContent("原文草稿");
  fireEvent.click(
    screen.getByRole("button", { name: "workspace.discardDraft" }),
  );
  const confirm = await screen.findAllByText("workspace.discardDraft");
  fireEvent.click(confirm[confirm.length - 1]);
  await waitFor(
    () => expect(screen.getByRole("heading").textContent).toBe("原文"),
    { timeout: 800 },
  );
});

it("preserves untouched Markdown syntax when adding a paragraph", async () => {
  const original = "# 标题\n\n* __保留加粗__\n* 第二项\n\n结束\n";
  render(<Document initial={original} />);
  const editor = await editorInstance();
  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "补充" }],
    });
  });
  fireEvent.click(screen.getByText("workspace.source"));
  expect(screen.getByLabelText("source")).toHaveValue(original + "\n补充\n");
});
