import { App } from "antd";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "../../../../api/request";
import { CurrentUserProvider } from "../../../../hooks/useCurrentUser";
import zh from "../../../../locales/zh.json";
import en from "../../../../locales/en.json";
import { copyText } from "../../../../utils/copyText";
import { ACPPanel } from "../index";
import {
  BUILTIN_RUNNER_ORDER,
  runnerLabelKey,
  runnerIntroKey,
} from "../constants";

vi.unmock("react-i18next");
vi.mock("../../../../api/request", async (original) => ({
  ...(await original<typeof import("../../../../api/request")>()),
  request: vi.fn(),
}));
vi.mock("../../../../utils/copyText", () => ({ copyText: vi.fn() }));
vi.mock("../../../../context/AgentContext", () => ({
  useAgent: () => context,
}));

const i18n = createInstance();
const context = {
  agents: [] as Array<Record<string, unknown>>,
  activeAgentId: "chief",
  refresh: vi.fn(),
  loading: false,
};
const codex = { runner: "codex", path: "bin/codex", enabled: false };
const detect = vi.fn();
const connect = vi.fn();
const create = vi.fn();
const byPath = (path: string) =>
  vi.mocked(request).mock.calls.filter(([name]) => name === path);

beforeAll(async () => {
  await i18n.init({
    lng: "zh",
    resources: { zh: { translation: zh }, en: { translation: en } },
  });
});

beforeEach(() => {
  vi.resetAllMocks();
  context.loading = false;
  context.agents = [
    { agent_id: "chief", kind: "expert", name: "Codex", config: {} },
  ];
  detect.mockResolvedValue({ agents: [codex] });
  const runners: Record<string, { enabled: boolean; command: string }> = {
    codex: { enabled: false, command: "npx" },
  };
  vi.mocked(request).mockImplementation(async (path, options) => {
    switch (path) {
      case "/acp":
        return { runners: { ...runners } };
      case "/agents/chief/acp":
        return { runners, tool_enabled: false };
      case "/acp/detect":
        return detect();
      case "/acp/connect": {
        const response = await connect();
        for (const { runner, status } of response.results) {
          if (status === "connected")
            runners[runner] = { enabled: true, command: runner };
        }
        return response;
      }
      case "/managed-agents/template":
        return { home: "home" };
      case "/managed-agents": {
        const body = JSON.parse(String(options?.body));
        await create(body);
        const agent = {
          ...body,
          kind: "managed",
          is_owner: true,
          config: { managed_runner: body.runner },
        };
        context.agents.push(agent);
        return agent;
      }
      default:
        throw new Error("Unexpected request " + path);
    }
  });
});

