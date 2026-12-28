import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import pi from "../../assets/acp/pi.png";
import claude from "../../assets/providers/claude.svg";
import gemini from "../../assets/providers/gemini-color.png";
import antigravity from "../../assets/providers/antigravity.svg";
import {
  localSessionsApi,
  type LocalSessionSummary,
} from "../../api/modules/localSessions";
import { executionEngineApi } from "../../api/modules/executionEngine";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { sessionDraftStore } from "./NewSessionHero";
import { clearSessionCaches } from "./sessionCaches";

afterEach(() => {
  sessionDraftStore.clear();
  clearSessionCaches();
  localStorage.clear();
  vi.restoreAllMocks();
});

function openComposer(onRefreshAgents?: () => Promise<boolean>) {
  const enabled = {
    available: true,
    can_create: true,
    can_resume: true,
    efforts: ["high"],
  };
  render(
    <MemoryRouter>
      <ExternalSessionConversation
        mode="new"
        onRefreshAgents={onRefreshAgents}
        session={null}
        workspaces={[]}
        engines={[
          {
            ...enabled,
            provider: "antigravity",
            label: "Antigravity",
            models: ["gemini-4-carbon", "claude-sonnet-4"],
            default_model: "gemini-4-carbon",
          },
          {
            ...enabled,
            provider: "codex",
            label: "Codex",
            models: ["gpt-6.2-astra"],
            default_model: "gpt-6.2-astra",
          },
          {
            ...enabled,
            provider: "pi",
            label: "Pi",
            models: ["local/vendor/code", "other/fast"],
            default_model: "local/vendor/code",
          },
        ]}
        narrow={false}
        onBack={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSessionOpened={vi.fn()}
        onSessionUpdated={vi.fn()}
      />
    </MemoryRouter>,
  );
  return screen.getByTestId("session-composer-card");
}

it("shows the engine and the actual model separately, including in the menu", async () => {
  const card = openComposer();
  const sources = () =>
    Array.from(card.querySelectorAll("img"), (img) => img.getAttribute("src"));
  expect(sources()).toEqual([antigravity, gemini]);
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  fireEvent.change(await screen.findByRole("searchbox"), {
    target: { value: "SONNET" },
  });
  const option = await screen.findByText("claude-sonnet-4");
  expect(option.parentElement?.querySelector("img")).toHaveAttribute(
    "src",
    claude,
  );
  fireEvent.click(option);
  expect(sources()).toEqual([antigravity, claude]);
});

it("refreshes the current agent and clears a missed search when changing agents", async () => {
  const refresh = vi.fn().mockResolvedValue(true);
  const probe = vi
    .spyOn(executionEngineApi, "probe")
    .mockResolvedValue({ version: "1.2", summary: "ready" } as Awaited<
      ReturnType<typeof executionEngineApi.probe>
    >);
  const card = openComposer(refresh);
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  const search = await screen.findByRole("searchbox");
  fireEvent.change(search, { target: { value: "no-match-here" } });
  expect(screen.getByRole("status")).toHaveTextContent(
    "workspaceSessions.noMatch",
  );
  fireEvent.click(screen.getByTestId("pick-codex"));
  expect(search).toHaveValue("");
  fireEvent.click(
    screen.getByRole("button", { name: "workspaceSessions.refreshModels" }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(probe).toHaveBeenCalledWith("codex");
  expect(screen.getByRole("status")).toHaveTextContent("1.2 · ready");
  fireEvent.keyDown(search, { key: "Escape" });
  expect(within(card).getByTestId("session-agent-picker")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("switches to the new engine's model without discarding the unsent draft", async () => {
  sessionDraftStore.set("new:pane-1", {
    draft: "Keep me",
    provider: "antigravity",
    model: "claude-sonnet-4",
    images: [{ name: "note.png", mime_type: "image/png", data: "eA==" }],
  });
  const card = openComposer();
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  fireEvent.click(await screen.findByText("Codex"));
  expect(card).toHaveTextContent("gpt-6.2-astra");
  expect(card).not.toHaveTextContent("claude-sonnet-4");
  expect(screen.getByRole("textbox")).toHaveValue("Keep me");
  expect(screen.getByAltText("note.png")).toBeInTheDocument();
});

it("preserves Pi's full provider/model ID and displays the Pi mark", async () => {
  const card = openComposer();
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  fireEvent.click(await screen.findByTestId("pick-pi"));
  expect(card).toHaveTextContent("local/vendor/code");
  expect(card.querySelector("img")).toHaveAttribute("src", pi);
});

it("clears the previous Pi model's thinking level on a provider change", async () => {
  sessionDraftStore.set("new:pane-1", {
    draft: "still here",
    provider: "pi",
    model: "local/vendor/code",
    effort: "high",
  });
  const card = openComposer();
  expect(card).toHaveTextContent("high");
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  fireEvent.click(await screen.findByText("other/fast"));
  expect(card).toHaveTextContent("other/fast");
  expect(screen.getByRole("textbox")).toHaveFocus();
  expect(card).not.toHaveTextContent("high");
  expect(screen.getByRole("textbox")).toHaveValue("still here");
});

it("applies saved defaults to new drafts and keeps the default visible", async () => {
  const card = openComposer();
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  fireEvent.click(await screen.findByTestId("session-agent-settings"));
  const modal = await screen.findByRole("dialog");
  fireEvent.click(within(modal).getByTestId("default-codex"));
  expect(within(modal).getByTestId("visible-codex")).toBeDisabled();
  fireEvent.click(within(modal).getByTestId("visible-antigravity"));
  fireEvent.mouseDown(
    within(within(modal).getByTestId("agent-effort-codex")).getByRole(
      "combobox",
    ),
  );
  fireEvent.click(
    await screen.findByText("high", {
      selector: ".ant-select-item-option-content",
    }),
  );
  fireEvent.click(within(modal).getByTestId("save-agent-settings"));
  await waitFor(() => expect(card).toHaveTextContent("Codex"));
  expect(card).toHaveTextContent("high");
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  await screen.findByRole("searchbox");
  expect(screen.queryByTestId("pick-antigravity")).toBeNull();
});

it("drops a saved model if its engine becomes unavailable", () => {
  sessionDraftStore.set("new:pane-1", {
    draft: "keep this",
    provider: "claude_code",
    model: "sonnet",
  });
  const card = openComposer();
  expect(card).toHaveTextContent("gemini-4-carbon");
  expect(card).not.toHaveTextContent("sonnet");
  expect(screen.getByRole("textbox")).toHaveValue("keep this");
});

it("does not submit a stale model or effort after a catalog refresh", () => {
  sessionDraftStore.set("new:pane-1", {
    draft: "keep my text",
    provider: "codex",
    model: "removed-model",
    effort: "unsupported",
  });
  const card = openComposer();
  expect(card).toHaveTextContent("gpt-6.2-astra");
  expect(card).not.toHaveTextContent("removed-model");
  expect(card).not.toHaveTextContent("unsupported");
  expect(screen.getByRole("textbox")).toHaveValue("keep my text");
});

it("polishes only the draft, without sending it or overwriting newer edits", async () => {
  const { textAssistApi } = await import("../../api/modules/textAssist");
  const api = vi.spyOn(textAssistApi, "assist");
  let resolve!: (value: { text: string }) => void;
  api
    .mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    )
    .mockResolvedValueOnce({ text: "clearer draft" });
  const card = openComposer();
  const input = within(card).getByRole("textbox");
  const polish = within(card).getByRole("button", {
    name: "chat.polish.tooltip",
  });
  expect(polish).toBeDisabled();
  fireEvent.change(input, { target: { value: "first" } });
  fireEvent.click(polish);
  expect(api).toHaveBeenCalledWith({
    kind: "chat.prompt",
    text: "first",
    allow_external: true,
  });
  fireEvent.change(input, { target: { value: "newer" } });
  resolve({ text: "stale" });
  await waitFor(() => expect(polish).toBeEnabled());
  expect(input).toHaveValue("newer");
  fireEvent.click(polish);
  await waitFor(() => expect(input).toHaveValue("clearer draft"));
  api.mockRestore();
});

it("offers an opt-in completion without editing or sending until accepted", async () => {
  const { textAssistApi } = await import("../../api/modules/textAssist");
  const assist = vi
    .spyOn(textAssistApi, "assist")
    .mockResolvedValue({ text: "剩下的测试" });
  try {
    const card = openComposer();
    const box = within(card).getByRole("textbox");
    const toggle = within(card).getByRole("button", {
      name: "chat.completion.label",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "请检查" } });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await within(card).findByText("剩下的测试", {}, { timeout: 2000 });
    expect(assist).toHaveBeenCalledTimes(1);
    expect(box).toHaveValue("请检查");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box).toHaveValue("请检查剩下的测试");
    expect(within(card).queryByText("剩下的测试")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  } finally {
    assist.mockRestore();
  }
});

const existingCodexSession: LocalSessionSummary = {
  session_key: "codex:cx-1",
  provider: "codex",
  provider_label: "Codex",
  native_id: "cx-1",
  agent_id: null,
  thread_id: null,
  workspace_id: "ws-1",
  workspace_name: "Repo",
  workspace_path: "/repo",
  cwd: "/repo",
  branch: "develop",
  title: "实现登录接口",
  preview: "已写入 auth.py",
  model: "gpt-6.2-astra",
  effort: "high",
  status: "idle",
  is_turn_active: false,
  live_draft_preview: "",
  updated_at: 1743465600,
  can_resume: true,
  can_cancel: false,
};

const switchEngines = [
  {
    available: true,
    can_create: true,
    can_resume: true,
    provider: "antigravity" as const,
    label: "Antigravity",
    models: ["agy-test"],
    default_model: "agy-test",
    efforts: ["low", "high"],
  },
  {
    available: true,
    can_create: true,
    can_resume: true,
    provider: "codex" as const,
    label: "Codex",
    models: ["gpt-6.2-astra"],
    default_model: "gpt-6.2-astra",
    efforts: ["low", "high"],
  },
  {
    available: true,
    can_create: true,
    can_resume: true,
    provider: "claude_code" as const,
    label: "Claude Code",
    models: ["claude-sonnet-4-6"],
    default_model: "claude-sonnet-4-6",
    efforts: ["medium", "high"],
  },
  {
    available: true,
    can_create: true,
    can_resume: true,
    provider: "oteam" as const,
    label: "Oteam",
    models: ["Provider/model"],
    default_model: "",
    efforts: [],
  },
];

it("switches agents inside an existing session while keeping historical turn identity and draft intact", async () => {
  vi.spyOn(localSessionsApi, "detail").mockResolvedValue({
    session: existingCodexSession,
    messages: [
      {
        message_id: "1",
        role: "user",
        content: "实现登录接口",
        provider: "codex",
        thinking: "",
        tool_summary: "",
        model: "gpt-6.2-astra",
        created_at: 1743465600,
      },
      {
        message_id: "2",
        role: "assistant",
        content: "已写入 auth.py",
        provider: "codex",
        thinking: "",
        tool_summary: "",
        model: "gpt-6.2-astra",
        effort: "high",
        created_at: 1743465610,
      },
    ],
    has_more: false,
  });
  vi.spyOn(localSessionsApi, "subscribeTurn").mockReturnValue(() => {});
  const sendSpy = vi.spyOn(localSessionsApi, "send").mockResolvedValue({
    session_key: "codex:cx-1",
    turn_id: "turn-2",
    session: {
      ...existingCodexSession,
      provider: "antigravity",
      provider_label: "Antigravity",
      model: "agy-test",
      effort: "",
      is_turn_active: true,
      status: "running",
    },
  });
  const onUpdated = vi.fn();

  render(
    <MemoryRouter>
      <ExternalSessionConversation
        mode="session"
        session={existingCodexSession}
        workspaces={[]}
        engines={switchEngines}
        narrow={false}
        onBack={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSessionOpened={vi.fn()}
        onSessionUpdated={onUpdated}
      />
    </MemoryRouter>,
  );

  expect(await screen.findByText("已写入 auth.py")).toBeInTheDocument();
  expect(screen.getByTestId("assistant-turn-identity")).toHaveTextContent(
    "Codex · gpt-6.2-astra · high",
  );
  expect(screen.getByTestId("composer-provider-identity")).toHaveTextContent(
    "Codex",
  );

  const card = screen.getByTestId("session-composer-card");
  const input = within(card).getByRole("textbox");
  fireEvent.change(input, { target: { value: "请审查刚才的登录代码" } });

  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  expect(await screen.findByTestId("pick-claude_code")).toBeInTheDocument();
  expect(screen.getByTestId("pick-antigravity")).toBeInTheDocument();
  expect(screen.queryByTestId("pick-oteam")).toBeNull();

  fireEvent.click(screen.getByTestId("pick-antigravity"));
  expect(await screen.findByTestId("agent-handoff-hint")).toBeInTheDocument();
  expect(screen.getByTestId("composer-provider-identity")).toHaveTextContent(
    "Antigravity",
  );
  expect(card).toHaveTextContent("agy-test");
  expect(card).not.toHaveTextContent("gpt-6.2-astra");
  expect(input).toHaveValue("请审查刚才的登录代码");
  expect(screen.getByTestId("handoff-destination")).toHaveTextContent(
    "Antigravity",
  );
  // Historical Codex reply header never flickers when switching the composer picker
  expect(screen.getByTestId("assistant-turn-identity")).toHaveTextContent(
    "Codex · gpt-6.2-astra · high",
  );

  fireEvent.click(within(card).getByTestId("local-session-send-btn"));
  await waitFor(() =>
    expect(sendSpy).toHaveBeenCalledWith({
      session_key: "codex:cx-1",
      provider: "antigravity",
      prompt: "请审查刚才的登录代码",
      images: undefined,
      model: "agy-test",
      effort: null,
    }),
  );
  expect(onUpdated).toHaveBeenCalled();
  await screen.findByTestId("local-session-cancel-btn");
  fireEvent.change(input, { target: { value: "补充一个用例" } });
  const picker = within(card).getByTestId("session-agent-picker");
  if (picker.getAttribute("aria-expanded") !== "true") fireEvent.click(picker);
  fireEvent.click(await screen.findByTestId("pick-codex"));
  expect(screen.getByTestId("handoff-destination")).toHaveTextContent("Codex");
  const identities = screen.getAllByTestId("assistant-turn-identity");
  expect(identities).toHaveLength(2);
  expect(identities[1]).toHaveTextContent("Antigravity · agy-test");
  expect(identities[1]).not.toHaveTextContent("gpt-6.2-astra");
  expect(identities[1]).not.toHaveTextContent("high");
  expect(input).toHaveValue("补充一个用例");
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
  expect(sendSpy).toHaveBeenCalledOnce();
  expect(screen.getByTestId("local-session-cancel-btn")).toBeEnabled();
  expect(screen.queryByTestId("local-session-send-btn")).toBeNull();
});

it("locks agent switching on a running turn opened from elsewhere", async () => {
  const activeSession: LocalSessionSummary = {
    ...existingCodexSession,
    status: "running",
    is_turn_active: true,
    can_cancel: true,
  };
  vi.spyOn(localSessionsApi, "detail").mockResolvedValue({
    session: activeSession,
    messages: [],
    has_more: false,
  });
  vi.spyOn(localSessionsApi, "subscribeTurn").mockReturnValue(() => {});

  render(
    <MemoryRouter>
      <ExternalSessionConversation
        mode="session"
        session={activeSession}
        workspaces={[]}
        engines={switchEngines}
        narrow={false}
        onBack={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSessionOpened={vi.fn()}
        onSessionUpdated={vi.fn()}
      />
    </MemoryRouter>,
  );

  const card = screen.getByTestId("session-composer-card");
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  await screen.findByRole("searchbox");
  expect(screen.queryByTestId("pick-claude_code")).toBeNull();
  expect(screen.queryByTestId("pick-antigravity")).toBeNull();
});

it("restores the latest valid model and effort separately when returning to a previous responder", async () => {
  const previous = {
    role: "assistant" as const,
    provider: "claude_code" as const,
    thinking: "",
    tool_summary: "",
    created_at: null,
    model: "claude-opus",
    effort: "high",
  };
  vi.spyOn(localSessionsApi, "detail").mockResolvedValue({
    session: existingCodexSession,
    messages: [
      {
        ...previous,
        message_id: "1",
        content: "Earlier",
        model: "claude-sonnet-4-6",
      },
      {
        ...previous,
        message_id: "2",
        content: "Changed model",
        effort: "retired",
      },
      {
        ...previous,
        message_id: "3",
        content: "Changed effort",
        model: "retired",
        effort: "medium",
      },
      {
        ...previous,
        message_id: "4",
        role: "user",
        content: "Continue",
        model: "claude-sonnet-4-6",
      },
      {
        ...previous,
        message_id: "5",
        provider: "codex",
        content: "Latest reply",
        model: existingCodexSession.model,
      },
    ],
    has_more: false,
  });
  render(
    <MemoryRouter>
      <ExternalSessionConversation
        mode="session"
        session={existingCodexSession}
        workspaces={[]}
        engines={switchEngines.map((e) =>
          e.provider === "claude_code"
            ? { ...e, models: [...e.models, "claude-opus"] }
            : e,
        )}
        narrow={false}
        onBack={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSessionOpened={vi.fn()}
        onSessionUpdated={vi.fn()}
      />
    </MemoryRouter>,
  );
  await screen.findByText("Latest reply");
  const card = screen.getByTestId("session-composer-card");
  fireEvent.click(within(card).getByTestId("session-agent-picker"));
  fireEvent.click(await screen.findByTestId("pick-claude_code"));
  fireEvent.click(screen.getByTestId("pick-antigravity"));
  expect(card).toHaveTextContent("agy-test");
  fireEvent.click(screen.getByTestId("pick-claude_code"));
  expect(card).toHaveTextContent("claude-opus");
  expect(card).toHaveTextContent("medium");
  fireEvent.click(
    screen.getByText("claude-sonnet-4-6", {
      selector: "button span",
      exact: true,
    }),
  );
  expect(card).toHaveTextContent("claude-sonnet-4-6");
  expect(card).toHaveTextContent("medium");
});
