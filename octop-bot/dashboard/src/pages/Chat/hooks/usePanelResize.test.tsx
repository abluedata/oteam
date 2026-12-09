import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePanelResize } from "./usePanelResize";

function DockResizeHarness({
  onPersist,
}: {
  onPersist: (sizes: { rightWidth: number; bottomHeight: number }) => void;
}) {
  const { panelSizes, isResizing, handleResizeStart } = usePanelResize(
    { rightWidth: 420, bottomHeight: 320 },
    onPersist,
  );
  return (
    <div>
      <div
        data-testid="resizer"
        onPointerDown={(e) => handleResizeStart(e, "horizontal")}
      />
      <div data-testid="keep-alive-wrapper" style={{ display: "contents" }}>
        <div
          data-dock-panel=""
          data-testid="dock-panel"
          style={{ width: panelSizes.rightWidth }}
        >
          {isResizing ? "resizing" : "idle"}
        </div>
      </div>
    </div>
  );
}

describe("usePanelResize", () => {
  it("targets the inner [data-dock-panel] inside a display:contents keep-alive wrapper", () => {
    const onPersist = vi.fn();
    render(<DockResizeHarness onPersist={onPersist} />);

    const resizer = screen.getByTestId("resizer");
    const wrapper = screen.getByTestId("keep-alive-wrapper");
    const panel = screen.getByTestId("dock-panel");

    fireEvent(
      resizer,
      new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 600,
      }),
    );

    expect(wrapper.getAttribute("data-dock-resizing")).toBeNull();
    expect(panel.getAttribute("data-dock-resizing")).toBe("1");

    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    }) as typeof window.requestAnimationFrame;

    try {
      fireEvent(
        document,
        new MouseEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          clientX: 520,
        }),
      );
      expect(rafCallbacks.length).toBeGreaterThan(0);
      rafCallbacks.shift()?.(16);

      expect(wrapper.style.width).toBe("");
      expect(panel.style.width).toBe("500px");
      expect(onPersist).not.toHaveBeenCalled();

      fireEvent(
        document,
        new MouseEvent("pointerup", {
          bubbles: true,
          cancelable: true,
        }),
      );
    } finally {
      window.requestAnimationFrame = origRaf;
    }

    expect(panel.getAttribute("data-dock-resizing")).toBeNull();
    expect(onPersist).toHaveBeenCalledWith({
      rightWidth: 500,
      bottomHeight: 320,
    });
  });
});
