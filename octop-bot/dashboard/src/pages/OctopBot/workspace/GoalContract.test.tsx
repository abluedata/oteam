import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import * as transport from "../../../api/request";
import { ApiResponseError } from "../../../api/responseError";
import { GoalContract } from "./GoalContract";

const files = {
  "frontend/transition.ts": "const example = '<script>nothing()</script>'",
  "backend/transition.py": "def transition(): pass",
  "backend/test_transition.py": "def test_transition(): pass",
};
const bundle = {
  sha256: "abc",
  requirements_version: 2,
  prototype: { title: "采购计划", endpoint: "/purchase/withdraw" },
  files,
};
const reply = (text: string) => ({ sha256: bundle.sha256, text });
beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(transport, "request");
});

function open(owner = true, completed = true, revoked = false) {
  render(
    <GoalContract
      groupId="group a"
      owner={owner}
      completed={completed}
      revoked={revoked}
    />,
  );
  expect(transport.request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("goalContract.title"));
}

it("shows the three example files and calls the model only on explicit actions, pinned to this version", async () => {
  vi.mocked(transport.request)
    .mockResolvedValueOnce(bundle)
    .mockResolvedValueOnce(reply("如何防止重复撤回？"))
    .mockResolvedValueOnce(reply("先检查版本。"))
    .mockResolvedValueOnce(reply("两个用户同时操作会怎样？"));
  open();
  await screen.findByText("采购计划");
  expect(screen.getByText(/abc/)).toBeVisible();
  expect(transport.request).toHaveBeenCalledWith(
    "/organization/goals/group%20a/contract",
    { cache: "no-store" },
  );
  for (const [file, code] of Object.entries(files)) {
    fireEvent.click(screen.getByText(file));
    expect(screen.getByText(code)).toBeVisible();
  }
  expect(screen.getByText("goalContract.notice")).toBeVisible();
  expect(transport.request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "goalContract.ask" }));
  await screen.findByText("如何防止重复撤回？");
  fireEvent.change(screen.getByLabelText("goalContract.answer"), {
    target: { value: "比较版本号" },
  });
  fireEvent.click(screen.getByRole("button", { name: "goalContract.explain" }));
  await screen.findByText("先检查版本。");
  fireEvent.click(
    screen.getByRole("button", { name: "goalContract.followup" }),
  );
  await screen.findByText("两个用户同时操作会怎样？");
  expect(screen.getByLabelText("goalContract.answer")).toHaveValue("");
  expect(screen.queryByText("先检查版本。")).not.toBeInTheDocument();
  expect(
    vi
      .mocked(transport.request)
      .mock.calls.slice(1)
      .map(([path, init]) => {
        expect(path).toBe("/organization/goals/group%20a/study");
        expect(init?.method).toBe("POST");
        return JSON.parse(String(init?.body));
      }),
  ).toEqual([
    { mode: "ask", sha256: "abc" },
    {
      mode: "explain",
      sha256: "abc",
      question: "如何防止重复撤回？",
      answer: "比较版本号",
    },
    { mode: "followup", sha256: "abc", question: "如何防止重复撤回？" },
  ]);
});

it.each([
  [false, true, "goalContract.ownerOnly"],
  [true, false, "goalContract.afterAcceptance"],
] as const)(
  "allows only the owner to ask questions after acceptance (%s, %s)",
  async (owner, completed, hint) => {
    vi.mocked(transport.request).mockResolvedValueOnce(bundle);
    open(owner, completed);
    await screen.findByText("采购计划");
    expect(screen.getByText(hint)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "goalContract.ask" }),
    ).toBeDisabled();
    expect(transport.request).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [403, "goalContract.forbidden"],
  [409, "goalContract.pending"],
] as const)(
  "keeps controls hidden when the example cannot be loaded (%s)",
  async (code, message) => {
    vi.mocked(transport.request).mockRejectedValueOnce(
      new ApiResponseError(code, null, null),
    );
    open();
    expect(await screen.findByText(message)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "goalContract.ask" }),
    ).not.toBeInTheDocument();
  },
);
it("does not fetch an already revoked example", async () => {
  open(true, true, true);
  await screen.findByText("goalContract.forbidden");
  expect(transport.request).not.toHaveBeenCalled();
});
it("discards an answer returned for a different example", async () => {
  vi.mocked(transport.request)
    .mockResolvedValueOnce(bundle)
    .mockResolvedValueOnce({ sha256: "old", text: "不应显示" });
  open();
  fireEvent.click(
    await screen.findByRole("button", { name: "goalContract.ask" }),
  );
  await screen.findByText("goalContract.changed");
  expect(screen.queryByText("不应显示")).not.toBeInTheDocument();
  expect(screen.queryByText("采购计划")).not.toBeInTheDocument();
});
