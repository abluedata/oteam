import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../hooks/useChat";
import { COLLAPSE_THINKING_TEAM_KEY } from "../hooks/useCollapseThinking";
import styles from "../index.module.less";
import AssistantTurnView from "./AssistantTurnView";
import { TaskChoiceContext } from "./TaskChoiceCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { exists: () => false },
    t: (key: string, opts?: string | { defaultValue?: string }) => {
      if (typeof opts === "string") return opts;
      return opts?.defaultValue ?? key;
    },
  }),
}));

vi.mock("react-router-dom", async (original) => ({
  ...(await original<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}));

vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 18, username: "ada", display_name: "Ada" }),
}));

vi.mock("../../../context/VoiceOutputContext", () => ({
  useVoiceOutputContext: () => ({ speakingId: null, speak: vi.fn() }),
}));

vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({
    activeAgentId: "host",
    activeAgent: {
      agent_id: "host",
      name: "主持团队",
      kind: "team",
      icon_name: "bot",
    },
    agents: [
      {
        agent_id: "host",
        name: "主持团队",
        kind: "team",
        icon_name: "bot",
      },
    ],
  }),
}));

function message(
  extra: Partial<ChatMessage> & Pick<ChatMessage, "id">,
): ChatMessage {
  return {
    role: "assistant",
    content: "",
    status: "done",
    timestamp: 1,
    ...extra,
  };
}

