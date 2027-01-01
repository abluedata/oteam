import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "antd";
import { message } from "@/utils/antdMessage";
import { ApiResponseError } from "../../../api/responseError";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
  type ExternalAgentStatus,
} from "../../../api/modules/executionEngine";
import { ActiveModelPool } from "./components/sections/ActiveModelPool";
import { ExternalAgentsSection } from "./components/sections/ExternalAgentsSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      defaultOrOpts?: string | Record<string, unknown>,
      opts?: Record<string, unknown>,
    ) => {
      const template = typeof defaultOrOpts === "string" ? defaultOrOpts : key;
      const vars =
        typeof defaultOrOpts === "object" && defaultOrOpts !== null
          ? defaultOrOpts
          : opts;
      if (!vars) return template;
      return template.replace(/\{\{(\w+)\}\}/g, (_, k) =>
        String(vars[k] ?? ""),
      );
    },
  }),
}));

vi.mock("@/utils/antdMessage", () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("../../../api/modules/executionEngine", () => ({
  executionEngineApi: {
    get: vi.fn(),
    probe: vi.fn(),
    set: vi.fn(),
    setPolicy: vi.fn(),
  },
}));

function makeAgent(
  overrides: Partial<ExternalAgentStatus> = {},
): ExternalAgentStatus {
  return {
    runner: "codex",
    label: "Codex",
    status: "ready",
    ready: true,
    binary_found: true,
    protocol_ok: true,
    account_checked: true,
    account_ok: true,
    version: "0.99.0",
    command: "npx",
    available_models: ["gpt-5.6-sol"],
    reason: "ok",
    summary: "Codex 已可用。",
    login_steps: ["运行 `codex login` 登录 ChatGPT。"],
    install_script: "npm install -g @openai/codex",
    docs_url: "https://developers.openai.com/codex/cli/",
    checked_at: 100,
    ...overrides,
  };
}

function makePayload(
  overrides: Partial<ExecutionEnginePayload> = {},
): ExecutionEnginePayload {
  return {
    engine: {
      kind: "model",
      runner: "",
      provider_name: "",
      model: "",
      activated_at: 0,
      activated_by: null,
    },
    label: "",
    ready: false,
    regular_model_available: false,
    background_assist_mode: "degraded",
    multi_user_server: false,
    multi_user_allowed: false,
    policy_allowed: true,
    can_manage: true,
    is_admin: true,
    external_agents: [
      makeAgent(),
      makeAgent({
        runner: "antigravity",
        label: "Antigravity",
        status: "binary_missing",
        ready: false,
        binary_found: false,
        protocol_ok: false,
        account_checked: false,
        account_ok: false,
        version: "",
        available_models: [],
        summary: "未找到 Antigravity，请先按下方说明安装并登录。",
      }),
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ExternalAgentsSection & ActiveModelPool", () => {
  it("shows the actual verification failure returned by the switch request", async () => {
    const probe = makeAgent({
      status: "account_timeout",
      ready: false,
      account_ok: false,
      summary: "Codex 已启动，但账号验证超时。",
    });
    vi.mocked(executionEngineApi.set).mockRejectedValueOnce(
      new ApiResponseError(
        409,
        {
          code: "EXTERNAL_AGENT_UNAVAILABLE",
          message: "当前外部智能体不可用",
          details: { probe },
        },
        null,
      ),
    );
    render(
      <ExternalAgentsSection
        executionEngine={makePayload()}
        onChanged={vi.fn()}
      />,
    );
    const apply = screen.getByRole("button", { name: "切换到 Codex" });
    fireEvent.click(apply);
    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith(probe.summary),
    );
    expect(screen.getByText("账号验证超时")).toBeInTheDocument();
    expect(screen.getByText(probe.summary)).toBeInTheDocument();
    expect(apply).toBeEnabled();
    expect(executionEngineApi.get).not.toHaveBeenCalled();
  });

  it("keeps check and switch mutually exclusive and restores both after a timeout", async () => {
    let finishProbe!: (agent: ExternalAgentStatus) => void;
    let finishSwitch!: (result: ExecutionEnginePayload) => void;
    vi.mocked(executionEngineApi.probe).mockReturnValueOnce(
      new Promise((resolve) => {
        finishProbe = resolve;
      }),
    );
    vi.mocked(executionEngineApi.set).mockReturnValueOnce(
      new Promise((resolve) => {
        finishSwitch = resolve;
      }),
    );
    const payload = makePayload({ external_agents: [makeAgent()] });
    render(
      <ExternalAgentsSection executionEngine={payload} onChanged={vi.fn()} />,
    );
    const probe = screen.getByRole("button", { name: "检测是否可用" });
    const apply = screen.getByRole("button", { name: "切换到 Codex" });
    fireEvent.click(probe);
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(executionEngineApi.set).not.toHaveBeenCalled();
    finishProbe(
      makeAgent({
        status: "adapter_timeout",
        ready: false,
        summary: "Codex 适配器启动超时。",
      }),
    );
    expect(await screen.findByText("适配器启动超时")).toBeInTheDocument();
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(probe).toBeDisabled();
    fireEvent.click(probe);
    expect(executionEngineApi.probe).toHaveBeenCalledOnce();
    finishSwitch(payload);
    await waitFor(() => expect(probe).toBeEnabled());
  });

  it("renders Codex & Antigravity cards and switches to Codex via executionEngineApi.set", async () => {
    const onChanged = vi.fn();
    vi.mocked(executionEngineApi.set).mockResolvedValue(
      makePayload({
        engine: {
          kind: "external_agent",
          runner: "codex",
          provider_name: "",
          model: "",
          activated_at: 200,
          activated_by: 1,
        },
        label: "Codex",
        ready: true,
      }),
    );

    render(
      <ExternalAgentsSection
        executionEngine={makePayload()}
        onChanged={onChanged}
      />,
    );

    expect(screen.getByText("Codex")).toBeInTheDocument();
    expect(screen.getByText("Antigravity")).toBeInTheDocument();
    expect(screen.getByText("gpt-5.6-sol")).toBeInTheDocument();

    const codexBtn = screen.getByRole("button", { name: "切换到 Codex" });
    const agyBtn = screen.getByRole("button", { name: "切换到 Antigravity" });
    expect(codexBtn).toBeEnabled();
    expect(agyBtn).toBeDisabled();

    fireEvent.click(codexBtn);
    await waitFor(() =>
      expect(executionEngineApi.set).toHaveBeenCalledWith({
        kind: "external_agent",
        runner: "codex",
        verify_account: true,
      }),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("passes Pi through account verification before switching", async () => {
    const onChanged = vi.fn();
    vi.mocked(executionEngineApi.set).mockResolvedValue(
      makePayload({ label: "Pi", ready: true }),
    );
    const payload = makePayload();
    payload.external_agents.push(
      makeAgent({
        runner: "pi",
        label: "Pi",
        command: "pi",
        available_models: ["local/vendor/code"],
      }),
    );
    render(
      <ExternalAgentsSection executionEngine={payload} onChanged={onChanged} />,
    );
    expect(screen.getByText("local/vendor/code")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "切换到 Pi" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(executionEngineApi.set).toHaveBeenCalledWith({
      kind: "external_agent",
      runner: "pi",
      verify_account: true,
    });
  });

  it("blocks switching on multi-user server and requires confirmation dialog before enabling", async () => {
    const onChanged = vi.fn();
    vi.mocked(executionEngineApi.setPolicy).mockResolvedValue(
      makePayload({
        multi_user_server: true,
        multi_user_allowed: true,
        policy_allowed: true,
      }),
    );
    const confirmSpy = vi.spyOn(Modal, "confirm").mockImplementation((cfg) => {
      void cfg.onOk?.();
      return { destroy: vi.fn(), update: vi.fn() };
    });

    render(
      <ExternalAgentsSection
        executionEngine={makePayload({
          multi_user_server: true,
          multi_user_allowed: false,
          policy_allowed: false,
        })}
        onChanged={onChanged}
      />,
    );

    expect(
      screen.getByText("多人服务器暂未开放外部智能体"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "切换到 Codex" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "查看风险并开启" }));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(executionEngineApi.setPolicy).toHaveBeenCalledWith(true),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();
  });

  it("shows distinct badges for network_error, node_missing, and active-but-unavailable", () => {
    render(
      <ExternalAgentsSection
        executionEngine={makePayload({
          engine: {
            kind: "external_agent",
            runner: "codex",
            provider_name: "",
            model: "",
            activated_at: 200,
            activated_by: 1,
          },
          label: "Codex",
          ready: false,
          external_agents: [
            makeAgent({
              runner: "codex",
              label: "Codex",
              status: "network_error",
              ready: false,
              summary: "无法连接 Codex，请检查网络后重试。",
            }),
            makeAgent({
              runner: "antigravity",
              label: "Antigravity",
              status: "node_missing",
              ready: false,
              binary_found: false,
              summary: "缺少运行 Antigravity 所需的组件。",
            }),
          ],
        })}
        onChanged={vi.fn()}
      />,
    );

    expect(screen.getByText("使用中 · 暂不可用")).toBeInTheDocument();
    expect(screen.getByText("缺少必需组件")).toBeInTheDocument();
  });

  it("shows top global active banner in ActiveModelPool and switches back to regular models", async () => {
    const onSaved = vi.fn();
    vi.mocked(executionEngineApi.set).mockResolvedValue(makePayload());

    render(
      <ActiveModelPool
        resolvedModels={[]}
        activeModel={{ provider_name: "", model: "" }}
        providers={[]}
        modelReasoning={{}}
        executionEngine={makePayload({
          engine: {
            kind: "external_agent",
            runner: "codex",
            provider_name: "",
            model: "",
            activated_at: 200,
            activated_by: 1,
          },
          label: "Codex",
          ready: true,
          regular_model_available: true,
          background_assist_mode: "regular_model",
        })}
        onSaved={onSaved}
      />,
    );

    expect(
      screen.getByTestId("active-external-engine-banner"),
    ).toBeInTheDocument();
    expect(screen.getByText("当前使用：Codex")).toBeInTheDocument();
    expect(screen.queryByText("models.noModelsAvailable")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "改用常规模型" }));
    await waitFor(() =>
      expect(executionEngineApi.set).toHaveBeenCalledWith({ kind: "model" }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("renders model and thought-level controls for active Antigravity engine", async () => {
    const onSaved = vi.fn();
    vi.mocked(executionEngineApi.probe).mockResolvedValue(
      makeAgent({
        runner: "antigravity",
        label: "Antigravity",
        status: "ready",
        ready: true,
        model_options: [
          { id: "gemini-4-neon", name: "Gemini 4 Neon" },
          { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        ],
        thought_level_options: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      }),
    );

    render(
      <ActiveModelPool
        resolvedModels={[]}
        activeModel={{ provider_name: "", model: "" }}
        providers={[]}
        modelReasoning={{}}
        executionEngine={makePayload({
          engine: {
            kind: "external_agent",
            runner: "antigravity",
            provider_name: "",
            model: "",
            thought_level: "low",
            activated_at: 200,
            activated_by: 1,
          },
          label: "Antigravity",
          ready: true,
          external_agents: [
            makeAgent({
              runner: "antigravity",
              label: "Antigravity",
              status: "installed",
              ready: false,
              available_models: [],
            }),
          ],
        })}
        onSaved={onSaved}
      />,
    );

    expect(
      screen.getByTestId("active-external-engine-controls"),
    ).toBeInTheDocument();
    expect(screen.getByText("思考强度")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "加载可用模型" }));
    await waitFor(() =>
      expect(executionEngineApi.probe).toHaveBeenCalledWith("antigravity"),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

it("searches Pi models by provider ID and localizes Pi thinking levels", async () => {
  const pi = makeAgent({
    runner: "pi",
    label: "Pi",
    model_options: [
      { id: "company/vendor/code", name: "Company / Test Code" },
      { id: "other/code", name: "Other / Test Code" },
    ],
    thought_level_options: [
      { id: "off", name: "off" },
      { id: "minimal", name: "minimal" },
    ],
  });
  const data = makePayload({ label: "Pi", ready: true, external_agents: [pi] });
  data.engine = {
    ...data.engine,
    kind: "external_agent",
    runner: "pi",
    thought_level: "minimal",
  };
  render(
    <ActiveModelPool
      resolvedModels={[]}
      activeModel={{ provider_name: "", model: "" }}
      providers={[]}
      modelReasoning={{}}
      executionEngine={data}
      onSaved={vi.fn()}
    />,
  );
  expect(screen.getByText("最低")).toBeInTheDocument();
  const input = screen.getByRole("combobox", { name: "模型" });
  expect(input).not.toHaveAttribute("readonly");
  fireEvent.mouseDown(input);
  fireEvent.change(input, { target: { value: "VENDOR/code" } });
  const option = await screen.findByText("Company / Test Code");
  expect(screen.queryByText("Other / Test Code")).not.toBeInTheDocument();
  fireEvent.click(option);
  await waitFor(() =>
    expect(executionEngineApi.set).toHaveBeenCalledWith({
      kind: "external_agent",
      runner: "pi",
      model: "company/vendor/code",
      thought_level: "",
      verify_account: false,
    }),
  );
});
