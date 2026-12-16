import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  ResizableSessionPanes,
  resizeSessionPair,
} from "./ResizableSessionPanes";

beforeEach(() => localStorage.clear());

it("changes only the two panes touching a divider", () => {
  const resized = resizeSessionPair([0.4, 0.4, 0.2], 0, 0.8, 0.2);
  expect(resized[0]).toBeCloseTo(0.6);
  expect(resized[1]).toBeCloseTo(0.2);
  expect(resized[2]).toBe(0.2);
});

it("supports keyboard resizing, restores on reopen and resets on double click", () => {
  const panes = [
    { id: "a", content: <div>A</div> },
    { id: "b", content: <div>B</div> },
  ];
  const mount = () =>
    render(<ResizableSessionPanes direction="horizontal" panes={panes} />);
  const { unmount } = mount();
  const divider = screen.getByRole("separator");
  fireEvent.keyDown(divider, { key: "ArrowRight" });
  expect(divider.getAttribute("aria-valuenow")).toBe("54");
  unmount();
  mount();
  const restored = screen.getByRole("separator");
  expect(restored.getAttribute("aria-valuenow")).toBe("54");
  fireEvent.doubleClick(restored);
  expect(restored.getAttribute("aria-valuenow")).toBe("50");
});

it("drags a horizontal split without reordering pane content", () => {
  const panes = [
    { id: "a", content: <div>A</div> },
    { id: "b", content: <div>B</div> },
  ];
  render(<ResizableSessionPanes direction="horizontal" panes={panes} />);
  const row = screen.getByTestId("sessions-split-row");
  Object.defineProperty(row, "clientWidth", {
    configurable: true,
    value: 1007,
  });
  const divider = screen.getByRole("separator");
  Object.defineProperty(divider, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  const pointer = (type: string, x: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      clientX: x,
    });
    Object.defineProperty(event, "pointerId", { value: 1 });
    fireEvent(divider, event);
  };
  pointer("pointerdown", 500);
  pointer("pointermove", 620);
  pointer("lostpointercapture", 620);
  expect(divider.getAttribute("aria-valuenow")).toBe("62");
  expect(
    screen.getByText("A").compareDocumentPosition(screen.getByText("B")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
