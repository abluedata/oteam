import { render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { ReviewResult } from "./ReviewResult";
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it("presents a failed review with its correction and never labels a failed step as passed", () => {
  const text = JSON.stringify({
    verdict: "needs_fix",
    summary: "原稿为 19",
    fixed_gap: "25 − 8 = 17",
    attention: "核对库存",
  });
  const { rerender } = render(<ReviewResult text={text} status="failed" />);
  expect(screen.getByText("remote.reviewFailed")).toBeVisible();
  expect(screen.getByText("25 − 8 = 17")).toBeVisible();
  expect(screen.getByText("核对库存")).toBeVisible();
  const pass = JSON.stringify({ verdict: "passed", summary: "核算一致" });
  rerender(<ReviewResult text={pass} status="failed" />);
  expect(screen.queryByText("remote.reviewPassed")).toBeNull();
  rerender(
    <ReviewResult
      text={"\x60\x60\x60json\n" + pass + "\n\x60\x60\x60"}
      status="completed"
    />,
  );
  expect(screen.getByText("remote.reviewPassed")).toBeVisible();
  expect(screen.getByText("核算一致")).toBeVisible();
  rerender(<ReviewResult text="旧版核对说明" status="completed" />);
  expect(screen.getByText("旧版核对说明")).toBeVisible();
  expect(screen.queryByText("remote.reviewPassed")).toBeNull();
});
