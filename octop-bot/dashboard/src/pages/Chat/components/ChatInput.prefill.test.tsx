import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { createRef } from "react";
import { writeInputDraft } from "../hooks/chatStore";

vi.mock("../../../hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

vi.mock("../../../hooks/useSlashCommands", () => ({
  useSlashCommands: () => ({
    commands: [],
    labelFor: (cmd: string) => cmd,
  }),
}));

vi.mock("../../../hooks/useVoiceInput", () => ({
  useVoiceInput: () => ({
    recording: false,
    transcribing: false,
    realtime: false,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
  }),
}));

vi.mock("../../../hooks/useKeepInVisualViewport", () => ({
  useKeepInVisualViewport: () => undefined,
}));

vi.mock("../../../hooks/viewport", () => ({
  isPwaDisplay: () => false,
  needsComposerVisualViewportFix: () => false,
}));

vi.mock("../hooks/useChatAttachments", () => ({
  useChatAttachments: () => ({
    attachments: [],
    uploading: false,
    dragOver: false,
    fileInputRef: { current: null },
    folderInputRef: { current: null },
    handleFileSelect: vi.fn(),
    handleFolderSelect: vi.fn(),
    handleFileChange: vi.fn(),
    removeAttachment: vi.fn(),
    clearAttachments: vi.fn(),
    restoreAttachments: vi.fn(),
    handlePaste: vi.fn(),
    handleDragEnter: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDragOver: vi.fn(),
    handleDrop: vi.fn(),
  }),
}));

vi.mock("../hooks/chatStore", () => ({
  onSteerRestore: () => () => undefined,
  readInputDraft: (agentId: string) =>
    agentId === "agent-2" ? "target expert draft" : "",
  writeInputDraft: vi.fn(),
}));

vi.mock("./ChatInputPreviewBar", () => ({
  default: () => null,
}));

vi.mock("./ChatInputActionsRow", () => ({
  default: ({
    onSubmit,
    onPolish,
    canSend,
  }: {
    onSubmit: () => void;
    onPolish: () => void;
    canSend: boolean;
  }) => (
    <>
      <button type="button" onClick={onPolish}>
        polish
      </button>
      <button type="button" disabled={!canSend} onClick={onSubmit}>
        send
      </button>
    </>
  ),
}));

vi.mock("./ChatQueuedMessages", () => ({
  default: () => null,
}));

vi.mock("./SlashCommandMenu", () => ({
  default: () => null,
}));

vi.mock("./MentionPickerMenu", () => ({
  default: () => null,
  buildMentionItems: () => [],
}));

vi.mock("../hooks/useSlashMentionInput", () => ({
  useSlashMentionInput: ({
    text,
    setText,
    onSubmitRef,
  }: {
    text: string;
    setText: (v: string) => void;
    onSubmitRef: { current: () => void };
  }) => ({
    slashMenuOpen: false,
    slashMenuIndex: 0,
    setSlashMenuIndex: vi.fn(),
    mentionMenuOpen: false,
    mentionMenuIndex: 0,
    setMentionMenuIndex: vi.fn(),
    mentionQuery: "",
    mentionAgents: [],
    slashMenuFlat: [],
    slashMenuGroups: [],
    slashPickerGroups: [],
    slashMenuItems: [],
    mentionItems: [],
    filesLoading: false,
    filesError: null,
    runSlashCommand: vi.fn(),
    matchSlashCommand: () => null,
    handleMentionSelect: vi.fn(),
    handleSlashSelect: vi.fn(),
    handleTextChange: setText,
    handleKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key === "Enter" && !e.preventDefault) return;
      void text;
      void onSubmitRef;
    },
  }),
}));

