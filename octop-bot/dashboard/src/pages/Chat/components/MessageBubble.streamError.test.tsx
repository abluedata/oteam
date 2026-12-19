import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import MessageBubble from "./MessageBubble";
import type { ChatMessage } from "../hooks/useChat";
import { splitAssistantTurn } from "../utils/messageContent";

vi.mock("react-i18next", async () => {
  const { createInstance } = await import("i18next");
  const { default: zh } = await import("../../../locales/zh.json");
  const i18n = createInstance();
  await i18n.init({ lng: "zh", resources: { zh: { translation: zh } } });
  return { useTranslation: () => ({ t: i18n.t, i18n }) };
});

vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ username: "ada", display_name: "Ada" }),
}));
vi.mock("../../../context/VoiceOutputContext", () => ({
  useVoiceOutputContext: () => ({ speakingId: null, speak: vi.fn() }),
}));
vi.mock("../../../context/AgentContext", () => ({
  useAgent: () => ({
    activeAgent: { agent_id: "a1", name: "Ops", icon_name: "bot" },
    agents: [{ agent_id: "a1", name: "Ops", icon_name: "bot" }],
  }),
}));

const raw =
  "⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found";
const message: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: raw,
  status: "done",
  timestamp: Date.now(),
};

describe("external model errors in chat", () => {
  it("shows guidance, collapsed technical details, and a working retry action for history", () => {
    const onRetry = vi.fn();
    render(<MessageBubble message={message} onRegenerate={onRetry} />);

    expect(
      screen.getByText(
        "当前 AI 引擎暂时无法加载所选模型。请检查网络或代理后重试；若仍失败，请重新检测引擎或切换模型。",
      ),
    ).toBeInTheDocument();
    const details = screen.getByText(raw).closest("details");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("技术详情"));
    expect(details).toHaveAttribute("open");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledWith(message.id);
  });

  it("keeps a stored external failure out of the successful answer", () => {
    const turn = splitAssistantTurn([message]);
    expect(turn.answerMessage).toBeNull();
    expect(turn.errorMessages).toEqual([{ ...message, status: "error" }]);
  });

  it("keeps internal error codes inside the collapsed technical details", () => {
    render(
      <MessageBubble
        message={{
          ...message,
          status: "error",
          errorInfo: { code: "stream_error", source: "external_agent" },
        }}
      />,
    );
    expect(
      screen.getByText("code: stream_error").closest("details"),
    ).not.toBeNull();
    expect(
      screen.getByText("source: external_agent").closest("details"),
    ).not.toBeNull();
  });
});
