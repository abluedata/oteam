import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { textAssistApi } from "../api/modules/textAssist";
import { CompletionToggle, usePromptCompletion } from "./PromptCompletion";
import { useState } from "react";

const messages = [
  { role: "user", content: "先确认范围" },
  { role: "assistant", content: "<think>private</think>只处理订单" },
  { role: "tool", content: "sensitive" },
  { role: "assistant", content: "approval", hitlData: {} },
  { role: "assistant", content: "pending", status: "streaming" },
];

function Editor({ scope = "first" }: { scope?: string }) {
  const [draft, apply] = useState("");
  const { inputProps, preview } = usePromptCompletion({
    draft,
    apply,
    scope,
    messages,
    agentId: "expert",
  });
  return (
    <>
      <textarea
        {...inputProps}
        value={draft}
        onChange={(e) => apply(e.target.value)}
      />
      {preview}
      <CompletionToggle />
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const advance = (ms = 650) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const toggle = () =>
  screen.getByRole("button", { name: "chat.completion.label" });
const type = (value: string) =>
  fireEvent.change(screen.getByRole("textbox"), { target: { value } });

it("only submits a settled edit with the current conversation after opt-in", async () => {
  const api = vi
    .spyOn(textAssistApi, "assist")
    .mockResolvedValue({ text: "完成" });
  render(<Editor />);
  type("测试");
  await advance();
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(toggle());
  type("请检查");
  await advance(400);
  type("请检查是否");
  await advance(400);
  expect(api).not.toHaveBeenCalled();
  await advance();
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0]).toEqual({
    kind: "chat.completion",
    text: "请检查是否",
    agent_id: "expert",
    context: { recent: "user: 先确认范围\nassistant: 只处理订单" },
  });
  const box = screen.getByRole("textbox");
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);
  expect(fireEvent.keyDown(box, { key: "Tab", shiftKey: true })).toBe(true);
  expect(box).toHaveValue("请检查是否");
  fireEvent.keyDown(box, { key: "Tab" });
  expect(box).toHaveValue("请检查是否完成");
  await advance();
  expect(api).toHaveBeenCalledTimes(1);
});

it.each(["edit", "disable", "switch", "blur", "escape"])(
  "ignores a late reply after %s",
  async (action) => {
    let release!: (r: { text: string }) => void;
    const api = vi.spyOn(textAssistApi, "assist").mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const { rerender } = render(<Editor />);
    fireEvent.click(toggle());
    type("请继续");
    await advance();
    const box = screen.getByRole("textbox");
    if (action === "edit") type("请继续写");
    if (action === "disable") fireEvent.click(toggle());
    if (action === "switch") rerender(<Editor scope="second" />);
    if (action === "blur") fireEvent.blur(box);
    if (action === "escape") fireEvent.keyDown(box, { key: "Escape" });
    expect(api.mock.calls[0][1]?.aborted).toBe(true);
    await act(async () => {
      release({ text: "过期结果" });
    });
    expect(screen.queryByText("过期结果")).toBeNull();
    if (action === "switch") {
      rerender(<Editor />);
      await advance();
      expect(api).toHaveBeenCalledTimes(1);
    }
  },
);

it("syncs across mounted inputs and leaves command and mention pickers alone", async () => {
  const api = vi
    .spyOn(textAssistApi, "assist")
    .mockResolvedValue({ text: "ignore" });
  render(
    <>
      <Editor />
      <CompletionToggle />
    </>,
  );
  const [first, second] = screen.getAllByRole("button");
  fireEvent.click(second);
  expect(first).toHaveAttribute("aria-pressed", "true");
  for (const draft of ["/help", "请 @expert", "单", "换行\n"]) {
    type(draft);
    await advance();
  }
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(first);
  expect(second).toHaveAttribute("aria-pressed", "false");
});

it("keeps the switch usable when the browser refuses storage writes", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  render(<Editor />);
  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-pressed", "false");
});