function openPanel(role = "admin", agentId?: string) {
  render(
    <MemoryRouter initialEntries={["/acp"]}>
      <I18nextProvider i18n={i18n}>
        <CurrentUserProvider
          user={{
            id: 1,
            username: "owner",
            display_name: null,
            role,
            locale: "zh",
          }}
          setUser={vi.fn()}
        >
          <App>
            <Routes>
              <Route path="/acp" element={<ACPPanel agentId={agentId} />} />
              <Route path="/chat/:id" element={<div>opened-chat</div>} />
            </Routes>
          </App>
        </CurrentUserProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
}

describe("Local ACP discovery and sign-in", () => {
  it("scans without enabling or invoking a model, verifies sign-in before creating a private managed expert", async () => {
    openPanel();
    await screen.findByText(codex.path);
    expect(byPath("/acp/detect")).toEqual([
      ["/acp/detect", { method: "POST" }],
    ]);
    expect(connect).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    connect.mockResolvedValueOnce({
      results: [
        {
          runner: "codex",
          status: "needs_login",
          login_command: "codex login",
          detail: "",
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "接入 Codex" }));
    expect(await screen.findByText(/codex login/)).toBeInTheDocument();
    expect(byPath("/acp/connect")[0][1]).toEqual({
      method: "POST",
      body: JSON.stringify({ runners: ["codex"] }),
    });
    expect(byPath("/managed-agents/template")).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();

    vi.mocked(copyText).mockResolvedValueOnce(true);
    fireEvent.click(
      screen.getByRole("button", { name: zh.acp.local.copyLogin }),
    );
    expect(copyText).toHaveBeenCalledWith("codex login");

    connect.mockResolvedValueOnce({
      results: [{ runner: "codex", status: "connected" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "重试 Codex" }));
    const chat = await screen.findByRole("button", {
      name: "开始对话 Codex 2",
    });
    expect(create).toHaveBeenCalledTimes(1);
    const body = create.mock.calls[0][0];
    expect(body).toEqual({
      agent_id: expect.stringMatching(/^[A-Z0-9]{6}$/),
      workspace_dir: `home/${body.agent_id}`,
      runner: "codex",
      name: "Codex 2",
      visibility: "owner",
      permission_mode: "ask",
    });
    expect(context.refresh).toHaveBeenCalledWith({ silent: true, force: true });
    expect(byPath("/acp/ask")).toHaveLength(0);
    expect(byPath("/execution-engine")).toHaveLength(0);
    expect(byPath("/acp/tool/all")).toHaveLength(0);
    expect(screen.queryByText(/codex login/)).toBeNull();
    fireEvent.click(chat);
    expect(await screen.findByText("opened-chat")).toBeInTheDocument();
  });

  it("handles mixed batch results and never reuses a shared or remote expert", async () => {
    context.agents.push(
      { kind: "managed", config: { managed_runner: "codex" } },
      { kind: "managed", is_owner: false, config: { managed_runner: "codex" } },
      {
        kind: "managed",
        is_owner: true,
        bridge: true,
        config: { managed_runner: "codex" },
      },
    );
    detect.mockResolvedValue({
      agents: [
        codex,
        { runner: "gemini_cli", path: "bin/gemini", enabled: false },
        { runner: "claude_code", path: "bin/claude", enabled: false },
      ],
    });
    connect.mockResolvedValue({
      results: [
        { runner: "codex", status: "connected" },
        {
          runner: "gemini_cli",
          status: "failed",
          detail: "configuration_changed",
        },
        {
          runner: "claude_code",
          status: "needs_login",
          login_command: "claude",
        },
      ],
    });
    openPanel();
    fireEvent.click(await screen.findByRole("button", { name: /接入全部.*3/ }));
    expect(
      await screen.findByText(zh.acp.host.reason.configuration_changed),
    ).toBeInTheDocument();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ runner: "codex" }),
    );
    expect(screen.getByText(zh.acp.local.needsLogin)).toBeInTheDocument();
    expect(screen.getByText(zh.acp.local.failed)).toBeInTheDocument();
    expect(byPath("/acp/connect")[0][1]?.body).toBe(
      JSON.stringify({ runners: ["codex", "gemini_cli", "claude_code"] }),
    );
  });

  it("rechecks an existing expert without duplicating it or assuming it is still signed in", async () => {
    context.agents.push({
      agent_id: "existing",
      kind: "managed",
      is_owner: true,
      config: { managed_runner: "codex" },
    });
    connect.mockResolvedValue({
      results: [{ runner: "codex", status: "connected" }],
    });
    openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "接入 Codex" }));
    const check = await screen.findByRole("button", {
      name: "检查登录 Codex",
    });
    connect.mockResolvedValueOnce({
      results: [
        {
          runner: "codex",
          status: "needs_login",
          login_command: "codex login",
        },
      ],
    });
    fireEvent.click(check);
    expect(await screen.findByText(/codex login/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /开始对话/ })).toBeNull();
    expect(byPath("/managed-agents/template")).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
  });

  it("allows another creation attempt after one connected expert fails to save", async () => {
    create.mockRejectedValueOnce(new Error("save failed"));
    connect.mockResolvedValue({
      results: [{ runner: "codex", status: "connected" }],
    });
    openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "接入 Codex" }));
    expect(await screen.findByText(/save failed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /开始对话/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "接入 Codex" }));
    expect(
      await screen.findByRole("button", { name: "开始对话 Codex 2" }),
    ).toBeEnabled();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("waits for the selected expert's permissions before scanning", async () => {
    context.loading = true;
    openPanel();
    await screen.findByRole("img", { name: "Codex" });
    expect(detect).not.toHaveBeenCalled();
  });

  it("allows a fresh scan after an error or empty result", async () => {
    detect
      .mockRejectedValueOnce(new Error("scan-failed"))
      .mockResolvedValueOnce({ agents: [] });
    openPanel();
    expect(await screen.findByRole("alert")).toHaveTextContent("scan-failed");
    const rescan = screen.getByRole("button", { name: zh.acp.local.rescan });
    fireEvent.click(rescan);
    expect(await screen.findByText(zh.acp.local.none)).toBeInTheDocument();
    fireEvent.click(rescan);
    const section = screen.getByRole("region", { name: zh.acp.local.title });
    expect(await within(section).findByText(codex.path)).toBeInTheDocument();
    expect(detect).toHaveBeenCalledTimes(3);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ["non-admin", "user", undefined, {}],
    ["scoped tools drawer", "admin", "chief", {}],
    ["shared expert", "admin", undefined, { is_owner: false }],
    ["remote expert", "admin", undefined, { bridge: true }],
    [
      "sandbox",
      "admin",
      undefined,
      { config: { backend: { type: "named", name: "sandbox" } } },
    ],
  ] as const)(
    "does not scan in a %s context",
    async (_, role, agentId, active) => {
      Object.assign(context.agents[0], active);
      openPanel(role, agentId);
      await screen.findByRole("img", { name: "Codex" });
      expect(detect).not.toHaveBeenCalled();
    },
  );

  it("has labels and descriptions in both languages for the full built-in catalog", () => {
    expect(BUILTIN_RUNNER_ORDER).toHaveLength(21);
    for (const key of BUILTIN_RUNNER_ORDER) {
      for (const lng of ["zh", "en"]) {
        expect(
          i18n.getResource(lng, "translation", runnerLabelKey(key)),
        ).toBeTruthy();
        expect(
          i18n.getResource(lng, "translation", runnerIntroKey(key)),
        ).toBeTruthy();
      }
    }
    expect(Object.keys(zh.acp.local).sort()).toEqual(
      Object.keys(en.acp.local).sort(),
    );
  });
});
