import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { controlledGoalsApi } from "../../../api/modules/octopBot/controlledGoals";
import { desktopApi, devicesApi } from "../../../api/modules/remote/desktop";
import WorkspaceMoreMenu from "../../../layouts/WorkspaceMoreMenu";
import RemotePage from "../../Remote";
import { ChatToolDockProvider } from "../ChatToolDockContext";
import { resolveTaskDeliverables } from "../utils/miraTaskHelpers";
import { HandoffConversation } from "./HandoffConversation";
import { HandoffDeliverablesBar } from "./HandoffDeliverablesBar";
import { MiraRightUtilityRail } from "./MiraRightUtilityRail";
import { TaskPanel } from "./TaskPanel";

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    id: 1,
    username: "qingyu",
    display_name: "qing yu",
  }),
}));
vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({
    agents: [{ agent_id: "eng", name: "工程专家", state: "running" }],
  }),
}));
vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

const baseTask: LinkedTaskMessage = {
  link_id: 1,
  group_id: "goal-run-1",
  source_kind: "chat_thread",
  source_id: "thr-1",
  agent_id: "chief",
  title: "跨仓库联调开发",
  request_text: "扩展数据库凭据类型",
  workspace_id: "ws-1",
  project_id: "default",
  status: "running",
  generation: 1,
  requirements_version: 1,
  decider_id: 1,
  revoked: false,
  run_id: "run-1",
  can_stop: true,
  personal_chat: true,
  strategy: "single",
  workspace_name: "ai-team",
  workspace_mounts: [
    {
      workspace_id: "ws-1",
      name: "ai-team",
      mode: "write",
      merged_count: 0,
    },
    {
      workspace_id: "ws-2",
      name: "plugin-ego-lite",
      mode: "read",
      merged_count: 0,
    },
  ],
  selected_expert_ids: ["eng"],
  selected_experts: ["工程专家"],
  execution_steps: [
    {
      node: "draft-0",
      agent: "eng",
      expert_name: "工程专家",
      status: "running",
      runner: "direct",
      model: "gpt",
    },
  ],
  pending: [],
  created_at: 1765580000,
};

