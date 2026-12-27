import { Profiler } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import {
  localSessionsApi,
  type LocalSessionSummary,
} from "../../api/modules/localSessions";
import * as upload from "../../api/modules/upload";
import * as chatStore from "../Chat/hooks/chatStore";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { sessionDraftStore } from "./NewSessionHero";
import {
  clearSessionCaches,
  rememberAcceptedTurn,
  restoreSessionHistory,
} from "./sessionCaches";

const session: LocalSessionSummary = {
  session_key: "codex:images",
  provider: "codex",
  provider_label: "Codex",
  native_id: "images",
  agent_id: null,
  thread_id: null,
  workspace_id: "repo",
  workspace_name: "Repo",
  workspace_path: "/repo",
  cwd: "/repo",
  branch: null,
  title: "Images",
  preview: "",
  model: "",
  status: "idle",
  is_turn_active: false,
  live_draft_preview: "",
  updated_at: null,
  can_resume: true,
  can_cancel: false,
};

function conversation(
  mode: "new" | "session" = "new",
  provider: "codex" | "oteam" | "antigravity" = "codex",
  current = session,
) {
  return (
    <MemoryRouter>
      <ExternalSessionConversation
        mode={mode}
        session={mode === "session" ? current : null}
        workspaces={[
          {
            workspace_id: "repo",
            workspace_name: "Repo",
            workspace_path: "/repo",
            branch: null,
            is_registered: true,
            is_worktree: false,
            parent_workspace_id: null,
            running_count: 0,
            session_count: 0,
            sessions: [],
          },
        ]}
        engines={[
          {
            provider,
            label: provider,
            available: true,
            can_create: true,
            can_resume: true,
            default_model: "",
            models: [],
            efforts: [],
          },
        ]}
        narrow={false}
        onBack={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onSessionOpened={vi.fn()}
        onSessionUpdated={vi.fn()}
      />
    </MemoryRouter>
  );
}

function open(...args: Parameters<typeof conversation>) {
  return render(conversation(...args));
}

beforeEach(() => {
  vi.restoreAllMocks();
  clearSessionCaches();
  sessionDraftStore.clear();
  vi.spyOn(localSessionsApi, "detail").mockResolvedValue({
    session,
    messages: [],
    has_more: false,
  });
  vi.spyOn(localSessionsApi, "subscribeTurn").mockImplementation(() => vi.fn());
});

it("never commits the previous text or images under a newly selected session", async () => {
  const next = { ...session, session_key: "codex:next", native_id: "next" };
  const commits: [string, boolean][] = [];
  const view = (current: LocalSessionSummary) => (
    <Profiler
      id="composer"
      onRender={() => {
        const card = document.querySelector(
          '[data-testid="session-composer-card"]',
        );
        const input = card?.querySelector("textarea");
        if (input)
          commits.push([
            input.value,
            Boolean(card?.querySelector('img[alt="one.png"]')),
          ]);
      }}
    >
      {conversation("session", "codex", current)}
    </Profiler>
  );
  sessionDraftStore.set(session.session_key, {
    draft: "first",
    images: [{ name: "one.png", mime_type: "image/png", data: "YQ==" }],
  });
  sessionDraftStore.set(next.session_key, { draft: "second" });
  const { rerender } = render(view(session));
  await screen.findByAltText("one.png");
  expect(commits).toContainEqual(["first", true]);
  commits.length = 0;
  await act(async () => rerender(view(next)));
  expect(commits.length).toBeGreaterThan(0);
  for (const commit of commits) expect(commit).toEqual(["second", false]);
});

it("selects and sends an image without requiring text when creating a session", async () => {
  const send = vi.spyOn(localSessionsApi, "create").mockResolvedValue({
    session,
    session_key: session.session_key,
    turn_id: "1",
  });
  open();
  fireEvent.change(screen.getByTestId("session-image-input"), {
    target: { files: [new File(["png"], "shot.png", { type: "image/png" })] },
  });
  await screen.findByAltText("shot.png");
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        images: [{ name: "shot.png", mime_type: "image/png", data: "cG5n" }],
      }),
    ),
  );
  await waitFor(() =>
    expect(screen.queryByAltText("shot.png")).not.toBeInTheDocument(),
  );
});

it("previews pasted screenshots during a native turn without sending them", async () => {
  const running = { ...session, is_turn_active: true };
  vi.mocked(localSessionsApi.detail).mockResolvedValue({
    session: running,
    messages: [],
    has_more: false,
  });
  const send = vi.spyOn(localSessionsApi, "send");
  open("session", "codex", running);
  const image = new File(["png"], "next.png", { type: "image/png" });
  const input = screen.getByRole("textbox");
  fireEvent.paste(input, {
    clipboardData: {
      files: [image],
      items: [{ kind: "file", type: image.type, getAsFile: () => image }],
    },
  });
  await screen.findByAltText("next.png");
  expect(screen.getByTestId("session-image-input")).toBeEnabled();
  expect(screen.getByTestId("local-session-send-btn")).toBeDisabled();
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
  expect(send).not.toHaveBeenCalled();
});

