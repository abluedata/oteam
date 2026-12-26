import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import HitlApprovalCard from "./HitlApprovalCard";

describe("HitlApprovalCard", () => {
  it("offers only one-off decisions when a tool guard requires a person", () => {
    render(
      <HitlApprovalCard
        actions={[{ name: "execute", requires_explicit_approval: true }]}
        status="pending"
        onDecision={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it.each([
    ["bot", "Delete expert"],
    ["group", "Delete group"],
  ])("requires a one-time decision for a %s deletion", (kind, label) => {
    const decision = vi.fn();
    render(
      <HitlApprovalCard
        actions={[
          { name: "octop_bot_delete", args: { kind, resource_id: "test-id" } },
        ]}
        status="pending"
        onDecision={decision}
      />,
    );
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText("test-id")).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(decision).toHaveBeenCalledWith([
      expect.objectContaining({ type: "reject" }),
    ]);
  });

  it("does not dump raw JSON arguments", () => {
    render(
      <HitlApprovalCard
        actions={[
          {
            name: "browser_use",
            args: { action: "dom_tree", level: "interactive" },
          },
        ]}
        status="pending"
        onDecision={vi.fn()}
      />,
    );

    expect(
      screen.getByText("Read the interactive structure of the current page"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/"action"/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\{\s*"action"/)).not.toBeInTheDocument();
    expect(document.querySelector("svg")).toBeTruthy();
  });

  it("approves and rejects through the decision callback", async () => {
    const onDecision = vi.fn();
    render(
      <HitlApprovalCard
        actions={[{ name: "execute", args: { command: "ls" } }]}
        status="pending"
        onDecision={onDecision}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onDecision).toHaveBeenCalledWith([{ type: "approve" }]);

    fireEvent.click(
      screen.getByRole("button", { name: "Allow for this chat" }),
    );
    expect(onDecision).toHaveBeenCalledWith([{ type: "approve" }], {
      mode: "allow_tools",
      tools: ["execute"],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Allow all tools in this chat" }),
    );
    expect(onDecision).toHaveBeenCalledWith([{ type: "approve" }], {
      mode: "allow_all",
    });

    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onDecision).toHaveBeenCalledWith([
      { type: "reject", message: "Rejected by user" },
    ]);
  });

  it("uses plural allow copy when several tools are waiting", async () => {
    render(
      <HitlApprovalCard
        actions={[
          { name: "execute", args: { command: "ls" } },
          { name: "write_file", args: { path: "a.txt" } },
        ]}
        status="pending"
        onDecision={vi.fn()}
      />,
    );

    expect(
      screen.getByTitle("Allow these tools for this chat"),
    ).toBeInTheDocument();
  });

  it("shows the session policy after approval", () => {
    const { rerender } = render(
      <HitlApprovalCard
        actions={[{ name: "execute", args: { command: "ls" } }]}
        status="approved"
        resolution="allow_all"
      />,
    );
    expect(screen.getByText("Allowed all for this chat")).toBeInTheDocument();

    rerender(
      <HitlApprovalCard
        actions={[{ name: "execute", args: { command: "ls" } }]}
        status="approved"
        resolution="allow_tool"
      />,
    );
    expect(
      screen.getByText("Allowed this tool for this chat"),
    ).toBeInTheDocument();
  });

  it("does not treat a pending card without a callback as rejected", () => {
    render(
      <HitlApprovalCard
        actions={[{ name: "execute", args: { command: "ls" } }]}
        status="pending"
      />,
    );

    expect(screen.queryByText("Rejected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
