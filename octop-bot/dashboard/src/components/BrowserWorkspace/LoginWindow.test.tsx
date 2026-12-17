import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { placement, LoginWindow } from "./LoginWindow";
vi.mock("../../utils/desktopBridge", () => ({ isDesktopShell: () => true }));
it("keeps the right edge aligned and reserves a header on a narrow dock", () => {
  expect(
    placement(
      { x: 0, y: 0, width: 1280, height: 800 },
      { left: 814, top: 165, right: 1280, bottom: 800 },
    ),
  ).toEqual({ left: 308, top: 165, width: 972, height: 635 });
});
it("keeps the native window inside a large dock on a second display", () => {
  expect(
    placement(
      { x: -1800, y: 50, width: 1700, height: 980 },
      { left: 600, top: 145, right: 1650, bottom: 920 },
    ),
  ).toEqual({ left: -1200, top: 195, width: 1050, height: 775 });
});
it("moves only after a human click and never renders credentials or an image", () => {
  const move = vi.fn();
  const { container } = render(
    <LoginWindow busy={false} move={move} redirected />,
  );
  expect(move).not.toHaveBeenCalled();
  expect(container.querySelector("img,input,iframe,textarea")).toBeNull();
  fireEvent.click(screen.getByRole("button"));
  expect(move).toHaveBeenCalledTimes(1);
});
