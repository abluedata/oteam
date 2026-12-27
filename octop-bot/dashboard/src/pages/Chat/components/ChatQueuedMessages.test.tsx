import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ChatQueuedMessages from "./ChatQueuedMessages";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it("keeps restricted private drafts out of live turns while allowing ordinary steering", () => {
  const onSteer = vi.fn();
  const onReclaim = vi.fn();
  render(
    <ChatQueuedMessages
      items={[
        {
          id: "ask",
          createdAt: 0,
          text: "question",
          restrictions: { conversationMode: "ask", sessionMode: "" },
        },
        { id: "normal", createdAt: 1, text: "follow up" },
      ]}
      onReclaim={onReclaim}
      onRemove={vi.fn()}
      onSteer={onSteer}
    />,
  );
  const [restricted, ordinary] = screen.getAllByRole("listitem");
  expect(within(restricted).queryByTitle("chat.steer.hint")).toBeNull();
  fireEvent.click(within(restricted).getByTitle("chat.queue.reclaim"));
  expect(onReclaim).toHaveBeenCalledWith("ask");
  fireEvent.click(within(ordinary).getByTitle("chat.steer.hint"));
  expect(onSteer).toHaveBeenCalledWith("normal");
});
