import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamUser,
} from "../../../api/modules/octopBot";
import { NewTaskModal } from "./NewTaskModal";

const makeUsers = (): AiTeamUser[] => [
  {
    id: 1,
    username: "xiaoli",
    display_name: "小李",
    team_name: "研发一组",
    initial: "李",
  },
  {
    id: 2,
    username: "xiaozhang",
    display_name: "小张",
    team_name: "研发一组",
    initial: "张",
  },
];

const makeRoles = (): AiTeamAvailableRole[] => [
  {
    agent_id: "ai-planner",
    name: "规划 AI",
    description: "拆解需求",
    system_prompt: "",
    default_model: "",
    owner_user_id: 1,
    is_shared: true,
    is_preset: true,
    color: "#eef2ff",
    icon_name: "sparkles",
  },
  {
    agent_id: "ai-executor",
    name: "执行 AI",
    description: "起草方案",
    system_prompt: "",
    default_model: "",
    owner_user_id: 1,
    is_shared: true,
    is_preset: true,
    color: "#ecfdf5",
    icon_name: "bot",
  },
  {
    agent_id: "ai-checker",
    name: "核对 AI",
    description: "质量把关",
    system_prompt: "",
    default_model: "",
    owner_user_id: 1,
    is_shared: true,
    is_preset: true,
    color: "#fef3c7",
    icon_name: "check",
  },
];

describe("NewTaskModal draft preservation & reset guards", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it("keeps typed text, custom title, attachments, and custom roles when users/roles refresh while open", async () => {
    const initialUsers = makeUsers();
    const initialRoles = makeRoles();

    const { rerender } = render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={initialUsers}
        availableRoles={initialRoles}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    const textarea = screen.getByPlaceholderText(
      /说说要做什么/,
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "整理 Q4 客户续费方案并梳理风险点" },
    });

    fireEvent.click(screen.getByRole("button", { name: /可选设置/ }));
    const titleInput = screen.getByPlaceholderText(
      /客户 A 会员积分系统方案/,
    ) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Q4 续费方案" } });

    // Uncheck one role to verify customized role list also survives refresh
    const checkerBox = screen.getByRole("checkbox", { name: "核对 AI" });
    fireEvent.click(checkerBox);
    expect(checkerBox).not.toBeChecked();

    // Drop a markdown attachment
    const mdFile = new File(["# 续费背景\n重点关注大客户"], "背景.md", {
      type: "text/markdown",
    });
    fireEvent.drop(screen.getByTestId("new-task-composer-box"), {
      dataTransfer: { types: ["Files"], files: [mdFile] },
    });
    expect(await screen.findByText(/背景\.md/)).toBeInTheDocument();

    // Simulate background / focus refresh delivering new array references for users & availableRoles
    rerender(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={[
          ...makeRoles(),
          {
            agent_id: "ai-reviewer",
            name: "法务 AI",
            description: "合规审查",
            system_prompt: "",
            default_model: "",
            owner_user_id: 1,
            is_shared: true,
            is_preset: false,
            color: "#fce7f3",
            icon_name: "shield",
          },
        ]}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    expect(textarea.value).toBe("整理 Q4 客户续费方案并梳理风险点");
    expect(titleInput.value).toBe("Q4 续费方案");
    expect(screen.getByText(/背景\.md/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "核对 AI" })).not.toBeChecked();
  });

  it("hydrates default roles and approver when metadata arrives asynchronously without wiping typed text", async () => {
    const createSpy = vi.spyOn(aiTeamApi, "createTask").mockResolvedValue({
      group: { group_id: "g_async" },
    } as never);

    const { rerender } = render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={0}
        users={[]}
        availableRoles={[]}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    const textarea = screen.getByPlaceholderText(
      /说说要做什么/,
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "先输入再等元数据加载" } });

    rerender(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    expect(textarea.value).toBe("先输入再等元数据加载");

    fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          goal: "先输入再等元数据加载",
          approver_user_id: 1,
          member_agent_ids: ["ai-planner", "ai-executor", "ai-checker"],
        }),
      );
    });
  });

  it("restores draft after unmount/remount or reopen, isolates by team, and clears draft after successful submit", async () => {
    const createSpy = vi
      .spyOn(aiTeamApi, "createTask")
      .mockRejectedValueOnce(new Error("网络波动"))
      .mockResolvedValueOnce({ group: { group_id: "g_done" } } as never);

    const first = render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(/说说要做什么/), {
      target: { value: "切页面回来也不能丢的需求内容" },
    });
    fireEvent.click(screen.getByRole("button", { name: /可选设置/ }));
    fireEvent.change(screen.getByPlaceholderText(/客户 A 会员积分系统方案/), {
      target: { value: "保留的自定义标题" },
    });

    fireEvent.change(screen.getByRole("combobox", { name: "工作区" }), {
      target: { value: "产品研发" },
    });

    // Simulate navigating away from /octop-bot (full unmount)
    first.unmount();

    // Different team does not inherit team_1 draft
    const otherTeam = render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_2"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );
    expect(
      (screen.getByPlaceholderText(/说说要做什么/) as HTMLTextAreaElement)
        .value,
    ).toBe("");
    otherTeam.unmount();

    // Return to team_1 -> draft is restored
    const onClose = vi.fn();
    const second = render(
      <NewTaskModal
        open
        onClose={onClose}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    expect(
      (screen.getByPlaceholderText(/说说要做什么/) as HTMLTextAreaElement)
        .value,
    ).toBe("切页面回来也不能丢的需求内容");
    expect(
      (
        screen.getByPlaceholderText(
          /客户 A 会员积分系统方案/,
        ) as HTMLInputElement
      ).value,
    ).toBe("保留的自定义标题");

    expect(screen.getByRole("combobox", { name: "工作区" })).toHaveValue(
      "产品研发",
    );

    // Failed submission keeps draft intact
    fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(
      (screen.getByPlaceholderText(/说说要做什么/) as HTMLTextAreaElement)
        .value,
    ).toBe("切页面回来也不能丢的需求内容");

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ project_id: "产品研发" }),
    );

    // Successful submission clears draft
    fireEvent.click(screen.getByRole("button", { name: "发布任务" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    second.unmount();

    render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );
    expect(
      (screen.getByPlaceholderText(/说说要做什么/) as HTMLTextAreaElement)
        .value,
    ).toBe("");
  });

  it("does not close on mask click and preserves prefill precedence without overwriting blank draft until edited", () => {
    const onClose = vi.fn();
    const view = render(
      <NewTaskModal
        open
        onClose={onClose}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(/说说要做什么/), {
      target: { value: "我的未提交草稿" },
    });

    // Clicking outside on the modal wrap/mask must not trigger onClose
    const wrap = document.querySelector(".ant-modal-wrap");
    expect(wrap).toBeTruthy();
    if (wrap) {
      fireEvent.mouseDown(wrap);
      fireEvent.click(wrap);
    }
    expect(onClose).not.toHaveBeenCalled();

    // Closing and opening with explicit prefill shows prefill, and cancelling without editing keeps saved blank draft
    view.rerender(
      <NewTaskModal
        open={false}
        onClose={onClose}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );
    view.rerender(
      <NewTaskModal
        open
        onClose={onClose}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        prefill={{ goal: "来自聊天的预填内容" }}
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );
    expect(
      (screen.getByPlaceholderText(/说说要做什么/) as HTMLTextAreaElement)
        .value,
    ).toBe("来自聊天的预填内容");

    view.rerender(
      <NewTaskModal
        open={false}
        onClose={onClose}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        prefill={{ goal: "来自聊天的预填内容" }}
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );
    view.rerender(
      <NewTaskModal
        open
        onClose={onClose}
        currentUserId={1}
        users={makeUsers()}
        availableRoles={makeRoles()}
        activeTeamId="team_1"
        prefill={null}
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );
    expect(
      (screen.getByPlaceholderText(/说说要做什么/) as HTMLTextAreaElement)
        .value,
    ).toBe("我的未提交草稿");
  });
});

