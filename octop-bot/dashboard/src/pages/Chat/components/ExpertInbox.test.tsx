import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { taskConversations } from "../utils/taskConversations";
import { HandoffSelection } from "./HandoffSelection";
import { ExpertInbox } from "./ExpertInbox";

vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));

const original: LinkedTaskMessage = {
  link_id: 1,
  group_id: "group-original",
  title: "核验首页布局",
  source_id: "thread-o",
  source_kind: "chat_thread",
  agent_id: "chief",
  status: "completed",
  run_id: "run-1",
  generation: 1,
  requirements_version: 1,
  personal_chat: true,
  pending: [],
  created_at: 1735731000,
  workspace_id: "",
  project_id: "p",
  decider_id: 6,
  revoked: false,
  can_stop: false,
  selected_expert_ids: ["dev"],
  result_excerpt: "首次检查通过",
};
const latest = {
  ...original,
  title: "另看窄屏",
  parent_task_id: original.group_id,
  group_id: "group-latest",
  link_id: 2,
  created_at: 1735731500,
  result_excerpt: "窄屏按钮已对齐",
};
const other = {
  ...original,
  link_id: 3,
  group_id: "g3",
  title: "部署前检查",
  result_excerpt: null,
  status: "waiting",
  question_text: "确定发布范围了吗？",
  execution_steps: [
    {
      agent: "dev",
      expert_name: "工程专家",
      node: "one",
      runner: "direct" as const,
      model: "",
      status: "waiting",
      assignment: "检查开发版",
    },
    {
      agent: "other",
      expert_name: "其他专家",
      node: "two",
      runner: "direct" as const,
      model: "",
      status: "waiting",
      assignment: "仅其他人可见",
    },
  ],
};
function fixture() {
  return {
    contact: { id: "dev", name: "工程专家", threadId: "thread-direct" },
    groups: taskConversations([original, latest, other], "dev"),
    loading: false,
    error: false,
    onRefresh: vi.fn(),
    onOpenDetail: vi.fn(),
  };
}

describe("expert handoffs inside direct chat", () => {
  it("renders one compact row per topic and opens the latest round through the shared selection", () => {
    const props = fixture();
    const select = vi.fn();
    render(
      <HandoffSelection.Provider value={select}>
        <ExpertInbox {...props} />
      </HandoffSelection.Provider>,
    );
    expect(
      screen.getByRole("button", { name: "收起任务卡片" }),
    ).toHaveTextContent("小 O 移交 · 2");
    expect(screen.queryByText("单独对话")).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(2);
    const topic = screen.getByText(original.title);
    const entry = topic.closest("article")!;
    expect(entry).toHaveTextContent(latest.result_excerpt);
    expect(entry).toHaveTextContent("共 2 轮");
    expect(entry.querySelector("time")).toHaveAttribute(
      "datetime",
      new Date(latest.created_at * 1000).toISOString(),
    );
    expect(screen.getByText(other.question_text)).toBeVisible();
    fireEvent.click(topic);
    expect(select).toHaveBeenCalledWith(latest.group_id, "dev");
    expect(props.onOpenDetail).not.toHaveBeenCalled();
    fireEvent.click(within(entry).getByRole("button", { name: "查看进度" }));
    expect(props.onOpenDetail).toHaveBeenCalledWith(latest.group_id);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("searches across rounds and only the current expert's assignments, with collapsible results", () => {
    const props = fixture();
    render(<ExpertInbox {...props} />);
    const search = screen.getByRole("searchbox", { name: "搜索移交任务" });
    for (const query of [original.result_excerpt, latest.title, "#2"]) {
      fireEvent.change(search, { target: { value: query } });
      expect(screen.getByText(original.title)).toBeVisible();
      expect(screen.queryByText(other.title)).toBeNull();
    }
    fireEvent.change(search, { target: { value: "仅其他人可见" } });
    expect(screen.getByText("没有匹配的移交任务")).toBeVisible();
    fireEvent.change(search, { target: { value: "检查开发版" } });
    fireEvent.click(screen.getByRole("button", { name: "收起任务卡片" }));
    expect(screen.queryByText(other.title)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开任务卡片" }));
    fireEvent.click(screen.getByText(other.title));
    expect(props.onOpenDetail).toHaveBeenCalledWith(other.group_id);
  });

  it("keeps empty, loading and retry states in the header", () => {
    const props = { ...fixture(), groups: [] };
    const view = render(<ExpertInbox {...props} />);
    expect(screen.getByText("暂无任务")).toBeVisible();
    expect(screen.queryByRole("searchbox")).toBeNull();
    view.rerender(<ExpertInbox {...props} loading />);
    expect(screen.getByRole("button", { name: "刷新状态" })).toBeDisabled();
    view.rerender(<ExpertInbox {...props} error />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "暂时无法读取小 O 任务",
    );
    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    expect(props.onRefresh).toHaveBeenCalledOnce();
  });
});
