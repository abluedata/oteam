import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { octopBotApi } from "../../api/modules/octopBot/botWorkspace";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import { SessionPanorama } from "./SessionPanorama";

afterEach(() => vi.restoreAllMocks());

it("switches to the assistant graph, uses saved character looks and links to the source chat", async () => {
  vi.spyOn(octopBotApi, "workspace").mockResolvedValue({
    revision: 1,
    pinned: [],
    sections: [],
    chief_id: "chief",
    groups: [],
    bots: [
      {
        agent_id: "chief",
        name: "小o",
        is_main: true,
        is_private: true,
        avatar: { shape: "star", color: "yellow", source: "character" },
      },
      {
        agent_id: "writer",
        name: "写作专家",
        is_main: false,
        is_private: true,
        avatar: { shape: "moon", color: "violet", source: "character" },
      },
    ],
  });
  const now = Date.now() / 1000;
  vi.spyOn(octopThreadsApi, "list").mockImplementation(async (id) =>
    id === "chief"
      ? [
          {
            thread_id: "t1",
            title: "编写回归说明",
            channel_type: "dashboard",
            session_key: "s1",
            last_active: now,
            created_at: now,
            owned: true,
            awaiting_user: true,
            has_messages: true,
          },
        ]
      : [],
  );
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <SessionPanorama sessions={[]} onClose={onClose} />
    </MemoryRouter>,
  );
  expect(
    await screen.findByRole("link", { name: /编写回归说明/ }),
  ).toHaveAttribute("href", "/chat/chief/t1");
  fireEvent.click(screen.getByRole("button", { name: "助手全景" }));
  const chief = await screen.findByRole("button", { name: /小o/ });
  expect(chief.querySelector("[data-bot-avatar]")).toHaveAttribute(
    "data-shape",
    "star",
  );
  expect(chief.querySelector("[data-bot-avatar]")).toHaveAttribute(
    "data-motion",
    "waiting",
  );
  expect(
    screen
      .getByRole("button", { name: /写作专家/ })
      .querySelector("[data-bot-avatar]"),
  ).toHaveAttribute("data-ink", "violet");
  fireEvent.change(screen.getByRole("textbox", { name: "搜索全景" }), {
    target: { value: "回归" },
  });
  await waitFor(() =>
    expect(screen.queryByText("写作专家")).not.toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole("link", { name: /编写回归说明/ }));
  expect(onClose).toHaveBeenCalledOnce();
});