import ChatInput, { type ChatInputHandle } from "./ChatInput";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ChatInput prefill clear-on-send", () => {
  it("does not restore stale initialText after send (skill-card prefill path)", async () => {
    // Mirrors welcome skill/quick-card flow:
    // 1) setPrefillText fills the composer imperatively while parent initialText
    //    is still ""
    // 2) parent keeps the prefill in a ref and re-passes it as initialText on
    //    the next render (e.g. after send updates chat state)
    // 3) composer must stay empty after send — not re-filled from that prop
    const onSend = vi.fn();
    const onCancel = vi.fn();
    const onNewChat = vi.fn();
    const inputRef = createRef<ChatInputHandle>();

    const { rerender } = render(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={false}
        initialText=""
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const prefill = "请填写收件人：";

    act(() => {
      inputRef.current?.setPrefillText(prefill);
    });
    expect(textarea.value).toBe(prefill);

    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith(prefill, undefined);
    expect(textarea.value).toBe("");

    // Parent re-render still holding the prefill string in initialText
    rerender(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={true}
        initialText={prefill}
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    expect(textarea.value).toBe("");
  });

  it("clears parent prefill via onComposerCleared so edited text cannot be overwritten", () => {
    const onSend = vi.fn();
    const onCancel = vi.fn();
    const onNewChat = vi.fn();
    const inputRef = createRef<ChatInputHandle>();
    let parentPrefill = "";

    const { rerender } = render(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={false}
        initialText=""
        onComposerCleared={() => {
          parentPrefill = "";
        }}
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const prefill = "请填写收件人：";
    parentPrefill = prefill;

    act(() => {
      inputRef.current?.setPrefillText(prefill);
    });
    fireEvent.change(textarea, {
      target: { value: `${prefill}\n张三` },
    });

    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith(`${prefill}\n张三`, undefined);
    expect(textarea.value).toBe("");
    expect(parentPrefill).toBe("");

    rerender(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={true}
        initialText={parentPrefill}
        onComposerCleared={() => {
          parentPrefill = "";
        }}
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    expect(textarea.value).toBe("");
  });

  it("restores the target agent draft instead of carrying stale prefill", () => {
    const props = {
      onSend: vi.fn(),
      onCancel: vi.fn(),
      onNewChat: vi.fn(),
      isStreaming: false,
      initialText: "previous expert prompt",
      threadId: null,
    };
    const { rerender } = render(<ChatInput {...props} agentId="agent-1" />);

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("previous expert prompt");

    rerender(<ChatInput {...props} agentId="agent-2" />);

    expect(textarea.value).toBe("target expert draft");
  });

  it("persists edits when switching before the draft debounce fires", () => {
    const props = {
      agentId: "a",
      onSend: vi.fn(),
      onNewChat: vi.fn(),
      onCancel: vi.fn(),
      isStreaming: false,
    };
    const page = render(<ChatInput {...props} threadId="one" />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "最新草稿" },
    });
    page.rerender(<ChatInput {...props} threadId="two" />);
    expect(writeInputDraft).toHaveBeenCalledWith("a", "one", "最新草稿");
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it.each([false, true])(
    "preserves an unaccepted handoff and later edits while streaming=%s",
    async (isStreaming) => {
      let finish!: (accepted: boolean) => void;
      const send = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      );
      render(
        <ChatInput
          onSend={send}
          onQueue={send}
          onCancel={vi.fn()}
          onNewChat={vi.fn()}
          isStreaming={isStreaming}
          agentId="chief"
          threadId="t"
        />,
      );
      const input = screen.getByRole("textbox");
      const enter = () =>
        fireEvent.click(screen.getByRole("button", { name: "send" }));
      fireEvent.change(input, { target: { value: "派活：整理笔记" } });
      enter();
      enter();
      expect(send).toHaveBeenCalledTimes(1);
      await act(async () => finish(false));
      expect(input).toHaveValue("派活：整理笔记");
      enter();
      fireEvent.change(input, { target: { value: "新草稿" } });
      await act(async () => finish(true));
      expect(input).toHaveValue("新草稿");
      enter();
      await act(async () => finish(true));
      expect(input).toHaveValue("");
    },
  );

  it("sends immediately in a team room while a turn is still streaming", () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    render(
      <ChatInput
        onSend={onSend}
        onQueue={onQueue}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming
        isTeam
        agentId="team-1"
        threadId="thread-1"
      />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "second question" } });
    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith("second question", undefined);
    expect(onQueue).not.toHaveBeenCalled();
  });

  it("routes /side to the separate panel while the main bot is working", () => {
    const onSend = vi.fn(),
      onQueue = vi.fn(),
      onSideChat = vi.fn();
    render(
      <ChatInput
        onSend={onSend}
        onQueue={onQueue}
        onSideChat={onSideChat}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming
        agentId="writer"
        threadId="thread-1"
      />,
    );
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, {
      target: { value: "/side are there sources?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSideChat).toHaveBeenCalledWith("are there sources?");
    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
  });
});

it("keeps a polished message in the current editor and ignores responses from a previous thread", async () => {
  const { textAssistApi } = await import("../../../api/modules/textAssist");
  let release!: (result: { text: string }) => void;
  const assist = vi
    .spyOn(textAssistApi, "assist")
    .mockReturnValueOnce(
      new Promise((r) => {
        release = r;
      }),
    )
    .mockResolvedValueOnce({ text: "<think>hidden</think>updated" });
  const props = {
    agentId: "chief",
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onNewChat: vi.fn(),
    isStreaming: false,
  };
  const { rerender } = render(<ChatInput {...props} threadId="old" />);
  const box = screen.getByRole("textbox");
  const edit = () =>
    fireEvent.click(screen.getByRole("button", { name: "polish" }));
  fireEvent.change(box, { target: { value: "draft" } });
  edit();
  expect(assist).toHaveBeenCalledWith(
    expect.objectContaining({
      agent_id: "chief",
      text: "draft",
      kind: "chat.prompt",
      allow_external: true,
    }),
  );
  rerender(<ChatInput {...props} threadId="new" />);
  fireEvent.change(box, { target: { value: "draft" } });
  await act(async () => release({ text: "wrong thread" }));
  expect(box).toHaveValue("draft");
  await act(async () => {
    edit();
  });
  expect(box).toHaveValue("updated");
  expect(props.onSend).not.toHaveBeenCalled();
  assist.mockRestore();
});

it("completes from this thread only and dismisses with Escape", async () => {
  localStorage.setItem("oteam:completion:guest", "1");
  try {
    const props = {
      agentId: "chief",
      onSend: vi.fn(),
      onCancel: vi.fn(),
      onNewChat: vi.fn(),
      isStreaming: false,
    };
    const { rerender } = render(
      <ChatInput
        {...props}
        threadId="one"
        messages={[
          { role: "assistant", content: "验证订单流程" },
          { role: "assistant", content: "验证隐藏调用", toolData: {} },
          { role: "system", content: "验证系统提示" },
        ]}
      />,
    );
    const box = screen.getByRole("textbox");
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "请验证" } });
    await screen.findByText("订单流程");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveValue("请验证");
    expect(screen.queryByText("订单流程")).toBeNull();
    fireEvent.change(box, { target: { value: "请验证订" } });
    fireEvent.click(await screen.findByText("单流程"));
    expect(box).toHaveValue("请验证订单流程");
    expect(props.onSend).not.toHaveBeenCalled();
    rerender(<ChatInput {...props} threadId="two" messages={[]} />);
    expect(screen.queryByText("单流程")).toBeNull();
  } finally {
    localStorage.clear();
  }
});
