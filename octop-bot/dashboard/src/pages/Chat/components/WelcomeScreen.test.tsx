import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceBot } from "../../../api/modules/octopBot/botWorkspace";
import { ChatRouteContext } from "../ChatRouteContext";
import WelcomeScreen from "./WelcomeScreen";

const agent = {
  agent_id: "docs",
  name: "文档专家",
  icon_name: "file-text",
  icon_url: "/experts/avatars/expert-docs.svg",
  color: null,
};
const props = { agent, quickCards: [], onPromptClick: vi.fn() };
const bot: WorkspaceBot = {
  ...agent,
  is_main: false,
  is_private: true,
  avatar: { shape: "star", color: "yellow", source: "character" },
};

describe("WelcomeScreen avatars", () => {
  it("tracks the selected expert and its workspace appearance across rerenders", () => {
    const { container, rerender } = render(<WelcomeScreen {...props} />);
    expect(screen.getByText("@文档专家")).toBeVisible();
    expect(container.querySelector("img")?.src).toContain(agent.icon_url);
    expect(screen.queryByRole("button")).toBeNull();

    rerender(<WelcomeScreen {...props} bot={bot} />);
    expect(container.querySelector('[data-bot-avatar="docs"]')).toHaveAttribute(
      "data-shape",
      "star",
    );
    expect(container.querySelector("img")?.src).toContain(agent.icon_url);
    expect(container.querySelector('[data-bot-avatar="docs"] svg')).toBeNull();

    const next = { ...agent, agent_id: "git", icon_url: "/git.png" };
    rerender(<WelcomeScreen {...props} agent={next} />);
    expect(container.querySelector("[data-bot-avatar]")).toBeNull();
    expect(container.querySelector("img")).toHaveAttribute("src", "/git.png");
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("svg.lucide-file-text")).toBeVisible();
  });

  it("keeps switching on the default assistant and honors a custom photo", () => {
    const chief = { ...agent, name: "小 O", is_main: true, icon_url: null };
    const main = { ...bot, ...chief, avatar: undefined };
    const { container, rerender } = render(
      <WelcomeScreen {...props} agent={chief} bot={main} />,
    );
    const mascot = screen.getByRole("button", { name: "Octop mascot" });
    fireEvent.click(mascot);
    expect(mascot).toHaveAttribute("src", "/octop-mascot-type.webp");
    rerender(
      <WelcomeScreen
        {...props}
        agent={chief}
        bot={{ ...main, icon_url: "/custom.png" }}
      />,
    );
    expect(container.querySelector("img")).toHaveAttribute(
      "src",
      "/custom.png",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("uses the embedded portrait and respects the hidden and team states", () => {
    const { rerender } = render(
      <ChatRouteContext.Provider
        value={{
          basePath: "/octop-bot/bots",
          renderAvatar: (id) => <span>{id}</span>,
        }}
      >
        <WelcomeScreen {...props} />
      </ChatRouteContext.Provider>,
    );
    expect(screen.getByText("docs")).toBeVisible();
    rerender(<WelcomeScreen {...props} bot={bot} hideMascot />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<WelcomeScreen {...props} bot={bot} isTeam />);
    expect(screen.getByRole("button", { name: "Octop mascot" })).toBeVisible();
  });
});
