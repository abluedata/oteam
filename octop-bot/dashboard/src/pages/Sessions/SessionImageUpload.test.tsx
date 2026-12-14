import {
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
import {
  consumePendingPrefillAttachments,
  consumePendingPrefillText,
} from "../Chat/hooks/chatStore";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { sessionDraftStore } from "./NewSessionHero";
import { clearSessionCaches } from "./sessionCaches";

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

function open(
  mode: "new" | "session" = "new",
  provider: "codex" | "oteam" = "codex",
) {
  return render(
    <MemoryRouter>
      <ExternalSessionConversation
        mode={mode}
        session={mode === "session" ? session : null}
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
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  sessionDraftStore.clear();
  vi.spyOn(localSessionsApi, "detail").mockResolvedValue({
    session,
    messages: [],
    has_more: false,
  });
  vi.spyOn(localSessionsApi, "subscribeTurn").mockImplementation(() => vi.fn());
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

it("restores uploaded images and text in a new Oteam conversation, reusing creation after upload failure", async () => {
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
  fireEvent.click(screen.getByTestId("local-session-send-btn"));
  await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.queryByAltText("shot.png")).not.toBeInTheDocument(),
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(consumePendingPrefillText()).toBe("Check screenshot");
  expect(consumePendingPrefillAttachments()).toEqual([
    expect.objectContaining({
      filename: "shot.png",
      workspacePath: "inbound/shot.png",
    }),
  ]);
});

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