it("requires named approval for controlled external text and keeps drafts on preflight failure", async () => {
  const { executionEngineApi } = await import(
    "../../../api/modules/executionEngine"
  );
  const { controlledGoalsApi } = await import(
    "../../../api/modules/octopBot/controlledGoals"
  );
  const { ApiResponseError } = await import("../../../api/responseError");
  vi.spyOn(executionEngineApi, "get").mockResolvedValue({
    engine: {
      kind: "external_agent",
      runner: "codex",
      model: "",
      activated_by: 1,
      activated_at: 1,
      provider_name: "",
    },
    label: "Codex",
    ready: true,
    policy_allowed: true,
    regular_model_available: false,
    external_agents: [],
    can_manage: true,
    is_admin: true,
    multi_user_allowed: true,
    multi_user_server: false,
    background_assist_mode: "degraded",
  });
  const submit = vi
    .spyOn(controlledGoalsApi, "create")
    .mockRejectedValue(
      new ApiResponseError(
        409,
        { details: { reason: "model_unavailable" } },
        null,
      ),
    );
  const toast = vi.fn();
  const close = vi.fn();
  render(
    <NewTaskModal
      open
      defaultControlled
      onClose={close}
      currentUserId={1}
      users={makeUsers()}
      availableRoles={makeRoles()}
      activeTeamId="team_1"
      onCreated={vi.fn()}
      toast={toast}
    />,
  );
  const text = screen.getByPlaceholderText(/说说要做什么/);
  fireEvent.change(text, { target: { value: "保留的任务内容" } });
  const grant = await screen.findByRole("checkbox", { name: /Codex/ });
  const button = screen.getByRole("button", { name: /发布任务/ });
  expect(button).toBeDisabled();
  expect(grant).not.toBeChecked();
  fireEvent.click(grant);
  const budget = screen.getByRole("spinbutton", {
    name: /controlledGoal.budget/,
  });
  fireEvent.change(budget, { target: { value: "5" } });
  expect(button).toBeDisabled();
  await waitFor(() =>
    expect(screen.getByText(/controlledGoal.budgetTooLow/)).toBeVisible(),
  );
  fireEvent.change(budget, { target: { value: "6" } });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: expect.objectContaining({ project_runner: "codex" }),
      }),
    ),
  );
  expect(close).not.toHaveBeenCalled();
  expect(text).toHaveValue("保留的任务内容");
  expect(toast).toHaveBeenCalledWith("controlledGoal.engineMissing", "error");
});
