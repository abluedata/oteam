import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NewTaskModal } from "../TeamAndRoleModals";
import { CodeSourcePicker } from "./CodeSourcePicker";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamCodeSource,
  type AiTeamUser,
} from "../../../api/modules/octopBot";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_k: string, d?: string | { defaultValue?: string }) =>
      typeof d === "string" ? d : d?.defaultValue ?? _k,
  }),
}));

vi.mock("../../Experts/components/RootDirSelect", () => ({
  default: ({
    value,
    onChange,
  }: {
    value?: string;
    onChange?: (val: string) => void;
  }) => (
    <input
      data-testid="mock-root-dir-select"
      value={value ?? ""}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

vi.mock("../../Experts/components/agentBackendForm", () => ({
  fetchFilesystemDefaults: vi.fn().mockResolvedValue({
    default_root_dir: "/",
    tree_root: "/",
    browse_roots: ["/"],
  }),
}));

const USERS: AiTeamUser[] = [
  {
    id: 1,
    username: "xiaoli",
    display_name: "小李",
    job_title: "研发负责人",
    team_name: "产研团队",
    initial: "李",
  },
];

const ROLES: AiTeamAvailableRole[] = [
  {
    agent_id: "ai-planner",
    name: "规划 AI",
    description: "",
    system_prompt: "",
    default_model: "",
    owner_user_id: 1,
    is_shared: true,
    is_preset: true,
    color: "#4f46e5",
    icon_name: "sparkles",
  },
];

const SAMPLE_SOURCES: AiTeamCodeSource[] = [
  {
    source_id: "code_01",
    team_id: "team_1",
    project_id: "default",
    name: "Oteam 前端",
    source_type: "git",
    location: "https://github.com/org/oteam-web.git",
    location_display: "https://github.com/org/oteam-web.git",
    default_branch: "main",
    subdirectory: "dashboard",
    auth_kind: "none",
    has_credential: false,
    created_by: 1,
    can_manage: true,
    created_at: 100,
    updated_at: 100,
    last_used_at: 200,
  },
];

describe("NewTaskModal code source selection UX", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    delete (window as unknown as { octopDesktop?: unknown }).octopDesktop;
  });

  it("shows gentle coding-intent hint, selects a saved project, and submits code_source_id", async () => {
    vi.spyOn(aiTeamApi, "codeSources").mockResolvedValue({
      items: SAMPLE_SOURCES,
      capabilities: {
        is_admin: false,
        in_container: true,
        git_available: true,
        can_browse_server_dir: false,
      },
    });
    const createSpy = vi.spyOn(aiTeamApi, "createTask").mockResolvedValue({
      group: { group_id: "group_new" },
    } as never);
    const onCreated = vi.fn();
    const onClose = vi.fn();

    render(
      <NewTaskModal
        open
        onClose={onClose}
        currentUserId={1}
        users={USERS}
        availableRoles={ROLES}
        codeSources={SAMPLE_SOURCES}
        activeTeamId="team_1"
        onCreated={onCreated}
        toast={vi.fn()}
      />,
    );

    const textarea = screen.getByPlaceholderText(/说说要做什么/);
    fireEvent.change(textarea, {
      target: { value: "修复登录接口偶发报错并补充单元测试" },
    });

    expect(
      await screen.findByTestId("new-task-code-intent-hint"),
    ).toBeInTheDocument();

    // Open picker from gentle reminder button
    fireEvent.click(screen.getByRole("button", { name: "选择代码项目" }));
    expect(
      await screen.findByTestId("code-source-popover"),
    ).toBeInTheDocument();

    // Select saved code project
    fireEvent.click(screen.getByText("Oteam 前端"));

    await waitFor(() => {
      expect(
        screen.queryByTestId("new-task-code-intent-hint"),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("code-source-picker-trigger")).toHaveTextContent(
      "Oteam 前端",
    );

    // Submit task
    fireEvent.click(screen.getByRole("button", { name: "交给 AI 团队" }));
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          code_source_id: "code_01",
          code_branch: "main",
          code_subdirectory: "dashboard",
        }),
      );
    });
  });

  it("supports creating a new Git source via Drawer with branch probing and auto-selection", async () => {
    vi.spyOn(aiTeamApi, "codeSources").mockResolvedValue({
      items: [],
      capabilities: {
        is_admin: false,
        in_container: true,
        git_available: true,
        can_browse_server_dir: false,
      },
    });
    const probeSpy = vi.spyOn(aiTeamApi, "probeCodeSource").mockResolvedValue({
      ok: true,
      source_type: "git",
      is_git_repo: true,
      suggested_name: "points-api",
      default_branch: "main",
      branches: ["main", "develop"],
      head_commit: "abc1234",
      dirty_files: 0,
      top_entries: [],
      message: "连接成功，已读取 2 个分支（默认 main）",
    });
    const createSourceSpy = vi
      .spyOn(aiTeamApi, "createCodeSource")
      .mockResolvedValue({
        source_id: "code_02",
        team_id: "team_1",
        project_id: "default",
        name: "points-api",
        source_type: "git",
        location: "https://github.com/org/points-api.git",
        location_display: "https://github.com/org/points-api.git",
        default_branch: "main",
        subdirectory: "",
        auth_kind: "none",
        has_credential: false,
        created_by: 1,
        can_manage: true,
        created_at: 100,
        updated_at: 100,
        last_used_at: 100,
      });

    render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={USERS}
        availableRoles={ROLES}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("code-source-picker-trigger"));
    fireEvent.click(
      await screen.findByRole("button", { name: /添加代码项目/ }),
    );

    const urlInput = await screen.findByPlaceholderText(
      /https:\/\/github\.com/,
    );
    fireEvent.change(urlInput, {
      target: { value: "https://github.com/org/points-api.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: /验证仓库/ }));

    await waitFor(() => expect(probeSpy).toHaveBeenCalled());
    expect(
      await screen.findByTestId("code-source-probe-result"),
    ).toHaveTextContent("连接成功，已读取 2 个分支");

    fireEvent.click(screen.getByRole("button", { name: /添加并关联/ }));
    await waitFor(() => expect(createSourceSpy).toHaveBeenCalled());

    await waitFor(() => {
      expect(
        screen.getByTestId("code-source-picker-trigger"),
      ).toHaveTextContent("points-api");
    });
  });

  it("uses native Electron openDirectoryPicker when running in desktop shell", async () => {
    const pickSpy = vi.fn().mockResolvedValue("D:\\workspace\\demo-app");
    (window as unknown as { octopDesktop: unknown }).octopDesktop = {
      openDirectoryPicker: pickSpy,
    };
    vi.spyOn(aiTeamApi, "codeSources").mockResolvedValue({
      items: [],
      capabilities: {
        is_admin: true,
        in_container: false,
        git_available: true,
        can_browse_server_dir: true,
      },
    });
    const probeSpy = vi.spyOn(aiTeamApi, "probeCodeSource").mockResolvedValue({
      ok: true,
      source_type: "local_dir",
      location: "D:/workspace/demo-app",
      location_display: "D:/workspace/demo-app",
      is_git_repo: true,
      suggested_name: "demo-app",
      default_branch: "main",
      branches: ["main"],
      head_commit: "def5678",
      dirty_files: 1,
      top_entries: ["src/", "README.md"],
      message: "目录可用，已识别 Git 分支 main · 当前有 1 处未提交改动",
    });

    render(
      <NewTaskModal
        open
        onClose={vi.fn()}
        currentUserId={1}
        users={USERS}
        availableRoles={ROLES}
        activeTeamId="team_1"
        onCreated={vi.fn()}
        toast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("code-source-picker-trigger"));
    fireEvent.click(
      await screen.findByRole("button", { name: /添加代码项目/ }),
    );

    // In desktop shell, local_dir is selected by default with a native folder picker button
    const pickBtn = await screen.findByRole("button", { name: /选择文件夹/ });
    fireEvent.click(pickBtn);

    await waitFor(() => expect(pickSpy).toHaveBeenCalled());
    await waitFor(() =>
      expect(probeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          source_type: "local_dir",
          location: "D:\\workspace\\demo-app",
        }),
      ),
    );
  });

  it("shows explicit load-error retry state and guards unbind + explicit branch save in task detail mode", async () => {
    vi.spyOn(aiTeamApi, "codeSources").mockRejectedValueOnce(
      new Error("network down"),
    );

    const { rerender } = render(
      <CodeSourcePicker
        activeTeamId="team_1"
        value={null}
        onChange={vi.fn()}
        toast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("code-source-picker-trigger"));
    expect(
      await screen.findByTestId("code-source-load-error"),
    ).toHaveTextContent("代码项目加载失败");

    // In task detail mode: no quick X on chip, explicit Save button enables only on edit
    const onChange = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(aiTeamApi, "codeSources").mockResolvedValue({
      items: SAMPLE_SOURCES,
      capabilities: {
        is_admin: false,
        in_container: true,
        git_available: true,
        can_browse_server_dir: false,
      },
    });
    rerender(
      <CodeSourcePicker
        compact
        confirmUnbind
        allowQuickClear={false}
        activeTeamId="team_1"
        sources={SAMPLE_SOURCES}
        value={{
          source_id: "code_01",
          branch: "main",
          subdirectory: "dashboard",
        }}
        onChange={onChange}
        toast={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "取消关联代码项目" }),
    ).not.toBeInTheDocument();

    const saveBtn = await screen.findByRole("button", {
      name: "保存分支和目录",
    });
    expect(saveBtn).toBeDisabled();

    const subInput = screen.getByPlaceholderText("如 octop-bot");
    fireEvent.change(subInput, { target: { value: "octop-bot/dashboard" } });
    expect(saveBtn).not.toBeDisabled();

    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith({
        source_id: "code_01",
        branch: "main",
        subdirectory: "octop-bot/dashboard",
      }),
    );
  });
});
