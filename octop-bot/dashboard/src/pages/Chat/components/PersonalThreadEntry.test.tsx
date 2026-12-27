import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PersonalThreadEntry from "./PersonalThreadEntry";

const personal = vi.hoisted(() => vi.fn());
vi.mock("../../../api/modules/octopThreads", () => ({
  octopThreadsApi: { personal },
}));

function CurrentRoute() {
  const location = useLocation();
  return <output>{location.pathname}</output>;
}

function page(id: string) {
  return (
    <MemoryRouter
      initialEntries={[{ pathname: "/chat/o", state: { newChat: true } }]}
    >
      <Routes>
        <Route
          path="/chat/:agent"
          element={
            <PersonalThreadEntry
              agentId={id}
              agentName={id === "o" ? "星海" : "远山"}
            />
          }
        />
        <Route path="/chat/:agent/:thread" element={null} />
      </Routes>
      <CurrentRoute />
    </MemoryRouter>
  );
}

describe("PersonalThreadEntry", () => {
  beforeEach(() => {
    personal.mockReset();
  });

  it("waits for a confirmed personal chat before requesting any thread", () => {
    render(
      <MemoryRouter>
        <PersonalThreadEntry agentId={null} agentName="通用助手" />
      </MemoryRouter>,
    );
    expect(screen.getByText(/通用助手/)).toBeVisible();
    expect(personal).not.toHaveBeenCalled();
  });

  it("names the latest destination while waiting for the server", () => {
    personal.mockReturnValue(new Promise(() => {}));
    const view = render(page("o"));
    expect(screen.getByText(/星海/)).toBeInTheDocument();
    view.rerender(page("other"));
    expect(screen.getByText(/远山/)).toBeInTheDocument();
    expect(screen.queryByText(/星海/)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("uses the server's private thread even with an old new-chat shortcut", async () => {
    personal.mockResolvedValue({ thread_id: "fixed" });
    render(page("o"));
    expect(await screen.findByText("/chat/o/fixed")).toBeVisible();
    expect(personal).toHaveBeenCalledWith("o");
    expect(personal).toHaveBeenCalledTimes(1);
  });

  it("keeps a retryable entry instead of opening a different blank conversation on error", async () => {
    personal
      .mockRejectedValueOnce(new Error("private server detail"))
      .mockResolvedValue({ thread_id: "restored" });
    render(page("o"));
    expect(await screen.findByText("无法打开对话")).toBeVisible();
    expect(screen.queryByText("private server detail")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("/chat/o/restored")).toBeVisible();
  });

  it("drops the old response after an account or assistant change", async () => {
    let resolve!: (v: { thread_id: string }) => void;
    personal
      .mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      )
      .mockResolvedValue({ thread_id: "second" });
    const view = render(page("o"));
    view.rerender(page("other"));
    await waitFor(() =>
      expect(screen.getByText("/chat/other/second")).toBeVisible(),
    );
    await act(async () => resolve({ thread_id: "stale" }));
    expect(screen.getByText("/chat/other/second")).toBeVisible();
  });
});
