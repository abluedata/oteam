import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import claude from "../../assets/providers/claude.svg";
import gemini from "../../assets/providers/gemini-color.png";
import antigravity from "../../assets/providers/antigravity.svg";
import { ExternalSessionConversation } from "./ExternalSessionConversation";
import { sessionDraftStore } from "./NewSessionHero";

afterEach(() => {
  sessionDraftStore.clear();
  localStorage.clear();
});

function openComposer() {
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
