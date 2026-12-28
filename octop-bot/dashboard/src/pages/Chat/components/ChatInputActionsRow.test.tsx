import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { ResolvedModel } from "../../../api/types";
import openai from "../../../assets/providers/openai-blossom.svg";
import ChatInputActionsRow from "./ChatInputActionsRow";

// `isSttAvailable()` runs at module load, so the browser APIs it probes must
// exist before this module graph is imported.
vi.hoisted(() => {
  vi.stubGlobal("MediaRecorder", class {});
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia: () => Promise.resolve() },
    configurable: true,
  });
  return true;
});

vi.mock("./ContextWindowRing", () => ({
  default: () => <div data-testid="context-window-ring" />,
}));

const preferenceMocks = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue({
    preferred_model: null,
    locale: "en",
    remote_browser_bookmarks: [],
    model_reasoning: {},
  }),
  patch: vi.fn(),
}));

vi.mock("../../../api/modules/preferences", () => ({
  preferencesApi: preferenceMocks,
}));

const models: ResolvedModel[] = [
  {
    provider_id: 1,
    provider_name: "Provider",
    provider_kind: "openai",
    model: "compact-model",
    name: "Compact Model",
    context_window: 128_000,
  },
];

const baseProps = {
  isMobile: false,
  isStreaming: false,
  canSend: false,
  text: "",
  polishing: false,
  uploading: false,
  recording: false,
  transcribing: false,
  availableModels: models,
  onModelChange: vi.fn(),
  onConversationModeChange: vi.fn(),
  onHitlPolicyChange: vi.fn(),
  slashPickerGroups: null,
  slashMenuItems: [],
  onSlashShortcutSelect: vi.fn(),
  onFileSelect: vi.fn(),
  onFolderSelect: vi.fn(),
  onNewChat: vi.fn(),
  onPolish: vi.fn(),
  onToggleVoice: vi.fn(),
  onCancel: vi.fn(),
  onSubmit: vi.fn(),
};

function Actions(props: Partial<ComponentProps<typeof ChatInputActionsRow>>) {
  return (
    <MemoryRouter>
      <ChatInputActionsRow {...baseProps} {...props} />
    </MemoryRouter>
  );
}