describe("Deliverables, Execution Control, and Phone Sync boundaries", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("never treats mounted workspaces with zero merged changes as deliverables", () => {
    const summary = resolveTaskDeliverables(baseTask);
    expect(summary.hasDeliverables).toBe(false);
    expect(summary.mergedCount).toBe(0);
    expect(summary.deliveryText).toBe("");

    const { container } = render(
      <HandoffDeliverablesBar
        deliverables={summary}
        deliverableKey="k1"
        round={1}
        onOpenFullDelivery={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();

    render(
      <MiraRightUtilityRail
        tasks={[baseTask]}
        selectedGroupId={baseTask.group_id}
        onSelectTask={vi.fn()}
        onOpenDetail={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("产物")).toBeDisabled();
  });

  it("renders deliverables bar only for real outputs and opens pure deliverable view without fallback", () => {
    const completedTask: LinkedTaskMessage = {
      ...baseTask,
      status: "completed",
      can_stop: false,
      result_excerpt: "已完成数据库凭据改造并补齐单测",
      workspace_mounts: [
        {
          workspace_id: "ws-1",
          name: "ai-team",
          mode: "write",
          merged_count: 3,
        },
      ],
    };
    const summary = resolveTaskDeliverables(completedTask);
    expect(summary.hasDeliverables).toBe(true);
    expect(summary.mergedCount).toBe(3);

    const openFull = vi.fn();
    render(
      <HandoffDeliverablesBar
        deliverables={summary}
        deliverableKey="k2"
        round={1}
        onOpenFullDelivery={openFull}
      />,
    );
    const toggle = screen.getByRole("button", { name: /产物/ });
    expect(toggle).toHaveTextContent(/已合并 3 个文件/);
    expect(toggle).not.toHaveTextContent("交付摘要 1");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: /查看完整交付/ }));
    expect(openFull).toHaveBeenCalledOnce();
  });

  it("shows explicit empty state in pure deliverable TaskPanel instead of falling back to progress", () => {
    render(
      <MemoryRouter>
        <TaskPanel
          groupId={baseTask.group_id}
          task={baseTask}
          showResult
          deliverableOnly
          overview={null}
          loading={false}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("交付产物")).toBeVisible();
    expect(screen.getByText("当前任务尚未生成交付物")).toBeVisible();
    expect(screen.queryByText("执行进度")).not.toBeInTheDocument();
  });

  it("exposes quick stop in HandoffConversation header and routes More menu to governance mode", async () => {
    const stopSpy = vi
      .spyOn(desktopApi, "command")
      .mockResolvedValue({ command_id: "c1" } as never);
    const openDetail = vi.fn();
    const refreshLinks = vi.fn().mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <HandoffConversation
          expert="eng"
          conversation={{
            root: baseTask,
            latest: baseTask,
            rounds: [baseTask],
          }}
          expanded={false}
          onClose={vi.fn()}
          onExpand={vi.fn()}
          openDetail={openDetail}
          refreshLinks={refreshLinks}
          rememberLinkedTask={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("handoff-deliverables-bar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "叫停" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认叫停" }));
    await waitFor(() =>
      expect(stopSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "stop",
          target_id: baseTask.group_id,
          run_id: baseTask.run_id,
        }),
      ),
    );
    expect(refreshLinks).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "handoffPane.more" }));
    fireEvent.click(await screen.findByText("任务控制与授权"));
    expect(openDetail).toHaveBeenCalledWith(
      baseTask.group_id,
      "draft-0",
      false,
      true,
    );
  });

  it("unifies desktop /remote into phone pairing view and avoids duplicate More menu entries", async () => {
    vi.spyOn(devicesApi, "cloud").mockResolvedValue({
      available: true,
      enabled: true,
      online: true,
    });
    vi.spyOn(devicesApi, "list").mockResolvedValue({ devices: [] });
    vi.spyOn(devicesApi, "targets").mockResolvedValue({ items: [] });

    render(
      <MemoryRouter>
        <RemotePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("remote.title")).toBeVisible();
    expect(screen.getByText("remote.connectPhone")).toBeVisible();
    expect(screen.getByText("remote.phoneSyncNotice")).toBeVisible();
    expect(screen.queryByText("remote.newGoal")).toBeNull();

    const navigate = vi.fn();
    render(
      <WorkspaceMoreMenu
        sections={[
          {
            items: [
              { key: "chat", labelKey: "nav.chat", path: "/chat", icon: null },
            ],
          },
          {
            id: "settings",
            items: [
              {
                key: "phone-settings",
                labelKey: "remote.phoneSettings",
                path: "/settings/phone",
                icon: null,
              },
            ],
          },
        ]}
        excludeKeys={["chat"]}
        selectedKey="chat"
        onNavigate={navigate}
        onCustomize={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "common.more" }));
    expect(
      screen.getByRole("menuitem", { name: "remote.phoneSettings" }),
    ).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "remote.title" })).toBeNull();
  });

  it("keeps TaskPanel anchored on the far right and never overrides to the left", () => {
    const css = readFileSync(
      resolve(__dirname, "TaskPanel.module.less"),
      "utf8",
    );
    expect(css).toContain("inset-inline-end: 0");
    expect(css).not.toContain("inset-inline: 0 auto");
    expect(css).not.toContain("data-expert-task");
  });

  it("opens expert session in far-right dock tab from HandoffConversation without leaving main chat", async () => {
    const openExpertTab = vi.fn();
    const taskWithThread: LinkedTaskMessage = {
      ...baseTask,
      execution_steps: [
        {
          node: "draft-0",
          agent: "eng",
          expert_name: "工程专家",
          session_id: "thr_expert_9",
          status: "completed",
          runner: "direct",
          model: "gpt",
        },
      ],
    };
    render(
      <MemoryRouter>
        <ChatToolDockProvider
          dockOpen={false}
          openTabs={[]}
          activeTabId={null}
          openExpertTab={openExpertTab}
          expertTasks={[taskWithThread]}
          openToolUiPanel={vi.fn()}
          closeToolUiPanel={vi.fn()}
          focusToolUiPanel={vi.fn()}
        >
          <HandoffConversation
            expert="eng"
            conversation={{
              root: taskWithThread,
              latest: taskWithThread,
              rounds: [taskWithThread],
            }}
            expanded={false}
            onClose={vi.fn()}
            onExpand={vi.fn()}
            openDetail={vi.fn()}
            refreshLinks={vi.fn().mockResolvedValue(undefined)}
            rememberLinkedTask={vi.fn()}
          />
        </ChatToolDockProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "handoffPane.more" }));
    fireEvent.click(await screen.findByText("handoffPane.openExpert"));
    expect(openExpertTab).toHaveBeenCalledWith({
      agentId: "eng",
      linkId: taskWithThread.link_id,
      node: "draft-0",
      sessionId: "thr_expert_9",
      name: "工程专家",
    });
  });

  it("renders human-centered failure diagnosis on the far right with root cause first, prefill retry, and far-right expert session", async () => {
    vi.spyOn(controlledGoalsApi, "read").mockResolvedValue({
      group_id: baseTask.group_id,
      workspace_id: "ws-1",
      team_id: null,
      project_id: "default",
      owner_id: 1,
      name: "跨仓库联调开发",
      revoked: false,
      plan: {
        personal_chat: true,
        strategy: "single",
        workspace_grant: { name: "ai-team" },
        decider: 1,
        agents: ["eng"],
        visibility: "private",
        intent: {
          goal: "很长的原始任务要求正文",
          mode: "auto",
          visibility: "private",
          agents: [],
          prototype_first: false,
          decision: "",
          independent_review: false,
          allow_delegate: false,
          independent_inputs: false,
          action_budget: 16,
          source_ids: [],
        },
        nodes: [],
      },
    });
    const openExpertTab = vi.fn();
    const onPrefillRetry = vi.fn();
    const onClose = vi.fn();
    const failedTask: LinkedTaskMessage = {
      ...baseTask,
      status: "failed",
      can_stop: false,
      request_text: "在现有 Oteam 页面授权基础上扩展数据库凭据类型",
      execution_steps: [
        {
          node: "draft-0",
          agent: "eng",
          expert_name: "工程专家",
          session_id: "thr_fail_1",
          status: "failed",
          runner: "codex",
          model: "gpt-6.3-astra",
          effort: "high",
          error: "external_timeout",
        },
      ],
    };
    render(
      <MemoryRouter>
        <ChatToolDockProvider
          dockOpen={false}
          openTabs={[]}
          activeTabId={null}
          openExpertTab={openExpertTab}
          expertTasks={[failedTask]}
          openToolUiPanel={vi.fn()}
          closeToolUiPanel={vi.fn()}
          focusToolUiPanel={vi.fn()}
        >
          <TaskPanel
            groupId={failedTask.group_id}
            task={failedTask}
            focusStepId="draft-0"
            failureDiagnosis
            onPrefillRetry={onPrefillRetry}
            overview={null}
            loading={false}
            onClose={onClose}
          />
        </ChatToolDockProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("task-failure-diagnosis")).toBeVisible();
    expect(screen.getByText("失败诊断")).toBeVisible();
    expect(
      screen.getAllByText(/等待外接智能体响应超时/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/原工作区文件未被改动/)).toBeVisible();

    const fold = screen.getByText("原任务要求与挂载工作区").closest("details")!;
    expect(fold).not.toHaveAttribute("open");

    fireEvent.click(
      screen.getByRole("button", { name: /在最右侧打开专家会话排查/ }),
    );
    expect(openExpertTab).toHaveBeenCalledWith({
      agentId: "eng",
      linkId: failedTask.link_id,
      node: "draft-0",
      sessionId: "thr_fail_1",
      name: "工程专家",
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /带原要求重新派发/ }));
    expect(onPrefillRetry).toHaveBeenCalledWith(
      "在现有 Oteam 页面授权基础上扩展数据库凭据类型",
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
