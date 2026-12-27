import { render } from "@testing-library/react";
import { ExternalSessionMessages } from "./ExternalSessionMessages";
import { expect, it, vi } from "vitest";
import type {
  LocalSessionDetail,
  LocalSessionMessage,
  LocalSessionSummary,
} from "../../api/modules/localSessions";
import {
  rememberAcceptedTurn,
  restoreSessionHistory,
  getCachedSessionDetail,
  setCachedSessionDetail,
} from "./sessionCaches";

vi.mock("../../components/Markdown/LazyMarkdown", () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));

function checkView(messages: LocalSessionMessage[], active: boolean) {
  const last = messages.at(-1)!;
  const view = render(
    <ExternalSessionMessages
      provider={last.provider!}
      sessionModel="other-model"
      sessionEffort="ultra"
      messages={messages}
      turnActive={active}
      activeModel={last.model}
      liveDelta={active ? "生成中" : ""}
      liveThinking=""
      liveTool=""
    />,
  );
  const labels = view.getAllByTestId("assistant-turn-identity");
  const replies = messages.filter((m) => m.role === "assistant");
  expect(labels).toHaveLength(replies.length + Number(active));
  replies.forEach((m, i) => {
    expect(labels[i]).toHaveTextContent(
      m.provider === "codex" ? "Codex" : "Antigravity",
    );
    if (m.model) expect(labels[i]).toHaveTextContent(m.model);
    expect(labels[i]).not.toHaveTextContent("other-model");
  });
  expect(view.getAllByText("星河-42")).toHaveLength(
    messages.length - replies.length,
  );
  if (replies.length)
    expect(view.getAllByText("这枚钥匙究竟能打开通往哪里的门？")).toHaveLength(
      replies.length,
    );
  view.unmount();
}
it.each([
  ["codex", "antigravity", "codex"],
  ["antigravity", "codex"],
] as const)(
  "keeps previous replies and accepted text from %s through partial replay",
  (...providers) => {
    const key = providers.join("-");
    const messages: LocalSessionMessage[] = [];
    for (const provider of providers) {
      const session = {
        session_key: key,
        provider,
        is_turn_active: true,
      } as LocalSessionSummary;
      const model = provider === "codex" ? "gpt-6.3-astra" : "gemini-4-neon";
      const sent: LocalSessionMessage = {
        message_id: "optimistic-" + messages.length,
        role: "user",
        content: "星河-42",
        model,
        provider,
        thinking: "",
        tool_summary: "",
        created_at: 100,
      };
      rememberAcceptedTurn(
        { session, messages: [...messages], has_more: false },
        sent,
      );
      expect(getCachedSessionDetail(key)?.messages).toEqual([
        ...messages,
        sent,
      ]);
      const replay = (rows: LocalSessionMessage[]): LocalSessionDetail =>
        restoreSessionHistory(key, {
          session,
          messages: rows,
          has_more: false,
        });
      expect(replay([]).messages).toEqual([...messages, sent]);
      checkView(replay([]).messages, true);
      const user = { ...sent, message_id: String(messages.length) };
      expect(replay([user]).messages).toEqual(
        messages.length ? [...messages, sent] : [user],
      );
      messages.push(user, {
        ...user,
        role: "assistant",
        content: "这枚钥匙究竟能打开通往哪里的门？",
        message_id: "a" + user.message_id,
      });
      const done = restoreSessionHistory(key, {
        session: { ...session, is_turn_active: false },
        messages: [...messages],
        has_more: false,
      });
      setCachedSessionDetail(key, done);
      checkView(getCachedSessionDetail(key)!.messages, false);
      checkView(
        messages.map((m) => ({ ...m, model: "" })),
        false,
      );
      expect(getCachedSessionDetail(key)?.messages).toEqual(messages);
    }
  },
);

it("does not apply the current model to an older reply with missing model information", () => {
  const user = {
    message_id: "q1",
    role: "user",
    content: "星河-42",
    provider: "codex",
    created_at: 120,
    model: "",
    thinking: "",
    tool_summary: "",
  };
  const reply = {
    ...user,
    message_id: "a1",
    role: "assistant",
    content: "这枚钥匙究竟能打开通往哪里的门？",
  };
  checkView([user, reply] as LocalSessionMessage[], false);
});
