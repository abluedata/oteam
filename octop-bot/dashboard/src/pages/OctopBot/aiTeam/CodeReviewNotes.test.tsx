import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CodeReviewNotes } from "./CodeReviewNotes";

it("batches selected lines by file, keeps unsent notes on failure and clears after success", async () => {
  const submit = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const { rerender } = render(
    <CodeReviewNotes location="service.py#L3-L6" onSubmit={submit} />,
  );
  fireEvent.click(screen.getByRole("button", { name: /L3-L6/ }));
  const box = screen.getByRole("textbox");
  expect(box).toHaveValue("service.py#L3-L6 ");
  fireEvent.change(box, { target: { value: "service.py#L3-L6 修复空指针" } });
  rerender(<CodeReviewNotes location="tests.py#L8" onSubmit={submit} />);
  fireEvent.click(screen.getByRole("button", { name: /L8/ }));
  const text = "service.py#L3-L6 修复空指针\ntests.py#L8 补边界测试";
  expect(box).toHaveValue("service.py#L3-L6 修复空指针\ntests.py#L8 ");
  fireEvent.change(box, { target: { value: text } });
  expect(submit).not.toHaveBeenCalled();
  const send = screen.getByRole("button", { name: /提交并返工/ });
  fireEvent.click(send);
  await waitFor(() => expect(send).toBeEnabled());
  expect(box).toHaveValue(text);
  expect(submit).toHaveBeenCalledWith(text);
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
});
