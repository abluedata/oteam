import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PrototypePreview } from "./PrototypePreview";
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const example = {
  title: "采购计划",
  label: "撤回",
  confirm: "确认撤回吗？",
  initial: "审批中",
  result: "已撤回",
  denied: "状态不允许撤回",
  endpoint: "/plans/withdraw",
};
const block = (x: unknown) =>
  "```oteam-prototype\n" + JSON.stringify(x) + "\n```";
it("simulates one isolated transition, a cancelled confirmation and a duplicate", () => {
  render(<PrototypePreview text={block(example)} />);
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  click("撤回");
  click("remote.cancel");
  expect(screen.getByText("审批中")).toBeTruthy();
  click("撤回");
  click("remote.previewApply");
  expect(screen.getByText("已撤回")).toBeTruthy();
  click("撤回");
  expect(screen.getByText("状态不允许撤回")).toBeTruthy();
  click("remote.previewReset");
  expect(screen.getByText("审批中")).toBeTruthy();
});
it("renders plain text for untrusted or partial blocks", () => {
  const text = block({ ...example, endpoint: "//not-a-relative-route" });
  const { container } = render(<PrototypePreview text={text} />);
  expect(container.textContent).toEqual(text);
  expect(container.querySelector("button")).toBeNull();
});
