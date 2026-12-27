import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  registerToolRenderer,
  unregisterPluginRenderers,
  type ToolRenderProps,
} from "../../../plugins/toolRenderers";
import { ChatToolDockProvider } from "../ChatToolDockContext";
import { ToolDetailsInline } from "./MessageBubble";

const pluginId = "test-inline-details";
const toolData = {
  name: "test_inline_tool",
  arguments: "{}",
  callId: "call-1",
  pluginId,
};

function installRenderer() {
  const renderTool = vi.fn((props: ToolRenderProps) => (
    <button onClick={() => props.onAcpPermissionSelect?.("selected")}>
      {[
        props.status,
        props.output,
        props.agentId,
        props.hideMediaPreview ? "hidden" : "visible",
      ].join("/")}
    </button>
  ));
  registerToolRenderer({
    id: "tool",
    pluginId,
    tools: [toolData.name],
    component: renderTool,
  });
  return renderTool;
}

afterEach(() => {
  act(() => unregisterPluginRenderers(pluginId));
});

it("updates only the changed tool when a token or tool result arrives", () => {
  const renderTool = installRenderer();
  const finished = { ...toolData, output: "ready" };
  const running = { ...toolData, callId: "call-2" };
  const view = (
    text: string,
    current: typeof running & { output?: string },
  ) => (
    <>
      <ToolDetailsInline toolData={finished} isStreaming={false} />
      <ToolDetailsInline toolData={current} isStreaming />
      <span>{text}</span>
    </>
  );
  const { rerender } = render(view("a", running));
  expect(screen.getByText("running///visible")).toBeInTheDocument();
  renderTool.mockClear();
  rerender(view("ab", running));
  expect(screen.getByText("ab")).toBeInTheDocument();
  expect(renderTool).not.toHaveBeenCalled();
  rerender(view("ab", { ...running, output: "updated" }));
  expect(screen.getByText("done/updated//visible")).toBeInTheDocument();
  expect(renderTool).toHaveBeenCalledTimes(1);
});

it("keeps streaming transitions, preview settings and permission callbacks live", () => {
  installRenderer();
  const original = vi.fn();
  const latest = vi.fn();
  const { rerender } = render(
    <ToolDetailsInline
      toolData={toolData}
      isStreaming
      agentId="a"
      onAcpPermissionSelect={original}
    />,
  );
  expect(screen.getByText("running//a/visible")).toBeInTheDocument();
  const props = {
    toolData,
    agentId: "b",
    isStreaming: false,
    hideMediaPreview: true,
  };
  rerender(<ToolDetailsInline {...props} onAcpPermissionSelect={original} />);
  expect(screen.getByText("cancelled//b/hidden")).toBeInTheDocument();
  rerender(<ToolDetailsInline {...props} onAcpPermissionSelect={latest} />);
  fireEvent.click(screen.getByText("cancelled//b/hidden"));
  expect(latest).toHaveBeenCalledWith("selected");
  expect(original).not.toHaveBeenCalled();
});

it("responds to late renderer registration and docking with identical props", () => {
  const tab = {
    kind: "toolUi" as const,
    callId: toolData.callId,
    id: "toolUi:call-1",
  };
  const focus = vi.fn();
  const view = (open: boolean) => (
    <ChatToolDockProvider
      dockOpen={open}
      activeTabId={tab.id}
      openTabs={[tab]}
      openToolUiPanel={vi.fn()}
      closeToolUiPanel={vi.fn()}
      focusToolUiPanel={focus}
    >
      <ToolDetailsInline toolData={toolData} isStreaming />
    </ChatToolDockProvider>
  );
  const { rerender } = render(view(false));
  expect(screen.queryByText("running///visible")).toBeNull();
  act(() => {
    installRenderer();
  });
  expect(screen.getByText("running///visible")).toBeInTheDocument();
  rerender(view(true));
  expect(screen.queryByText("running///visible")).toBeNull();
  fireEvent.click(screen.getByText(toolData.name));
  expect(focus).toHaveBeenCalledWith(toolData.callId);
  rerender(view(false));
  expect(screen.getByText("running///visible")).toBeInTheDocument();
});