it("previews clipboard files without item metadata and leaves text paste alone", async () => {
  open();
  const input = screen.getByRole("textbox");
  expect(
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        items: [{ kind: "string", type: "text/plain" }],
      },
    }),
  ).toBe(true);
  const image = new File(["png"], "clip.png", { type: "image/png" });
  fireEvent.paste(input, { clipboardData: { files: [image], items: [] } });
  await screen.findByAltText("clip.png");
});

it("keeps screenshots in the same Antigravity session across text-only history refreshes", async () => {
  const current = {
    ...session,
    provider: "antigravity" as const,
    session_key: "antigravity:images",
  };
  const detail = vi.mocked(localSessionsApi.detail);
  detail.mockResolvedValue({ session: current, messages: [], has_more: false });
  const create = vi.spyOn(localSessionsApi, "create");
  const send = vi.spyOn(localSessionsApi, "send").mockResolvedValue({
    session: current,
    session_key: current.session_key,
    turn_id: "2",
  });
  open("session", "antigravity", current);
  const file = new File(["png"], "clip.png", { type: "image/png" });
  fireEvent.paste(screen.getByRole("textbox"), {
    clipboardData: { files: [file] },
  });
  await screen.findByAltText("clip.png");
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() =>
    expect(localSessionsApi.subscribeTurn).toHaveBeenCalled(),
  );
  expect(create).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ session_key: current.session_key, prompt: "" }),
  );
  cleanup();
  open("session", "antigravity", current);
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(2));
  expect(screen.getByAltText("clip.png")).toBeVisible();
  cleanup();
  const message = {
    role: "user" as const,
    message_id: "0",
    content: "[image]",
    thinking: "",
    tool_summary: "",
    model: "",
    created_at: null,
  };
  detail.mockResolvedValue({
    session: current,
    messages: [
      message,
      { ...message, role: "assistant", message_id: "1", content: "received" },
    ],
    has_more: false,
  });
  open("session", "antigravity", current);
  await screen.findByText("received");
  expect(screen.getAllByAltText("clip.png")).toHaveLength(1);
  const next = new File(["png"], "next.png", { type: "image/png" });
  fireEvent.paste(screen.getByRole("textbox"), {
    clipboardData: { files: [next] },
  });
  await screen.findByAltText("next.png");
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  cleanup();
  open("session", "antigravity", current);
  await screen.findByText("received");
  expect(screen.getAllByAltText("clip.png")).toHaveLength(1);
  expect(screen.getAllByAltText("next.png")).toHaveLength(1);
});

it("pastes images into an existing session and preserves them after a failed send", async () => {
  const send = vi
    .spyOn(localSessionsApi, "send")
    .mockRejectedValue(new Error("offline"));
  open("session");
  const image = new File(["png"], "paste.png", { type: "image/png" });
  fireEvent.paste(screen.getByRole("textbox"), {
    clipboardData: {
      items: [{ kind: "file", type: "image/png", getAsFile: () => image }],
    },
  });
  await screen.findByAltText("paste.png");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Read this image" },
  });
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        images: [expect.objectContaining({ name: "paste.png" })],
      }),
    ),
  );
  expect(screen.getByAltText("paste.png")).toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("Read this image");
});

it("sends uploaded images and text once to the new Oteam thread, reusing creation after upload failure", async () => {
  const send = vi.spyOn(chatStore, "sendTurn").mockResolvedValue(undefined);
  const append = vi
    .spyOn(chatStore, "appendUserMessage")
    .mockImplementation(() => {});
  const created = {
    ...session,
    provider: "oteam" as const,
    agent_id: "worker",
    thread_id: "thread",
    session_key: "oteam:worker:thread",
  };
  const create = vi.spyOn(localSessionsApi, "create").mockResolvedValue({
    session: created,
    session_key: created.session_key,
    turn_id: "",
  });
  const uploadFile = vi
    .spyOn(upload, "uploadFile")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({
      path: "inbound/shot.png",
      workspace_path: "inbound/shot.png",
      filename: "shot.png",
      media_type: "image/png",
      url: "/api/photo",
      access_url: "/api/photo",
    });
  open("new", "oteam");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Check screenshot" },
  });
  fireEvent.change(screen.getByTestId("session-image-input"), {
    target: { files: [new File(["png"], "shot.png", { type: "image/png" })] },
  });
  await screen.findByAltText("shot.png");
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByTestId("local-session-send-btn")).not.toBeDisabled(),
  );
  expect(screen.getByAltText("shot.png")).toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.queryByAltText("shot.png")).not.toBeInTheDocument(),
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledOnce();
  const args = send.mock.calls[0];
  expect(args.slice(0, 3)).toEqual(["thread", "Check screenshot", "worker"]);
  expect(args[7]).toBe("thread");
  expect(append).toHaveBeenCalledExactlyOnceWith(
    "thread",
    expect.objectContaining({
      id: args[15],
      content: "Check screenshot",
      attachments: args[4],
    }),
  );
  expect(args[4]).toEqual([
    expect.objectContaining({
      filename: "shot.png",
      workspacePath: "inbound/shot.png",
    }),
  ]);
});

