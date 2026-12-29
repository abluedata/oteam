import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import MessageSender, { ExpertMessageAvatar } from "./MessageSender";
import { octopBotApi } from "../../../api/modules/octopBot/botWorkspace";
import { ChatAgentProfileProvider } from "../ChatAgentProfileContext";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe("MessageSender", () => {
  it("uses the roster already loaded for the sidebar and updates it on an expert switch", () => {
    const request = vi
      .spyOn(octopBotApi, "workspace")
      .mockResolvedValue({ bots: [] } as never);
    const roster = ["a", "b"].map((agent_id) => ({
      agent_id,
      name: agent_id,
      is_main: false,
      is_private: true,
      avatar: { shape: "kitty", color: "blue", source: "character" as const },
    }));
    const page = (id: string) => (
      <ChatAgentProfileProvider
        canOpen
        onOpen={vi.fn()}
        appearanceAgentId={id}
        roster={roster}
      >
        <ExpertMessageAvatar name={id} profileAgentId={id} />
      </ChatAgentProfileProvider>
    );
    try {
      const { rerender, container } = render(page("a"));
      expect(
        container.querySelector("[data-bot-avatar='a']"),
      ).toBeInTheDocument();
      rerender(page("b"));
      expect(container.querySelector("[data-bot-avatar='a']")).toBeNull();
      expect(
        container.querySelector("[data-bot-avatar='b']"),
      ).toBeInTheDocument();
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });

  it("uses the workspace appearance only for the matching chat expert", async () => {
    const workspace = vi.spyOn(octopBotApi, "workspace").mockResolvedValue({
      bots: [
        {
          agent_id: "doctor",
          name: "临床助手",
          is_main: false,
          is_private: true,
          avatar: { shape: "gumdrop", color: "blue", source: "character" },
        },
      ],
    } as Awaited<ReturnType<typeof octopBotApi.workspace>>);
    try {
      render(
        <ChatAgentProfileProvider
          canOpen
          onOpen={vi.fn()}
          appearanceAgentId="doctor"
        >
          <ExpertMessageAvatar name="临床助手" profileAgentId="doctor" />
          <ExpertMessageAvatar
            name="其它助手"
            profileAgentId="other"
            iconName="sparkles"
          />
        </ChatAgentProfileProvider>,
      );
      await vi.waitFor(() => {
        expect(
          screen
            .getByLabelText("临床助手")
            .querySelector("[data-bot-avatar='doctor']"),
        ).toBeInTheDocument();
      });
      expect(
        screen.getByLabelText("其它助手").querySelector("[data-bot-avatar]"),
      ).toBeNull();
      expect(workspace).toHaveBeenCalledTimes(1);
    } finally {
      workspace.mockRestore();
    }
  });

  it("renders a plain avatar without a visible name", () => {
    render(<MessageSender name="Ada" avatar={<span>A</span>} />);
    expect(screen.queryByText("Ada")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Ada")).toBeInTheDocument();
  });

  it("shows the expert name as a tooltip target and opens the profile", () => {
    const onOpen = vi.fn();
    render(
      <ChatAgentProfileProvider canOpen onOpen={onOpen}>
        <ExpertMessageAvatar
          name="数据分析师"
          color="#6366f1"
          iconName="sparkles"
        />
      </ChatAgentProfileProvider>,
    );

    const btn = screen.getByRole("button", { name: "数据分析师" });
    fireEvent.click(btn);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(undefined);
  });

  it("opens the member profile id and shows a host tooltip", () => {
    const onOpen = vi.fn();
    render(
      <ChatAgentProfileProvider canOpen onOpen={onOpen} isTeam>
        <ExpertMessageAvatar
          name="临床助手"
          tooltip="[心脏团队] 主持人"
          profileAgentId="doctor"
          iconName="sparkles"
        />
      </ChatAgentProfileProvider>,
    );

    const btn = screen.getByRole("button", { name: "[心脏团队] 主持人" });
    fireEvent.click(btn);
    expect(onOpen).toHaveBeenCalledWith("doctor");
  });

  it("renders a modern Oteam portrait instead of a green star for legacy character experts and prefers expert iconUrl", () => {
    const roster = [
      {
        agent_id: "legacy-star",
        name: "oteam 项目专家",
        is_main: false,
        is_private: true,
        avatar: {
          shape: "star",
          color: "green",
          source: "character" as const,
        },
      },
      {
        agent_id: "with-icon",
        name: "文档专家",
        is_main: false,
        is_private: true,
        avatar: {
          shape: "star",
          color: "green",
          source: "character" as const,
        },
      },
    ];
    const { container } = render(
      <ChatAgentProfileProvider
        canOpen
        onOpen={vi.fn()}
        appearanceAgentId="legacy-star"
        roster={roster}
      >
        <ExpertMessageAvatar
          name="oteam 项目专家"
          profileAgentId="legacy-star"
        />
        <ExpertMessageAvatar
          name="文档专家"
          profileAgentId="with-icon"
          iconUrl="/experts/avatars/expert-docs.svg"
        />
      </ChatAgentProfileProvider>,
    );
    const legacyImg = container.querySelector(
      "[data-bot-avatar='legacy-star'] img",
    );
    expect(legacyImg?.getAttribute("src")).toContain(
      "/experts/avatars/scene-marketing.svg",
    );
    expect(
      container.querySelector("[data-bot-avatar='legacy-star'] svg"),
    ).toBeNull();
    const withIconImg = container.querySelector(
      "[data-bot-avatar='with-icon'] img",
    );
    expect(withIconImg?.getAttribute("src")).toContain(
      "/experts/avatars/expert-docs.svg",
    );
  });
});
