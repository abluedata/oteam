import { render, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import EgoScreen from "./EgoScreen";
import type { EgoSession } from "../../api/modules/egoBrowser";
vi.mock("../../api/modules/egoBrowser", () => ({
  egoApi: {
    frame: async () => ({
      frame_id: "f",
      image: "aA==",
      mime: "image/png",
      width: 1280,
      height: 800,
    }),
  },
}));
it.each(["view", "control"] as const)(
  "checks %s access and letterboxing before sending input",
  async (access) => {
    const session = {
      state: "manual",
      session_id: "s",
      name: "test",
      access,
    } as EgoSession;
    const send = vi.fn();
    render(<EgoScreen session={session} busy={false} send={send} />);
    const img = await screen.findByRole("img", { name: "test" });
    img.getBoundingClientRect = () => new DOMRect(0, 0, 560, 690);
    fireEvent.load(img);
    fireEvent.click(img, { clientX: 280, clientY: 100 });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(img, { clientX: 280, clientY: 345 });
    if (access === "view") expect(send).not.toHaveBeenCalled();
    else
      expect(send).toHaveBeenCalledWith("f", { op: "click", x: 640, y: 400 });
  },
);
