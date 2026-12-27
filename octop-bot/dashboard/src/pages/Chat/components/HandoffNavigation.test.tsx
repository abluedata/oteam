import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { handoffMessageId } from "../utils/taskConversations";
import { HandoffSelection } from "./HandoffSelection";
import { MiraBubbleHoverActions } from "./MiraChromeControls";
import { MiraRightUtilityRail } from "./MiraRightUtilityRail";

function task(id: string, source: string): LinkedTaskMessage {
  return {
    link_id: 1,
    group_id: id,
    source_kind: "chat_thread",
    source_id: "thread",
    source_message_id: source,
    agent_id: "chief",
    title: "工作" + id,
    workspace_id: "",
    project_id: "",
    status: "completed",
    generation: 1,
    requirements_version: 2,
    decider_id: 1,
    revoked: false,
    run_id: "run-" + id,
    can_stop: false,
    pending: [],
    created_at: 1,
    personal_chat: true,
    selected_expert_ids: ["expert-" + id],
    selected_experts: ["专家" + id],
    result_excerpt: "完成" + id,
  };
}

const first = task("old", "yesterday");
const current = task("target", "question");
const open = "在右侧打开完整对话";

function actions(id: string, items = [first, current], role = "assistant") {
  const select = vi.fn(),
    detail = vi.fn();
  render(
    <HandoffSelection.Provider value={select}>
      <MiraBubbleHoverActions
        meta={{ id, role, content: "示例" }}
        getTasks={() => items}
        onQuote={vi.fn()}
        onOpenDetail={detail}
      />
    </HandoffSelection.Provider>,
  );
  return { select, detail };
}

it.each([
  ["question", "user"],
  [handoffMessageId(current), "assistant"],
])("opens the exact round from %s", (id, role) => {
  const { select } = actions(id, undefined, role);
  fireEvent.click(screen.getByLabelText(open));
  expect(select).toHaveBeenCalledWith("target", "expert-target");
});

it.each(["unrelated", "handoff:run-target:1:1", handoffMessageId(first)])(
  "never picks another task for unavailable %s",
  (id) => {
    const { select, detail } = actions(id, [
      { ...first, revoked: true },
      current,
    ]);
    const entry = screen.queryByLabelText(open);
    if (entry) {
      fireEvent.click(entry);
      expect(entry).toBeDisabled();
    }
    expect(select).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
  },
);

it("lets the user choose the intended job for a split request", async () => {
  const { select } = actions(
    "question",
    [first, current, task("second", "question")],
    "user",
  );
  fireEvent.click(screen.getByLabelText(open));
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText("工作second"));
  expect(select).toHaveBeenCalledWith("second", "expert-second");
});

it("opens results for the selected job even if there are other files", () => {
  const onOpenDetail = vi.fn(),
    onSelectTask = vi.fn(),
    onOpenFiles = vi.fn();
  render(
    <MiraRightUtilityRail
      tasks={[first, current]}
      selectedGroupId="target"
      onOpenDetail={onOpenDetail}
      onSelectTask={onSelectTask}
      launchers={{ modifiedCount: 2, onOpenFiles }}
    />,
  );
  fireEvent.click(screen.getByLabelText("产物"));
  expect(onOpenDetail).toHaveBeenCalledWith("target", undefined, true);
  expect(onOpenFiles).not.toHaveBeenCalled();
  expect(onSelectTask).not.toHaveBeenCalled();
});

it("has no first-row fallback when no task is selected", () => {
  const select = vi.fn(),
    detail = vi.fn(),
    files = vi.fn();
  const props = {
    tasks: [first, current],
    onOpenDetail: detail,
    onSelectTask: select,
  };
  const { rerender } = render(<MiraRightUtilityRail {...props} />);
  fireEvent.click(screen.getByLabelText("产物"));
  expect(select).not.toHaveBeenCalled();
  expect(detail).not.toHaveBeenCalled();
  expect(screen.getByLabelText("产物")).toBeDisabled();
  rerender(
    <MiraRightUtilityRail
      {...props}
      launchers={{ modifiedCount: 1, onOpenFiles: files }}
    />,
  );
  fireEvent.click(screen.getByLabelText("产物"));
  expect(files).toHaveBeenCalledTimes(1);
});

it("does not offer another job's files while the selection is awaiting an answer or revoked", () => {
  const detail = vi.fn(),
    files = vi.fn();
  const props = {
    selectedGroupId: "target",
    onOpenDetail: detail,
    onSelectTask: vi.fn(),
    launchers: { modifiedCount: 2, onOpenFiles: files },
  };
  const { rerender } = render(
    <MiraRightUtilityRail
      {...props}
      tasks={[
        first,
        {
          ...current,
          status: "waiting",
          question_text: "选哪个",
          result_excerpt: null,
        },
      ]}
    />,
  );
  expect(screen.getByLabelText("产物")).toBeDisabled();
  rerender(
    <MiraRightUtilityRail
      {...props}
      tasks={[first, { ...current, revoked: true }]}
    />,
  );
  expect(screen.getByLabelText("产物")).toBeDisabled();
  expect(detail).not.toHaveBeenCalled();
  expect(files).not.toHaveBeenCalled();
});
