import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { BotCharacter, GroupCharacter } from "./BotCharacter";
import { type WorkspaceBot } from "../../api/modules/octopBot";
import { AppearancePicker, type AppearanceChoice } from "./AppearancePicker";
import octopMascot from "../../assets/avatars/octop-mascot.webp";

const chief: WorkspaceBot = {
  agent_id: "chief",
  name: "Chief",
  is_main: true,
  is_private: false,
  avatar: { shape: "whale", color: "deepseek", source: "character" },
};
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
vi.mock("../../hooks/useAuthImageSrc", () => ({
  useAuthImageSrc: (url: string) => ({ src: url }),
}));
describe("Octop Bot character identity", () => {
  it("uses the official mascot for a default Chief, preserves a photo and keeps it in group mosaics", () => {
    const bot = { ...chief, avatar: undefined };
    const { container, rerender } = render(
      <>
        <BotCharacter bot={bot} />
        <GroupCharacter members={[bot]} />
      </>,
    );
    expect(
      container.querySelectorAll('[data-shape="octop"][data-ink="blue"] img'),
    ).toHaveLength(2);
    expect(container.querySelector("img")).toHaveAttribute("src", octopMascot);
    rerender(<BotCharacter bot={{ ...bot, icon_url: "/portrait.png" }} />);
    expect(container.querySelector("img")).toHaveAttribute(
      "src",
      "/portrait.png",
    );
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toHaveAttribute("src", octopMascot);
  });
  it("restores the Octop mascot for a saved Chief whale and offers only modern Oteam portraits", () => {
    const choose = vi.fn();
    function Picker() {
      const [value, setValue] = useState<AppearanceChoice | null>(null);
      return (
        <AppearancePicker
          bot={chief}
          value={value}
          onChange={(v) => {
            choose(v);
            setValue(v);
          }}
        />
      );
    }
    const { container } = render(<Picker />);
    expect(screen.queryByRole("button", { name: /whale/i })).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
    const octop = screen.getByRole("button", {
      name: "octopBot.avatar.shapes.octop",
    });
    expect(octop).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(octop);
    expect(choose).toHaveBeenLastCalledWith({
      kind: "character",
      shape: "octop",
      color: "blue",
    });
    expect(container.querySelector('input[type="color"]')).toBeNull();
    const starBtn = screen.getByRole("button", {
      name: "octopBot.avatar.shapes.star",
    });
    expect(starBtn.querySelector("img")?.getAttribute("src")).toContain(
      "/experts/avatars/scene-marketing.svg",
    );
    fireEvent.click(starBtn);
    expect(container.querySelector('input[type="color"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /deepseek/i })).toBeNull();
    expect(
      container
        .querySelector('[data-bot-avatar="chief"] img')
        ?.getAttribute("src"),
    ).toContain("/experts/avatars/scene-marketing.svg");
    fireEvent.click(screen.getByRole("button", { name: "common.reset" }));
    expect(
      container.querySelector('[data-bot-avatar="chief"] img'),
    ).toHaveAttribute("src", octopMascot);
  });
  it("maps legacy green-star character looks to modern Oteam portraits while keeping live badges", () => {
    const look = {
      shape: "star",
      color: "green",
      source: "character" as const,
    };
    const expert: WorkspaceBot = {
      agent_id: "oteam-expert",
      name: "oteam 项目专家",
      is_main: false,
      is_private: true,
      avatar: look,
    };
    const { container } = render(
      <>
        <BotCharacter bot={chief} look={look} />
        <BotCharacter bot={expert} state="waiting" />
      </>,
    );
    expect(container.querySelectorAll("ellipse")).toHaveLength(0);
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(2);
    for (const img of images) {
      expect(img.getAttribute("src")).toContain(
        "/experts/avatars/scene-marketing.svg",
      );
    }
    expect(
      screen.getByRole("img", { name: "octopBot.avatar.chief" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "octopBot.avatar.waiting" }),
    ).toBeInTheDocument();
  });
  it("uses the official motion sources for larger Chiefs and the still image in reduced motion or mosaics", () => {
    const { container, rerender } = render(
      <BotCharacter bot={chief} size={54} />,
    );
    const source = container.querySelector("picture source")!;
    expect(source).toHaveAttribute(
      "media",
      "(prefers-reduced-motion: no-preference)",
    );
    expect(source.getAttribute("srcset")).toMatch(/octop-mascot-peek.webp$/);
    expect(container.querySelector("picture img")).toHaveAttribute(
      "src",
      octopMascot,
    );
    rerender(<BotCharacter bot={chief} size={74} state="working" />);
    expect(source.getAttribute("srcset")).toMatch(/octop-mascot-type.webp$/);
    rerender(<GroupCharacter members={[chief, chief]} size={112} />);
    expect(container.querySelector("source")).toBeNull();
  });
  it("retains an uploaded photo and falls back to a modern Oteam portrait when that photo fails", () => {
    const bot = {
      ...chief,
      is_main: false,
      icon_url: "/picture.png",
      avatar: { ...chief.avatar!, source: "photo" as const },
    };
    const { container } = render(
      <BotCharacter bot={bot} size={74} state="searching" />,
    );
    const img = container.querySelector("img")!;
    expect(img).toHaveAttribute("src", "/picture.png");
    expect(container.querySelector("picture")).toBeNull();
    fireEvent.error(img);
    const fallback = container.querySelector(
      '[data-shape="gumdrop"][data-ink="blue"] img',
    );
    expect(fallback?.getAttribute("src")).toContain(
      "/experts/avatars/default.svg",
    );
    expect(container.querySelector("ellipse")).toBeNull();
  });
  it("shows three modern identities without legacy cartoon SVGs and the remaining count for a large group", () => {
    const { container } = render(
      <GroupCharacter
        members={[
          chief,
          {
            agent_id: "m1",
            name: "oteam 项目专家",
            is_main: false,
            is_private: false,
            avatar: { shape: "star", color: "green", source: "character" },
          },
          {
            agent_id: "m2",
            name: "代码专家",
            is_main: false,
            is_private: false,
            avatar: { shape: "kitty", color: "violet", source: "character" },
          },
          { ...chief, agent_id: "m3" },
          { ...chief, agent_id: "m4" },
        ]}
      />,
    );
    expect(container.querySelectorAll("[data-bot-avatar]")).toHaveLength(3);
    expect(container.querySelectorAll("img")).toHaveLength(3);
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });
});