it.each(["第一条消息", ""])(
  "starts an Oteam session with prompt %j and sends only nonempty turns",
  async (prompt) => {
    const send = vi.spyOn(chatStore, "sendTurn").mockResolvedValue(undefined);
    const append = vi
      .spyOn(chatStore, "appendUserMessage")
      .mockImplementation(() => {});
    const key = "oteam:agent:tid";
    const create = vi.spyOn(localSessionsApi, "create").mockResolvedValue({
      session: {
        ...session,
        provider: "oteam",
        agent_id: "agent",
        thread_id: "tid",
        session_key: key,
      },
      session_key: key,
      turn_id: "",
    });
    open("new", "oteam");
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: prompt },
    });
    fireEvent.click(screen.getByTestId("local-session-send-btn"));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId("local-session-send-btn")).not.toBeDisabled(),
    );
    expect(append).toHaveBeenCalledTimes(prompt ? 1 : 0);
    expect(send).toHaveBeenCalledTimes(prompt ? 1 : 0);
    if (prompt)
      expect(send.mock.calls[0].slice(0, 3)).toEqual(["tid", prompt, "agent"]);
  },
);

it("removes a selected image and rejects non-image files", async () => {
  open();
  const input = screen.getByTestId("session-image-input");
  fireEvent.change(input, {
    target: { files: [new File(["png"], "remove.png", { type: "image/png" })] },
  });
  await screen.findByAltText("remove.png");
  fireEvent.click(screen.getByRole("button", { name: "remove.png" }));
  expect(screen.queryByAltText("remove.png")).not.toBeInTheDocument();
  expect(screen.getByTestId("local-session-send-btn")).toBeDisabled();
  fireEvent.change(input, {
    target: {
      files: [new File(["bad"], "bad.svg", { type: "image/svg+xml" })],
    },
  });
  await waitFor(() =>
    expect(screen.queryByAltText("bad.svg")).not.toBeInTheDocument(),
  );
  expect(screen.getByTestId("local-session-send-btn")).toBeDisabled();
});

it("renders persisted inline images after reopening the conversation without optimistic state", async () => {
  const uri =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";
  vi.mocked(localSessionsApi.detail).mockResolvedValue({
    session,
    messages: [
      {
        message_id: "persisted",
        role: "user",
        content: `Describe\n\n![image](${uri})`,
        thinking: "",
        tool_summary: "",
        model: "",
        created_at: null,
      },
    ],
    has_more: false,
  });
  for (let i = 0; i < 2; i++) {
    clearSessionCaches();
    open("session");
    expect(await screen.findByAltText("image")).toHaveAttribute("src", uri);
    cleanup();
  }
});

it.each([
  ["", "", true],
  ["", "[image]", true],
  [" describe ", "describe", true],
  ["describe", "", false],
  ["describe", "[image]", false],
  ["describe", "different", false],
] as const)(
  "matches cached Antigravity images for %j replayed as %j",
  (sent, replay, expected) => {
    const user = {
      role: "user" as const,
      message_id: "u1",
      content: "First",
      thinking: "",
      tool_summary: "",
      model: "",
      created_at: null,
    };
    const assistant = {
      ...user,
      role: "assistant" as const,
      message_id: "a1",
      provider: "codex" as const,
    };
    const images = [{ name: "test.png", mime_type: "image/png", data: "eA==" }];
    rememberAcceptedTurn(
      {
        session: { ...session, provider: "antigravity" },
        messages: [user, assistant],
        has_more: false,
      },
      { ...user, message_id: "optimistic", content: sent, images },
    );
    const detail = restoreSessionHistory(session.session_key, {
      session,
      has_more: false,
      messages: [
        user,
        assistant,
        { ...user, message_id: "u2", provider: "antigravity", content: replay },
        { ...user, message_id: "u3", provider: "codex", content: replay },
      ],
    });
    expect(detail.messages[2].images).toEqual(expected ? images : undefined);
    expect(detail.messages[3].images).toBeUndefined();
  },
);