describe("AssistantTurnView approval", () => {
  it("reports a denied file read without presenting internal notes as an answer", () => {
    const denied = message({
      id: "read",
      status: "error",
      toolData: {
        name: "read_file",
        errorCode: "tool_error",
        output: "permission check failed",
      },
    });
    const notes = message({
      id: "reason",
      type: "reasoning",
      content: "Inspecting roles.",
    });
    const { rerender } = render(
      <AssistantTurnView messages={[denied, notes]} isTurnInProgress />,
    );
    expect(screen.queryByText(/工具请求未获授权/)).toBeNull();
    rerender(<AssistantTurnView messages={[denied, notes]} />);
    expect(screen.getByText(/工具请求未获授权/)).toBeVisible();
    expect(screen.queryByText("Inspecting roles.")).toBeNull();
    rerender(<AssistantTurnView messages={[notes]} />);
    expect(screen.getByText(/本轮已结束/)).toBeVisible();
    rerender(
      <AssistantTurnView
        messages={[
          denied,
          notes,
          message({ id: "answer", content: "已有回复" }),
        ]}
      />,
    );
    expect(screen.getByText("已有回复")).toBeVisible();
    expect(screen.queryByText(/未收到最终回复/)).toBeNull();
  });

  it("keeps the answer that arrived before the approval card", () => {
    render(
      <AssistantTurnView
        messages={[
          message({ id: "text", content: "磁盘还剩 8G" }),
          message({
            id: "tool",
            toolData: { name: "execute", arguments: "{}" },
          }),
          message({
            id: "card",
            hitlData: {
              action_requests: [{ name: "execute", args: { command: "df" } }],
              status: "pending",
            },
          }),
        ]}
      />,
    );

    expect(screen.getByText("磁盘还剩 8G")).toBeInTheDocument();
    expect(screen.getByText("Confirm this action")).toBeInTheDocument();
  });

  it("keeps each dispatch proposal on its side of an approval card", () => {
    const proposal = (id: string, title: string) =>
      message({
        id,
        toolData: {
          name: "octop_bot_propose_dispatch",
          output: JSON.stringify({
            type: "dispatch_proposal",
            proposal_id: id,
            title,
            summary: title,
            collaboration: "auto",
            workspaces: [],
            questions: [],
          }),
        },
      });
    const { rerender } = render(
      <AssistantTurnView
        messages={[
          proposal("before", "审批前的派活"),
          message({
            id: "approval",
            hitlData: {
              action_requests: [{ name: "execute", args: { command: "df" } }],
              status: "pending",
            },
          }),
          proposal("after", "审批后的派活"),
        ]}
      />,
    );

    const before = screen.getByTestId("dispatch-proposal-card-before");
    const approval = screen.getByText("Confirm this action");
    const after = screen.getByTestId("dispatch-proposal-card-after");
    expect(before.parentElement).toHaveClass(styles.turnInset);
    expect(after.parentElement).toHaveClass(styles.turnInset);
    expect(before).toHaveTextContent("审批前的派活");
    expect(after).toHaveTextContent("审批后的派活");
    expect(
      before.compareDocumentPosition(approval) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      approval.compareDocumentPosition(after) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // The proposal may arrive before any summary or final answer.
    rerender(<AssistantTurnView messages={[proposal("only", "等待确认")]} />);
    const only = screen.getByTestId("dispatch-proposal-card-only");
    expect(only.parentElement).toHaveClass(styles.turnInset);
  });

  it("keeps host wrap-up below the divider and leaves the decision collapsed", () => {
    render(
      <AssistantTurnView
        messages={[
          message({
            id: "wrap",
            content: "今天就到这里",
            teamWrapup: true,
            speakerAgentId: "host",
            decision: {
              model: "laya",
              empty: false,
              parts: [
                { kind: "result", kept: [{ name: "结果充分", score: 0.91 }] },
              ],
            },
          }),
        ]}
      />,
    );

    const badge = screen.getByText("主持人总结");
    const answer = screen.getByText("今天就到这里");
    expect(
      badge.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText(/决策模型/)).toBeInTheDocument();
    expect(screen.queryByText(/结果充分/)).not.toBeInTheDocument();
  });

  it("does not flash a lone decision row before tools arrive", () => {
    localStorage.setItem(COLLAPSE_THINKING_TEAM_KEY, "true");
    const decision = {
      model: "laya",
      empty: true,
      parts: [],
    };
    const { rerender } = render(
      <AssistantTurnView
        isTurnInProgress
        messages={[
          message({
            id: "pending",
            status: "streaming",
            decision,
          }),
        ]}
      />,
    );
    expect(screen.queryByText(/决策模型/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    rerender(
      <AssistantTurnView
        isTurnInProgress
        messages={[
          message({
            id: "pending",
            status: "done",
            decision,
          }),
          message({
            id: "tool",
            status: "streaming",
            toolData: { name: "execute", arguments: "{}" },
          }),
        ]}
      />,
    );
    const summary = screen.getByRole("button", { name: /正在调用工具/ });
    expect(screen.queryByText(/决策模型/)).not.toBeInTheDocument();
    fireEvent.click(summary);
    expect(screen.getByText(/决策模型/)).toBeInTheDocument();
  });
});

it("uses the actual proposal button instead of a second publishing flow", () => {
  render(
    <AssistantTurnView
      messages={[
        message({
          id: "proposal",
          toolData: {
            name: "octop_bot_propose_dispatch",
            output: JSON.stringify({
              type: "dispatch_proposal",
              proposal_id: "task",
              title: "双人核对",
              summary: "核对",
              collaboration: "team",
              workspaces: [],
              questions: [],
            }),
          },
        }),
        message({ id: "answer", content: "请点击「发布任务」完成确认。" }),
      ]}
    />,
  );
  expect(screen.queryByText(/请点击「发布任务」/)).toBeNull();
  expect(screen.getByText(/请点击「确认派活」/)).toBeVisible();
});

it("stops asking for a click after the actual card is accepted, even on reopening the app", async () => {
  const confirm = vi.fn().mockResolvedValue(true);
  const renderTurn = (id: string, expires_at = 4000000000) =>
    render(
      <AssistantTurnView
        onConfirmDispatchProposal={confirm}
        messages={[
          message({
            id: "team",
            toolData: {
              name: "octop_bot_propose_dispatch",
              output: JSON.stringify({
                type: "dispatch_proposal",
                proposal_id: id,
                title: "同名任务",
                summary: "核对",
                version: 3,
                expires_at,
                action: "create",
                original_text: "两人核对",
                collaboration: "team",
                workspaces: [],
                questions: [],
              }),
            },
          }),
          message({
            id: "answer",
            content:
              "草案已生成，请点击卡片上的「确认派活」，由两位专家共同完成。原话「请点击发布任务」保留。",
          }),
        ]}
      />,
    );
  const first = renderTurn("team-id");
  expect(screen.getByText(/请点击卡片上的/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "确认派活" }));
  await waitFor(() => expect(screen.queryByText(/请点击卡片上的/)).toBeNull());
  expect(
    screen.getByText(/由两位专家共同完成。原话「请点击发布任务」保留/),
  ).toBeVisible();
  first.unmount();
  sessionStorage.clear();
  const next = renderTurn("team-id", 1);
  expect(screen.getByText("已受理")).toBeVisible();
  expect(screen.queryByText(/请点击卡片上的|草案已失效/)).toBeNull();
  next.unmount();
  const replaced = renderTurn("team-replacement");
  expect(screen.getByRole("button", { name: "确认派活" })).toBeEnabled();
  expect(screen.getByText(/请点击卡片上的/)).toBeVisible();
  replaced.unmount();
  renderTurn("team-expired", 1);
  expect(screen.getByText(/草案已失效，请重新生成/)).toBeVisible();
  expect(screen.queryByText(/请点击卡片上的/)).toBeNull();
  expect(confirm).toHaveBeenCalledTimes(1);
  localStorage.clear();
});

it("withdraws a draft in its original chat and removes the pending click instruction", async () => {
  const { organizationMessagesApi } = await import(
    "../../../api/modules/organizationMessages"
  );
  const ref = { proposal_id: "withdraw-source", version: 4 };
  const draft = { ...ref, instruction: "核对需求", questions: [], experts: [] };
  const inspect = vi
    .spyOn(organizationMessagesApi, "reviewProposal")
    .mockResolvedValueOnce({ ...draft, state: "pending" })
    .mockResolvedValueOnce({ ...draft, state: "stopped" });
  const confirm = vi.fn();
  try {
    render(
      <AssistantTurnView
        dispatchSourceId="my-chief-thread"
        onConfirmDispatchProposal={confirm}
        messages={[
          message({
            id: "proposal",
            toolData: {
              name: "octop_bot_propose_dispatch",
              output: JSON.stringify({
                ...ref,
                type: "dispatch_proposal",
                title: "核对需求",
                summary: "逐一核对",
                expires_at: 4000000000,
                action: "create",
                original_text: "核对需求",
                workspaces: [],
                questions: [],
              }),
            },
          }),
          message({ id: "answer", content: "请点击「确认派活」完成确认。" }),
        ]}
      />,
    );
    const stop = screen.getByRole("button", { name: "先不执行" });
    await waitFor(() => expect(stop).toBeEnabled());
    expect(screen.getByText(/请点击「确认派活」/)).toBeVisible();
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.queryByText(/请点击「确认派活」/)).toBeNull(),
    );
    expect(inspect).toHaveBeenLastCalledWith({
      ...ref,
      source_id: "my-chief-thread",
      action: "stop",
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByText(/已受理/)).toBeNull();
  } finally {
    inspect.mockRestore();
  }
});

describe("AssistantTurnView standalone card avatars", () => {
  const proposalMsg = (id: string) =>
    message({
      id,
      toolData: {
        name: "octop_bot_propose_dispatch",
        output: JSON.stringify({
          type: "dispatch_proposal",
          proposal_id: id,
          title: "派活草案",
          summary: "摘要",
          collaboration: "auto",
          workspaces: [],
          questions: [],
        }),
      },
    });

  const choiceMsg = (sourceId = "thread-1") =>
    message({
      id: "choice-1",
      toolData: {
        name: "mcp__octop-agents__octop_bot_progress",
        output: JSON.stringify({
          type: "task_choice",
          command_id: "b".repeat(64),
          source_id: sourceId,
          original_text: "补充一句",
          choices: [
            {
              title: "任务 A",
              expert_id: "dev",
              expert_name: "开发专家",
              task_id: "job-1",
              action: "reopen",
              generation: 1,
              requirements_version: 1,
              run_id: "run-1",
            },
          ],
        }),
      },
    });

  it("shows a single top-aligned avatar for a proposal-only turn and avoids duplicating it on a following answer", () => {
    const { container, rerender } = render(
      <AssistantTurnView messages={[proposalMsg("solo")]} />,
    );
    const soloCard = screen.getByTestId("dispatch-proposal-card-solo");
    expect(soloCard.parentElement).toHaveClass(styles.turnInset);
    expect(
      soloCard.parentElement?.querySelector(`.${styles.avatarCol}`),
    ).toBeTruthy();
    expect(container.querySelectorAll(`.${styles.avatarCol}`)).toHaveLength(1);

    rerender(
      <AssistantTurnView
        messages={[
          proposalMsg("with-answer"),
          message({ id: "ans", content: "草案已就绪" }),
        ]}
      />,
    );
    const withAnswerCard = screen.getByTestId(
      "dispatch-proposal-card-with-answer",
    );
    expect(
      withAnswerCard.parentElement?.querySelector(`.${styles.avatarCol}`),
    ).toBeTruthy();
    expect(container.querySelectorAll(`.${styles.avatarCol}`)).toHaveLength(1);

    rerender(
      <AssistantTurnView
        messages={[
          message({
            id: "tool-read",
            toolData: { name: "read_file", arguments: "{}", output: "ok" },
          }),
          proposalMsg("with-summary"),
        ]}
      />,
    );
    const summaryCard = screen.getByTestId(
      "dispatch-proposal-card-with-summary",
    );
    expect(
      summaryCard.parentElement?.querySelector(`.${styles.avatarCol}`),
    ).toBeNull();
    expect(
      container.querySelector(
        `.${styles.processSummaryRow} .${styles.avatarCol}`,
      ),
    ).toBeTruthy();
    expect(container.querySelectorAll(`.${styles.avatarCol}`)).toHaveLength(1);
  });

  it("attaches the turn avatar to TaskChoiceCard only when the choice card renders for the active thread", () => {
    const { container, rerender } = render(
      <TaskChoiceContext.Provider
        value={{ source: "thread-1", refresh: vi.fn(), draft: vi.fn() }}
      >
        <AssistantTurnView messages={[choiceMsg("thread-1")]} />
      </TaskChoiceContext.Provider>,
    );
    expect(container.querySelectorAll(`.${styles.avatarCol}`)).toHaveLength(1);

    rerender(
      <TaskChoiceContext.Provider
        value={{ source: "other-thread", refresh: vi.fn(), draft: vi.fn() }}
      >
        <AssistantTurnView
          messages={[
            choiceMsg("thread-1"),
            message({ id: "fallback", content: "普通回复" }),
          ]}
        />
      </TaskChoiceContext.Provider>,
    );
    expect(container.querySelectorAll(`.${styles.avatarCol}`)).toHaveLength(1);
    expect(
      container.querySelector(`.${styles.messageBubble} .${styles.avatarCol}`),
    ).toBeTruthy();
  });
});
