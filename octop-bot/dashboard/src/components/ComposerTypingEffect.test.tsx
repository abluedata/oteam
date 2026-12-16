import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerTypingEffect } from "./ComposerTypingEffect";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mountEffect() {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  const { container, unmount } = render(
    <div>
      <textarea defaultValue="测试" />
      <ComposerTypingEffect />
    </div>,
  );
  const area = screen.getByRole("textbox") as HTMLTextAreaElement;
  area.focus();
  area.setSelectionRange(2, 2);
  const disconnect = vi.fn();
  const measure = vi.fn(() => ({
    getBoundingClientRect: () => new DOMRect(22, 14, 0, 17),
    disconnect,
  }));
  Object.assign(area, { createValueRange: measure });
  for (const el of container.querySelectorAll("*"))
    Object.assign(el, { animate });
  return { area, animate, measure, disconnect, cancel, unmount };
}

it("skips composing and paste events and measures a committed phrase only once", () => {
  const { area, measure, disconnect, animate, cancel } = mountEffect();
  fireEvent.input(area, { inputType: "insertFromPaste" });
  fireEvent.compositionStart(area);
  fireEvent.input(area, {
    inputType: "insertCompositionText",
    isComposing: true,
  });
  vi.advanceTimersToNextFrame();
  expect(measure).not.toHaveBeenCalled();
  fireEvent.compositionEnd(area, { data: "测试" });
  fireEvent.input(area, { inputType: "insertText", data: "测试" });
  vi.advanceTimersToNextFrame();
  expect(measure).toHaveBeenCalledExactlyOnceWith(2, 2);
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(animate).toHaveBeenCalled();
  fireEvent.blur(area);
  expect(cancel).toHaveBeenCalled();
});

it("does no tracking with reduced motion or after unmount", () => {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  vi.spyOn(window, "matchMedia").mockReturnValue({ ...query, matches: true });
  const { area, animate, measure, unmount } = mountEffect();
  fireEvent.input(area, { inputType: "insertText", data: "a" });
  vi.advanceTimersToNextFrame();
  expect(animate).not.toHaveBeenCalled();
  expect(measure).not.toHaveBeenCalled();
  unmount();
  vi.restoreAllMocks();
  const next = mountEffect();
  fireEvent.input(next.area, { inputType: "insertText", data: "a" });
  next.unmount();
  vi.advanceTimersToNextFrame();
  expect(next.measure).not.toHaveBeenCalled();
});

it("uses one edge pulse when native caret geometry is unavailable", () => {
  const { area, animate, measure } = mountEffect();
  Object.assign(area, { createValueRange: undefined });
  fireEvent.input(area, { inputType: "insertText", data: "a" });
  vi.advanceTimersToNextFrame();
  expect(animate).toHaveBeenCalledTimes(1);
  expect(measure).not.toHaveBeenCalled();
});

it("measures after the field scrolls to a newly inserted line", () => {
  const { area, animate, measure, cancel } = mountEffect();
  fireEvent.input(area, { inputType: "insertText", data: "字" });
  fireEvent.scroll(area);
  vi.advanceTimersToNextFrame();
  expect(measure).toHaveBeenCalledTimes(1);
  expect(animate).toHaveBeenCalledTimes(2);
  fireEvent.scroll(area);
  expect(cancel).toHaveBeenCalled();
});
