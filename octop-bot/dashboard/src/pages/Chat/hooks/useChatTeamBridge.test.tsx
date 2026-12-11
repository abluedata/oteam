import { useRef } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiTeamApi } from "../../../api/modules/octopBot";
import { tourStorageKey } from "../../OctopBot/aiTeamUtils";
import { useChatTeamBridge } from "./useChatTeamBridge";

let mockUser = {
  id: 1,
  role: "user",
  username: "xiaoli",
  display_name: "小李",
  permissions: ["chat", "octop_bot", "octop_bot_exp"],
};

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => mockUser,
}));

function BridgeHarness({
  hasMessages = true,
  onFocusComposer,
}: {
  hasMessages?: boolean;
  onFocusComposer?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const bridge = useChatTeamBridge({
    enabled: true,
    activeAgentId: "chief",
    activeAgentName: "主助手",
    activeThreadId: "th-chat-1",
    hasMessages,
    onFocusComposer,
    hostRef,
  });

  return (
    <div>
      <div data-testid="title-action">{bridge.titleBarAction}</div>
      <div data-testid="selection-banner">{bridge.selectionBanner}</div>
      <div ref={hostRef} style={{ position: "relative" }}>
        <div data-testid="err-slot">
          {bridge.renderMessageActions({
            id: "m-err",
            role: "assistant",
            content: "连接模型服务超时或网络异常",
            isError: true,
          })}
        </div>
        {hasMessages && (
          <>
            <div data-testid="msg-1">
              {bridge.renderMessageActions({
                id: "m-1",
                role: "user",
                content: "背景：商城需要接入企业微信回调通知",
                msgPk: 701,
              })}
            </div>
            <div data-testid="msg-2">
              {bridge.renderMessageActions({
                id: "m-2",
                role: "assistant",
                content: "结论：采用异步重试队列并记录幂等日志",
                msgPk: 702,
                isLatestAssistant: true,
              })}
            </div>
          </>
        )}
        {bridge.selectionFloatingBar}
      </div>
      {bridge.modal}
      {bridge.tourDock}
    </div>
  );
}

function renderHarness(props?: {
  hasMessages?: boolean;
  onFocusComposer?: () => void;
}) {
  return render(
    <ConfigProvider>
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route path="/chat" element={<BridgeHarness {...props} />} />
          <Route
            path="/team-tasks"
            element={<div data-testid="octop-bot-route">团队任务页</div>}
          />
          <Route
            path="/octop-bot/experiences"
            element={<div data-testid="octop-exp-route">团队要求页</div>}
          />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe("useChatTeamBridge", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    mockUser = {
      id: 1,
      role: "user",
      username: "xiaoli",
      display_name: "小李",
      permissions: ["chat", "octop_bot", "octop_bot_exp"],
    };
    vi.spyOn(aiTeamApi, "myTeams").mockResolvedValue([
      {
        team_id: "ug_1",
        name: "产品研发团队",
        description: "",
        member_count: 2,
      },
    ]);
    vi.spyOn(aiTeamApi, "requirements").mockResolvedValue([]);
    vi.spyOn(aiTeamApi, "users").mockResolvedValue([]);
    vi.spyOn(aiTeamApi, "roles").mockResolvedValue([]);
  });

  it("hides all team UI and makes zero team API calls for chat-only users", () => {
    mockUser = {
      id: 2,
      role: "user",
      username: "personal",
      display_name: "个人用户",
      permissions: ["chat"],
    };
    const teamsSpy = vi.spyOn(aiTeamApi, "myTeams");
    renderHarness();

    expect(screen.getByTestId("title-action")).toBeEmptyDOMElement();
    expect(screen.getByTestId("msg-1")).toBeEmptyDOMElement();
    expect(screen.getByTestId("msg-2")).toBeEmptyDOMElement();
    expect(teamsSpy).not.toHaveBeenCalled();
  });

  it("suppresses actions on errors, promotes a rule, and merges multi-selected messages into NewTaskModal", async () => {
    const promoteSpy = vi
      .spyOn(aiTeamApi, "promoteMyAiRule")
      .mockResolvedValue({
        req_id: "M-701",
        project_id: "default",
        source_thread_id: "th-chat-1",
        source_msg_pk: 701,
        title: "背景：商城需要接入企业微信回调通知".slice(0, 18),
        statement: "背景：商城需要接入企业微信回调通知",
        status: "active",
        version: 1,
        confirmed_by: 1,
        confirmed_by_name: "小李",
      });

    renderHarness();

    // Error message never shows team capture trigger
    expect(screen.getByTestId("err-slot")).toBeEmptyDOMElement();
    expect(
      screen.queryAllByRole("button", { name: /交给团队做成任务/ }),
    ).toHaveLength(0);

    // Promote user message to team rule via subtle dropdown menu
    const triggerBtns = screen.getAllByRole("button", { name: "流转到团队" });
    expect(triggerBtns).toHaveLength(2);
    fireEvent.click(triggerBtns[0]);
    fireEvent.click(await screen.findByText("记为团队要求"));
    await waitFor(() =>
      expect(promoteSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          statement: "背景：商城需要接入企业微信回调通知",
          thread_id: "th-chat-1",
          msg_pk: 701,
        }),
      ),
    );
    expect(await screen.findByText("已记为团队要求")).toBeInTheDocument();

    // Enter multi-select via header toggle and merge 2 messages into a team task
    fireEvent.click(screen.getByRole("button", { name: /多选流转/ }));
    const checkButtons = screen.getAllByRole("button", {
      name: "勾选此条消息",
    });
    expect(checkButtons).toHaveLength(2);
    fireEvent.click(checkButtons[0]);
    fireEvent.click(checkButtons[1]);

    expect(await screen.findByText("已选 2 段内容")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /合并交给团队做任务/ }));

    expect(await screen.findByText("把一件事交给 AI 团队")).toBeInTheDocument();
    const goalTextarea = screen
      .getByTestId("new-task-composer-box")
      .querySelector("textarea") as HTMLTextAreaElement;
    expect(goalTextarea.value).toContain("商城需要接入企业微信回调通知");
    expect(goalTextarea.value).toContain("采用异步重试队列并记录幂等日志");
  });

  it("keeps the 5-step guided tour alive inside Chat, guides empty vs populated threads, and navigates to Step 2", async () => {
    localStorage.setItem(
      tourStorageKey(1),
      JSON.stringify({
        active: true,
        minimized: false,
        stepIdx: 0,
        completed: [],
      }),
    );

    // 1. Empty chat thread prompts user to chat first and focuses composer
    const onFocusSpy = vi.fn();
    const emptyView = renderHarness({
      hasMessages: false,
      onFocusComposer: onFocusSpy,
    });
    const emptyDock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(within(emptyDock).getByText(/先聊出一条结论/)).toBeInTheDocument();
    fireEvent.click(
      within(emptyDock).getByRole("button", { name: "去输入对话" }),
    );
    expect(onFocusSpy).toHaveBeenCalledTimes(1);
    emptyView.unmount();

    // 2. Populated thread spotlights promote button, updates badge on rule promotion, and advances to /octop-bot
    vi.spyOn(aiTeamApi, "promoteMyAiRule").mockResolvedValue({
      req_id: "M-702",
      project_id: "default",
      source_thread_id: "th-chat-1",
      source_msg_pk: 702,
      title: "结论：采用异步重试队列",
      statement: "结论：采用异步重试队列并记录幂等日志",
      status: "active",
      version: 1,
      confirmed_by: 1,
      confirmed_by_name: "小李",
    });

    renderHarness({ hasMessages: true });
    const dock = await screen.findByRole("region", {
      name: "团队任务全程引导",
    });
    expect(
      within(dock).getByRole("button", { name: "找到流转按钮" }),
    ).toBeInTheDocument();

    const triggerBtns = screen.getAllByRole("button", { name: "流转到团队" });
    fireEvent.click(triggerBtns[1]);
    fireEvent.click(await screen.findByText("记为团队要求"));
    expect(await within(dock).findByText("已完成")).toBeInTheDocument();

    fireEvent.click(within(dock).getByRole("button", { name: "下一步" }));
    expect(await screen.findByTestId("octop-bot-route")).toBeInTheDocument();
    const saved = JSON.parse(localStorage.getItem(tourStorageKey(1)) || "{}");
    expect(saved.active).toBe(true);
    expect(saved.stepIdx).toBe(1);
    expect(saved.completed).toContain("define_rule");
  });
});
