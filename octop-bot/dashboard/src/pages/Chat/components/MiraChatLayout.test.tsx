import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatChatDateDivider } from "../../../utils/formatMessageTime";
import type { ChatMessage } from "../hooks/useChat";
import MessageBubble from "./MessageBubble";
import MessageList from "./MessageList";
import ScrollToBottomButton from "./ScrollToBottomButton";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, unknown>) =>
      typeof fallback === "string" ? fallback : key,
  }),
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));

vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    id: 1,
    username: "qingyu",
    display_name: "qing yu",
    avatar_icon: "business",
    avatar_url: null,
  }),
}));

vi.mock("../../../context/VoiceOutputContext", () => ({
  useVoiceOutputContext: () => ({ speakingId: null, speak: vi.fn() }),
}));

vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({
    activeAgent: {
      agent_id: "chief",
      name: "OTeam 项目管理员",
      icon_name: "bot",
    },
    agents: [{ agent_id: "chief", name: "OTeam 项目管理员", icon_name: "bot" }],
  }),
}));

vi.mock("./TurnTimelineRail", () => ({ default: () => null }));

describe("Mira chat layout and typography regressions", () => {
  it("formats server-timezone chat date dividers and skips synthetic timestamps", () => {
    const now = Date.now();
    expect(
      formatChatDateDivider(now, "Asia/Shanghai", {
        today: "今天",
        yesterday: "昨天",
      }),
    ).toBe("今天");
    expect(
      formatChatDateDivider(now - 86_400_000, "Asia/Shanghai", {
        today: "今天",
        yesterday: "昨天",
      }),
    ).toBe("昨天");
    expect(
      formatChatDateDivider(Date.UTC(2025, 0, 15, 12, 0, 0), "UTC", {
        today: "今天",
        yesterday: "昨天",
      }),
    ).toBe("2025-01-15");
    expect(
      formatChatDateDivider(1, "Asia/Shanghai", {
        today: "今天",
        yesterday: "昨天",
      }),
    ).toBeNull();
  });

  it("places user avatar before bubble content and exposes model metadata on assistant headers", () => {
    const userMsg: ChatMessage = {
      id: "u-mira-1",
      role: "user",
      content: "测试全左对齐气泡",
      status: "done",
      timestamp: Date.now(),
    };
    const { container, rerender } = render(
      <MessageBubble message={userMsg} showAvatar />,
    );
    const avatar = screen.getByLabelText("qing yu");
    const body = container.querySelector('[data-sender-name="qing yu"]');
    expect(body).toHaveAttribute("data-sender-header", "true");
    expect(
      avatar.compareDocumentPosition(body!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const assistantMsg: ChatMessage = {
      id: "a-mira-1",
      role: "assistant",
      content: "已完成验证",
      status: "done",
      timestamp: Date.now(),
      metadata: {
        response_metadata: { model_name: "GPT-6.3 Astra" },
      },
    };
    rerender(
      <MessageBubble message={assistantMsg} agentId="chief" showAvatar />,
    );
    const assistantHeader = container.querySelector(
      '[data-sender-name="OTeam 项目管理员"]',
    );
    expect(assistantHeader).toHaveAttribute("data-sender-header", "true");
    expect(assistantHeader).toHaveAttribute(
      "data-sender-model",
      "GPT-6.3 Astra",
    );
  });

  it("renders centered date pill in MessageList for real message timestamps", () => {
    const now = Date.now();
    render(
      <MessageList
        sessionKey="mira-date-test"
        agentId="chief"
        messages={[
          {
            id: "u1",
            role: "user",
            content: "今天的提问",
            status: "done",
            timestamp: now,
          },
          {
            id: "a1",
            role: "assistant",
            content: "今天的回复",
            status: "done",
            timestamp: now + 1000,
          },
        ]}
      />,
    );
    expect(screen.getAllByText("今天")).toHaveLength(1);
  });

  it("keeps circular scroll-to-bottom button accessible", () => {
    render(<ScrollToBottomButton visible onClick={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: "chat.scrollToBottom" }),
    ).toBeInTheDocument();
  });
});
