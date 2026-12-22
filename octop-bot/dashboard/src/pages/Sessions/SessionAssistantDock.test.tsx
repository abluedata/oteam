import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { it, expect, vi } from "vitest";
import {
  SessionAssistantDock,
  SessionAssistantButton,
} from "./SessionAssistantDock";
import { useChatNavigate, type ChatPageProps } from "../Chat/ChatRouteContext";

vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({
    agents: [
      { agent_id: "other" },
      { agent_id: "chief", name: "O", is_main: true },
    ],
  }),
}));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ role: "admin" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../Chat", () => ({
  default: function Chat({ routeParams }: ChatPageProps) {
    const go = useChatNavigate();
    const location = useLocation();
    return (
      <>
        <button onClick={() => go("/chat/chief/t1")}>send</button>
        <input aria-label="draft" />
        <output>
          {location.pathname}:{routeParams?.agentId}:{routeParams?.threadId}
        </output>
      </>
    );
  },
}));

it("keeps Xiao O thread navigation and draft inside the sessions dock", () => {
  render(
    <MemoryRouter initialEntries={["/sessions"]}>
      <SessionAssistantDock>
        <SessionAssistantButton />
      </SessionAssistantDock>
    </MemoryRouter>,
  );
  const toggle = screen.getByRole("button", {
    name: "sessions.assistantTitle",
  });
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText("send"));
  expect(screen.getByRole("status")).toHaveTextContent("/sessions:chief:t1");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/chat/chief/t1");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft" } });
  fireEvent.click(screen.getByRole("button", { name: "common.close" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole("textbox")).toHaveValue("draft");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});
