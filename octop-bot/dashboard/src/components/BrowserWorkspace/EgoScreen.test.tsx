import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import EgoScreen from "./EgoScreen";
import type { EgoSession } from "../../api/modules/egoBrowser";
const frame = vi.hoisted(() =>
  vi.fn(async () => ({ image: "aA==", mime: "image/png" })),
);
vi.mock("../../api/modules/egoBrowser", () => ({ egoApi: { frame } }));
it("renders a passive preview and drops the frame on handoff", async () => {
  const session = {
    state: "ready",
    session_id: "s",
    name: "demo",
    access: "control",
  } as EgoSession;
  const { rerender } = render(<EgoScreen session={session} busy={false} />);
  const img = await screen.findByRole("img", { name: "demo" });
  expect(img.tabIndex).toBe(-1);
  expect(screen.queryByRole("textbox")).toBeNull();
  rerender(
    <EgoScreen session={{ ...session, state: "manual" }} busy={false} />,
  );
  expect(screen.queryByRole("img")).toBeNull();
  expect(frame).toHaveBeenCalledTimes(1);
});
