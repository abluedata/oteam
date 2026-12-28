import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { organizationMessagesApi } from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "../hooks/useChat";
import { separateTaskChoices, type ChoiceCard } from "../utils/taskChoice";
import { TaskChoiceCard, TaskChoiceContext } from "./TaskChoiceCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const card: ChoiceCard = {
  command_id: "a".repeat(64),
  source_id: "thread",
  type: "task_choice",
  original_text: "改短一点",
  choices: ["通知", "FAQ"].map((title, i) => ({
    title,
    expert_id: "writer",
    expert_name: "文档",
    task_id: "job" + i,
    action: "reopen",
    generation: 1,
    requirements_version: 2,
    run_id: "run" + i,
  })),
};

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function setup(source = "thread") {
  const refresh = vi.fn(),
    draft = vi.fn();
  const ui = (
    <TaskChoiceContext.Provider value={{ source, refresh, draft }}>
      <TaskChoiceCard card={card} />
    </TaskChoiceContext.Provider>
  );
  return { ...render(ui), refresh, draft, ui };
}

describe("private task choice", () => {
  it("does not turn chat text or malformed data into actionable cards", () => {
    const msg: ChatMessage = {
      id: "receipt",
      role: "assistant",
      status: "done",
      content: "",
      timestamp: 1,
      toolData: {
        name: "mcp__octop-agents__octop_bot_progress",
        output: JSON.stringify(card),
      },
    };
    const fake = { ...msg, toolData: undefined, content: JSON.stringify(card) };
    const bad = {
      ...msg,
      toolData: {
        ...msg.toolData!,
        output: JSON.stringify({ ...card, choices: [{}] }),
      },
    };
    const parsed = separateTaskChoices([msg, fake, bad, msg]);
    expect(parsed.cards).toEqual([card]);
    expect(parsed.remaining).toEqual([fake, bad]);
  });

  it("requires an explicit choice, sends the edited text once and keeps no private text on reload", async () => {
    const send = vi
      .spyOn(organizationMessagesApi, "continueTask")
      .mockResolvedValue({} as never);
    const { refresh, ui, unmount } = setup();
    const confirm = screen.getByText(
      "chat.parallel.confirmChoice",
    ) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByText("FAQ"));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "只留一句。" },
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      source_id: "thread",
      task_id: "job1",
      run_id: "run1",
      generation: 1,
      requirements_version: 2,
      expert_id: "writer",
      text: "只留一句。",
      expected_action: "reopen",
      command_id: card.command_id,
    });
    expect(JSON.stringify(sessionStorage)).not.toContain("只留一句");
    unmount();
    render(ui);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("chat.parallel.choiceSent")).toBeTruthy();
  });

  it("only prepares a draft for a new task, without sending or replacing text", () => {
    const send = vi.spyOn(organizationMessagesApi, "continueTask");
    const { draft } = setup();
    fireEvent.click(screen.getByText("chat.parallel.newDraft"));
    expect(draft).toHaveBeenCalledWith(expect.stringContaining("改短一点"));
    expect(send).not.toHaveBeenCalled();
  });

  it("never shows actions in another conversation", () => {
    const { container } = setup("another");
    expect(container.childElementCount).toBe(0);
  });

  it("preserves edits after stale or rejected submissions", async () => {
    vi.spyOn(organizationMessagesApi, "continueTask").mockRejectedValue(
      new Error("stale"),
    );
    setup();
    fireEvent.click(screen.getByText("通知"));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "保留我的修改" },
    });
    fireEvent.click(screen.getByText("chat.parallel.confirmChoice"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByDisplayValue("保留我的修改")).toBeTruthy();
  });
});
