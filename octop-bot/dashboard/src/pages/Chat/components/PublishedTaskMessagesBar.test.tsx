import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { PublishedTaskMessagesBar } from "./PublishedTaskMessagesBar";

const sampleTask: LinkedTaskMessage = {
  link_id: 1,
  group_id: "goal-42",
  source_kind: "chat_thread",
  source_id: "thread-1",
  agent_id: "main",
  title: "重构登录回调鉴权",
  workspace_id: "ws-default",
  project_id: "oteam",
  status: "waiting",
  generation: 2,
  requirements_version: 1,
  decider_id: 1,
  revoked: false,
  run_id: "run-99",
  pending: [
    {
      pending_id: "p-1",
      kind: "prototype",
      seat_id: "owner",
      assignee_id: 1,
      revision: 1,
      summary: "确认登录回调改造方案原型",
      expires_at: 0,
      can_act: true,
    },
  ],
  created_at: 1765580000,
};

describe("PublishedTaskMessagesBar", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders nothing for ordinary conversations with no published tasks", () => {
    const { container } = render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[]}
          loading={false}
          onRefresh={vi.fn()}
          onOpenDetail={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders approval controls on published tasks and submits confirm_prototype", async () => {
    const commandSpy = vi.spyOn(desktopApi, "command").mockResolvedValue({
      target_type: "team_task",
      target_id: "goal-42",
      run_id: "run-99",
      generation: 2,
      requirements_version: 1,
      status: "running",
      command_id: "cmd-1",
      kind: "confirm_prototype",
      received_at: 1765580010,
    });
    const onRefresh = vi.fn();
    const onOpenDetail = vi.fn();

    render(
      <MemoryRouter>
        <PublishedTaskMessagesBar
          items={[sampleTask]}
          loading={false}
          onRefresh={onRefresh}
          onOpenDetail={onOpenDetail}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("重构登录回调鉴权")).toBeInTheDocument();
    expect(screen.getByText("确认登录回调改造方案原型")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: /confirm_prototype|确认原型|approve|批\s*准/i,
      }),
    );
    expect(commandSpy).not.toHaveBeenCalled();
    await screen.findByText(/approveConfirmTitle|确认执行/i);
    const confirmBtns = screen.getAllByRole("button", {
      name: /confirm_prototype|确认原型|approve|批\s*准/i,
    });
    expect(confirmBtns.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);
    await waitFor(() =>
      expect(commandSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          target_type: "team_task",
          target_id: "goal-42",
          run_id: "run-99",
          kind: "confirm_prototype",
          pending_id: "p-1",
          seat_id: "owner",
          revision: 1,
        }),
      ),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /openDetail|查看详情/i }),
    );
    expect(onOpenDetail).toHaveBeenCalledWith("goal-42");
  });
});