describe("ChatInputActionsRow plus menu", () => {
  it.each([true, false])(
    "keeps model selection directly available in chief chat (mobile %s)",
    async (isMobile) => {
      const onModelChange = vi.fn();
      render(
        <Actions
          chiefChat
          isMobile={isMobile}
          onModelChange={onModelChange}
          onNewChat={undefined}
        />,
      );
      fireEvent.click(screen.getByLabelText("Model"));
      fireEvent.click(await screen.findByText("Provider / Compact Model"));
      expect(onModelChange).toHaveBeenCalledWith("Provider/compact-model");
      fireEvent.click(screen.getByTestId("composer-plus"));
      await waitFor(() =>
        expect(screen.getByText("chat.polish.tooltip")).toBeVisible(),
      );
      expect(screen.queryByText("Model")).toBeNull();
    },
  );

  it("opens the configurable managed chief engine directly from the toolbar", async () => {
    const onOpen = vi.fn();
    render(
      <Actions
        managed
        chiefChat
        workspaceModel={{
          name: "Codex",
          model: "Astra",
          effort: "high",
          onOpen,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Codex.*Astra.*high/ }));
    expect(onOpen).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("composer-plus"));
    await waitFor(() =>
      expect(screen.getByText("chat.polish.tooltip")).toBeVisible(),
    );
    expect(screen.getAllByText("Codex")).toHaveLength(1);
  });

  it("omits the new conversation button for the personal assistant", () => {
    const { rerender } = render(<Actions />);
    expect(
      screen.getByRole("button", { name: "chatWelcome.newChat" }),
    ).toBeVisible();
    rerender(<Actions onNewChat={undefined} />);
    expect(
      screen.queryByRole("button", { name: "chatWelcome.newChat" }),
    ).toBeNull();
  });

  it.each([false, true])(
    "keeps model and effort accessible beside the tools menu (chief %s)",
    async (chiefChat) => {
      const onReasoningChange = vi.fn();
      const onModelChange = vi.fn();
      render(
        <Actions
          chiefChat={chiefChat}
          availableConnectors={[]}
          onConnectorsChange={vi.fn()}
          availableModels={[
            {
              ...models[0],
              model: "gpt-6.2-astra",
              name: "GPT Astra",
              reasoning_config: {
                supported: true,
                toggle: true,
                default_mode: "auto",
                adapter: "openai_reasoning_effort",
                effort_type: "enum",
                efforts: ["medium", "high"],
              },
            },
          ]}
          selectedModel="Provider/gpt-6.2-astra"
          onModelChange={onModelChange}
          reasoningEffort="high"
          onReasoningChange={onReasoningChange}
        />,
      );
      expect(screen.getByTestId("composer-plus")).toBeInTheDocument();
      const model = screen.getByLabelText("Model");
      expect(model).toHaveTextContent("GPT Astra");
      expect(model.querySelector("img")).toHaveAttribute("src", openai);
      fireEvent.click(screen.getByText("high"));
      fireEvent.click(await screen.findByText("medium"));
      expect(onReasoningChange).toHaveBeenCalledWith("auto", "medium");
      expect(onModelChange).not.toHaveBeenCalled();
      fireEvent.click(model);
      fireEvent.click(await screen.findByText("Auto"));
      expect(onModelChange).toHaveBeenCalledWith(null);
    },
  );

  it("shows a shared thread's selected model without enabling changes", () => {
    render(
      <Actions lockThreadSettings selectedModel="Provider/compact-model" />,
    );
    expect(screen.getByLabelText("Model")).toHaveTextContent("Compact Model");
    expect(screen.getByLabelText("Model")).toBeDisabled();
  });

  it("shows the workspace engine's own model and effort with one settings action", () => {
    const onOpen = vi.fn();
    render(
      <Actions
        managed
        workspaceModel={{
          name: "Codex",
          model: "gpt-6.2-astra",
          effort: "high",
          onOpen,
        }}
      />,
    );
    const engine = screen.getByRole("button", {
      name: /Codex.*gpt-6\.2-astra.*high/,
    });
    expect(engine.querySelectorAll("img")).toHaveLength(1);
    fireEvent.click(engine);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
  });

  it("explains a bound expert on click without linking to an unrelated global switch", async () => {
    render(<Actions managed workspaceModel={{ name: "Antigravity" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Antigravity/ }));
    await waitFor(() =>
      expect(screen.getByText(/已绑定 Antigravity/)).toBeVisible(),
    );
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "keeps the handoff scope fixed with image permission %s",
    async (handoffImages) => {
      const onOpen = vi.fn();
      const onFileSelect = vi.fn();
      const onPolish = vi.fn();
      render(
        <Actions
          chiefChat
          managed
          handoffImages={handoffImages}
          isMobile
          agentId="dev"
          text="润色这句话"
          onFileSelect={onFileSelect}
          onPolish={onPolish}
          workspaceModel={{
            name: "Codex",
            model: "GPT Astra",
            effort: "ultra",
            title: "本轮沿用原专家和模型",
            onOpen,
          }}
        />,
      );
      const binding = screen.getByRole("button", {
        name: /Codex.*GPT Astra.*ultra/,
      });
      expect(binding).toHaveAttribute("title", "Codex · GPT Astra · ultra");
      fireEvent.click(binding);
      await waitFor(() =>
        expect(screen.getByText("本轮沿用原专家和模型")).toBeVisible(),
      );
      expect(onOpen).not.toHaveBeenCalled();
      expect(screen.queryByTestId("managed-approval-picker")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "chatWelcome.newChat" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "权限" }));
      await waitFor(() =>
        expect(screen.getByText("handoffPane.scope")).toBeVisible(),
      );
      const attach = screen.getByRole("button", { name: "本轮图片" });
      if (handoffImages) expect(attach).toBeEnabled();
      else expect(attach).toBeDisabled();
      fireEvent.click(attach);
      expect(onFileSelect).toHaveBeenCalledTimes(handoffImages ? 1 : 0);
      expect(screen.queryByText("Folders")).toBeNull();
      fireEvent.click(screen.getByTestId("composer-plus"));
      fireEvent.click(await screen.findByText("chat.polish.tooltip"));
      expect(onPolish).toHaveBeenCalledOnce();
      expect(screen.queryByText("Folders")).toBeNull();
    },
  );

  it("saves an auto priority model from the model menu", async () => {
    preferenceMocks.get.mockResolvedValue({
      preferred_model: null,
      locale: "en",
      remote_browser_bookmarks: [],
      model_reasoning: {},
    });
    preferenceMocks.patch.mockResolvedValue({
      preferred_model: "Provider/compact-model",
    });

    render(<Actions />);

    fireEvent.click(screen.getByLabelText("Model"));
    fireEvent.click(await screen.findByLabelText("models.setAsPreferred"));

    await waitFor(() => {
      expect(preferenceMocks.patch).toHaveBeenCalledWith({
        preferred_model: "Provider/compact-model",
      });
    });
  });

  it("keeps approval, shortcuts, and attachments on the toolbar", () => {
    render(<Actions />);

    expect(screen.queryByTestId("composer-plus")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Model")).toBeInTheDocument();
    expect(
      screen.getByLabelText("chat.conversationMode.picker"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("hitl-policy-picker")).toBeInTheDocument();
    expect(screen.getByLabelText("快捷指令")).toBeInTheDocument();
    expect(screen.getByLabelText("Upload")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Folder" })).toBeNull();
    expect(
      screen.queryByTestId("conversation-mode-picker"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("conversation-mode-hint"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("context-window-ring")).toBeInTheDocument();
  });

  it("shows smart approval for a supported personal chat", () => {
    render(<Actions managed smartAvailable hitlPolicy={{ mode: "smart" }} />);
    expect(screen.getByTestId("managed-approval-picker")).toHaveAccessibleName(
      /chat.managedApproval.smart/,
    );
  });

  it("hides context usage for a managed expert", () => {
    render(<Actions managed />);

    expect(screen.queryByTestId("context-window-ring")).not.toBeInTheDocument();
    expect(screen.getByTestId("managed-approval-picker")).toBeInTheDocument();
    expect(screen.queryByTestId("hitl-policy-picker")).not.toBeInTheDocument();
  });

  it("keeps approval when the managed agent has no unattended mode", () => {
    render(
      <Actions
        managed
        sessionMode="build"
        onSessionModeChange={() => undefined}
        sessionModes={[
          {
            id: "build",
            name_zh: "构建",
            name_en: "Build",
            hint_zh: "",
            hint_en: "",
          },
          {
            id: "plan",
            name_zh: "规划",
            name_en: "Plan",
            hint_zh: "",
            hint_en: "",
          },
        ]}
      />,
    );

    expect(screen.getByTestId("managed-approval-picker")).toBeInTheDocument();
    expect(
      screen.getByLabelText("chat.conversationMode.picker"),
    ).toBeInTheDocument();
  });

  it("hides approval when a session mode already skips it", () => {
    render(
      <Actions
        managed
        sessionMode="default"
        onSessionModeChange={() => undefined}
        sessionModes={[
          {
            id: "default",
            name_zh: "默认",
            name_en: "Default",
            hint_zh: "",
            hint_en: "",
          },
          {
            id: "bypassPermissions",
            name_zh: "YOLO",
            name_en: "YOLO",
            hint_zh: "",
            hint_en: "",
          },
        ]}
      />,
    );

    expect(
      screen.queryByTestId("managed-approval-picker"),
    ).not.toBeInTheDocument();
  });

  it("keeps connector and knowledge pickers for a managed expert", () => {
    render(
      <Actions
        managed
        availableConnectors={[
          { mcp_server_name: "notes", label: "Notes", kind: "custom" },
        ]}
        selectedConnectors={[]}
        onConnectorsChange={() => undefined}
        availableKnowledgeBases={[
          {
            id: "kb1",
            owner_user_id: 1,
            name: "手册",
            description: "",
            default_open: false,
            shared: false,
            icon_name: "book",
            embedding_model: "",
            embedding_dim: 0,
            doc_count: 0,
            max_documents: 1,
            created_at: 0,
            updated_at: 0,
          },
        ]}
        selectedKnowledgeBaseIds={[]}
        onKnowledgeBaseIdsChange={() => undefined}
      />,
    );

    expect(screen.getByLabelText("connectors.chatPicker")).toBeInTheDocument();
    expect(screen.getByLabelText("chat.knowledgePicker")).toBeInTheDocument();
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
  });

  it("keeps the expert picker for a managed expert", () => {
    render(
      <Actions
        managed
        availableExperts={[
          {
            agent_id: "other",
            name: "分析师",
            description: "",
            avatar_url: null,
            kind: "expert",
          },
        ]}
        onInsertExpertMention={() => undefined}
      />,
    );

    expect(screen.getByLabelText("chat.expertPicker")).toBeInTheDocument();
  });

  it("folds shortcut, upload, and polish into the plus menu when the composer is narrow", async () => {
    const rect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 40,
      right: 360,
      width: 360,
      height: 40,
      toJSON: () => ({}),
    } as DOMRect;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(rect);
    const OriginalObserver = globalThis.ResizeObserver;
    class NarrowObserver {
      private readonly callback: ResizeObserverCallback;

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }

      observe() {
        this.callback(
          [{ contentRect: { width: 360, height: 40 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }

      unobserve() {}

      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", NarrowObserver);
    try {
      const onFileSelect = vi.fn();
      render(<Actions onFileSelect={onFileSelect} />);

      await waitFor(() => {
        expect(screen.queryByLabelText("快捷指令")).not.toBeInTheDocument();
      });
      expect(screen.queryByLabelText("Upload")).not.toBeInTheDocument();
      expect(screen.getByTestId("hitl-policy-picker")).toBeInTheDocument();
      expect(
        screen.queryByTestId("conversation-mode-hint"),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("composer-plus"));
      expect(
        await screen.findByText("chat.completion.label"),
      ).toBeInTheDocument();
      expect(
        await screen.findByText("chat.polish.tooltip"),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByText("Upload"));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Files" }));
      expect(onFileSelect).toHaveBeenCalledTimes(1);
    } finally {
      rectSpy.mockRestore();
      vi.stubGlobal("ResizeObserver", OriginalObserver);
    }
  });

  it("starts a folder upload from the toolbar", () => {
    const onFolderSelect = vi.fn();
    render(<Actions onFolderSelect={onFolderSelect} />);

    fireEvent.click(screen.getByLabelText("Upload"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Folder" }));
    expect(onFolderSelect).toHaveBeenCalledTimes(1);
  });

  it("starts a file upload from the same menu", () => {
    const onFileSelect = vi.fn();
    render(<Actions onFileSelect={onFileSelect} />);

    fireEvent.click(screen.getByLabelText("Upload"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Files" }));
    expect(onFileSelect).toHaveBeenCalledTimes(1);
  });

  it("shows a non-interactive Ask/Plan reminder in the toolbar gap", () => {
    render(<Actions conversationMode="plan" />);

    const hint = screen.getByTestId("conversation-mode-hint");
    expect(hint).toHaveTextContent("chat.conversationMode.planReminder");
    expect(hint.parentElement?.className).not.toMatch(/actionsRowCompact/);
    expect(
      screen.queryByTestId("conversation-mode-picker"),
    ).not.toBeInTheDocument();
  });

  it("keeps the Ask/Plan reminder on mobile without a toolbar button", () => {
    render(<Actions isMobile conversationMode="ask" />);

    const hint = screen.getByTestId("conversation-mode-hint");
    expect(hint).toHaveTextContent("chat.conversationMode.askReminder");
    expect(hint.parentElement?.className).toMatch(/actionsRowCompact/);
    expect(
      screen.queryByTestId("conversation-mode-picker"),
    ).not.toBeInTheDocument();
  });

  it("hides the approval picker when HITL policy cannot be changed", () => {
    render(<Actions onHitlPolicyChange={undefined} />);

    expect(screen.queryByTestId("hitl-policy-picker")).not.toBeInTheDocument();
    expect(screen.getByLabelText("快捷指令")).toBeInTheDocument();
  });

  it("opens a flyout beside the plus menu instead of a window drawer", async () => {
    render(<Actions availableConnectors={[]} onConnectorsChange={vi.fn()} />);

    fireEvent.click(screen.getByTestId("composer-plus"));

    await waitFor(() => {
      expect(document.querySelector(".ant-popover")).toBeInTheDocument();
    });
    expect(screen.getByText("Model")).toBeInTheDocument();
    expect(screen.queryByTestId("composer-plus-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Model"));

    const panel = await screen.findByTestId("composer-plus-panel");
    expect(panel.getAttribute("data-align")).toMatch(/^(top|bottom)$/);
    expect(panel.querySelector("img")).not.toBeNull();
    const menu = document.querySelector("[class*='plusFlyoutMenu']");
    if (menu && menu.getBoundingClientRect().height > 0) {
      expect(
        Number.parseFloat(getComputedStyle(panel).maxHeight),
      ).toBeGreaterThanOrEqual(Math.round(menu.getBoundingClientRect().height));
    }
    expect(document.querySelector(".ant-drawer-content")).toBeNull();
    expect(document.querySelector(".ant-popover")).toBeInTheDocument();
    expect(screen.getByText("Model")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Search models")).toBeInTheDocument();
  });

  it("filters the inline picker by provider and preserves the complete model reference", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const change = vi.fn();
    render(
      <Actions
        availableModels={[
          ...models,
          { ...models[0], provider_id: 2, provider_name: "Other" },
        ]}
        onRefreshModels={refresh}
        onModelChange={change}
      />,
    );
    fireEvent.click(screen.getByLabelText("Model"));
    fireEvent.click(await screen.findByRole("button", { name: "Other" }));
    expect(screen.queryByText("Provider / Compact Model")).toBeNull();
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "workspaceSessions.refreshModels" }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Compact Model" }));
    expect(change).toHaveBeenCalledWith("Other/compact-model");
  });

  it("filters models from the plus-menu search box", async () => {
    const extraModels: ResolvedModel[] = [
      ...models,
      {
        provider_id: 2,
        provider_name: "Other",
        provider_kind: "openai",
        model: "other-model",
        name: "Other Model",
        context_window: 128_000,
      },
    ];
    render(
      <Actions
        availableModels={extraModels}
        availableConnectors={[]}
        onConnectorsChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(await screen.findByText("Model"));
    expect(
      await screen.findByText("Provider / Compact Model"),
    ).toBeInTheDocument();
    expect(screen.getByText("Other / Other Model")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Search models"), {
      target: { value: "compact" },
    });
    expect(screen.getByText("Provider / Compact Model")).toBeInTheDocument();
    expect(screen.queryByText("Other / Other Model")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    expect(screen.getByPlaceholderText("Search models")).toHaveValue("");
    expect(screen.getByText("Other Model")).toBeInTheDocument();
  });

  it("shows a search box in the skill picker", async () => {
    render(
      <Actions
        availableSkills={[
          {
            slug: "demo",
            name: "Demo skill",
            description: "A demo skill",
            enabled: true,
            kind: "builtin",
          },
        ]}
        onInsertSkillCommand={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("composer-plus"));
    fireEvent.click(await screen.findByText("chat.skillPicker"));
    expect(
      await screen.findByPlaceholderText("Search skills"),
    ).toBeInTheDocument();
  });
});

function renderRow(overrides: Record<string, unknown> = {}) {
  const handlers = {
    onVoiceStart: vi.fn(),
    onVoiceStop: vi.fn(),
    onToggleVoice: vi.fn(),
  };
  const view = render(
    <MemoryRouter>
      <ChatInputActionsRow
        isMobile={false}
        isStreaming={false}
        canSend={false}
        text=""
        polishing={false}
        uploading={false}
        recording={false}
        transcribing={false}
        slashPickerGroups={null}
        slashMenuItems={[]}
        onSlashShortcutSelect={vi.fn()}
        onFileSelect={vi.fn()}
        onNewChat={vi.fn()}
        onPolish={vi.fn()}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        {...handlers}
        {...overrides}
      />
    </MemoryRouter>,
  );
  const mic = view.container
    .querySelector("svg.lucide-mic")
    ?.closest("button") as HTMLButtonElement;
  return { ...view, ...handlers, mic };
}

describe("ChatInputActionsRow voice button", () => {
  it("dictates while held down when realtime STT is on", () => {
    const { mic, onVoiceStart, onVoiceStop, onToggleVoice } = renderRow({
      voiceHoldToTalk: true,
    });

    fireEvent.pointerDown(mic);
    expect(onVoiceStart).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(mic);
    expect(onVoiceStop).toHaveBeenCalledTimes(1);

    // A plain click must not toggle the recorder in hold-to-talk mode.
    fireEvent.click(mic);
    expect(onToggleVoice).not.toHaveBeenCalled();
    expect(onVoiceStart).toHaveBeenCalledTimes(1);
  });

  it("finishes when the pointer slides off the button", () => {
    const { mic, onVoiceStop } = renderRow({ voiceHoldToTalk: true });

    fireEvent.pointerDown(mic);
    fireEvent.pointerLeave(mic);
    fireEvent.pointerUp(mic);

    expect(onVoiceStop).toHaveBeenCalledTimes(1);
  });

  it("keeps click-to-toggle when realtime STT is off", () => {
    const { mic, onToggleVoice, onVoiceStart } = renderRow();

    fireEvent.click(mic);
    expect(onToggleVoice).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(mic);
    expect(onVoiceStart).not.toHaveBeenCalled();
  });

  it("stays available while a reply is still streaming", () => {
    const { mic } = renderRow({ voiceHoldToTalk: true, isStreaming: true });

    expect(mic).not.toBeDisabled();
  });
});

it("uses the chat preference and passes changes back without fetching it again", async () => {
  preferenceMocks.get.mockClear();
  preferenceMocks.patch.mockResolvedValueOnce({ preferred_model: null });
  const onChange = vi.fn();
  render(
    <Actions modelPreference={{ value: "Provider/compact-model", onChange }} />,
  );
  fireEvent.click(screen.getByLabelText("Model"));
  fireEvent.click(await screen.findByLabelText("models.clearPreferred"));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  expect(preferenceMocks.get).not.toHaveBeenCalled();
});

it("offers parallel send and an explicit queue choice only with a private busy handler", () => {
  const onSubmit = vi.fn();
  const onDefer = vi.fn();
  const page = render(
    <Actions
      isStreaming
      canSend
      text="提问"
      onSubmit={onSubmit}
      onDefer={onDefer}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "chat.parallel.action" }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "chat.queue.action" }));
  expect(onDefer).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledTimes(1);
  page.rerender(<Actions isStreaming canSend text="带附件" />);
  expect(
    screen.queryByRole("button", { name: "chat.parallel.action" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "chat.queue.action" }),
  ).toBeVisible();
  page.rerender(
    <Actions isStreaming canSend text="派活：写清单" busyShortcut />,
  );
  expect(
    screen.queryByRole("button", { name: "chat.queue.action" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "chat.send" })).toBeVisible();
});
