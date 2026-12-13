import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  goalRepoGrantsApi,
  type RepoGrantsOverview,
} from "../../../api/modules/octopBot/controlledGoals";
import {
  ControlledExecutionFields,
  createDefaultControlledOptions,
} from "../modals/ControlledExecutionFields";
import { GoalRepoGrantsPanel } from "./GoalRepoGrantsPanel";

const sampleOverview: RepoGrantsOverview = {
  group_id: "g-multi",
  goal_revoked: false,
  repos: [
    {
      source_id: "src-fe",
      name: "frontend-web",
      source_type: "local_dir",
      allowed_action: "write",
      revoked: false,
      revoked_at: null,
      write_count: 1,
      writes: [
        {
          write_id: "w-1",
          group_id: "g-multi",
          run_id: "r-1",
          step_id: "s-1",
          source_id: "src-fe",
          agent_id: "ai-executor",
          actor_user_id: 1,
          rel_path: "src/App.tsx",
          operation: "update",
          before_sha256: "aaaa1111",
          after_sha256: "bbbb22223333",
          bytes_written: 120,
          created_at: 1765580000,
        },
      ],
    },
    {
      source_id: "src-be",
      name: "backend-api",
      source_type: "local_dir",
      allowed_action: "read",
      revoked: false,
      revoked_at: null,
      write_count: 0,
      writes: [],
    },
  ],
  pending_requests: [
    {
      request_id: "req-1",
      group_id: "g-multi",
      run_id: "r-1",
      source_id: "src-be",
      source_name: "backend-api",
      agent_id: "ai-executor",
      rel_path: "api/orders.py",
      reason: "需要新增订单状态接口",
      status: "pending",
      decided_by: null,
      created_at: 1765580010,
      decided_at: null,
    },
  ],
};

describe("GoalRepoGrantsPanel & ControlledExecutionFields per-repo grants", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders per-repo badges, written files manifest, single-repo revocation receipt, and approves blocked write request", async () => {
    const listSpy = vi
      .spyOn(goalRepoGrantsApi, "list")
      .mockResolvedValue(sampleOverview);
    const revokeSpy = vi
      .spyOn(goalRepoGrantsApi, "revokeWrite")
      .mockResolvedValue({
        group_id: "g-multi",
        source_id: "src-fe",
        allowed_action: "read",
        revoked: false,
        revoked_at: null,
        written_files: sampleOverview.repos[0].writes,
      });
    const decideSpy = vi
      .spyOn(goalRepoGrantsApi, "decideWriteRequest")
      .mockResolvedValue({
        ...sampleOverview.pending_requests[0],
        status: "approved",
        decided_by: 1,
        decided_at: 1765580020,
      });

    render(
      <GoalRepoGrantsPanel
        groupId="g-multi"
        isOwner={true}
        canDecide={true}
        goalRevoked={false}
      />,
    );

    expect(await screen.findByText("frontend-web")).toBeInTheDocument();
    expect(screen.getByText("backend-api")).toBeInTheDocument();
    expect(screen.getByText("src/App.tsx")).toBeInTheDocument();
    expect(screen.getByText(/api\/orders\.py/)).toBeInTheDocument();

    // Approve blocked read-only repo write request
    fireEvent.click(screen.getByTestId("approve-write-req-req-1"));
    await waitFor(() =>
      expect(decideSpy).toHaveBeenCalledWith("g-multi", "req-1", true),
    );

    // Revoke single writable repo and inspect written files receipt
    fireEvent.click(screen.getByTestId("revoke-repo-write-src-fe"));
    const confirmBtn = await screen.findByRole("button", { name: /确\s*认/ });
    fireEvent.click(confirmBtn);

    await waitFor(() =>
      expect(revokeSpy).toHaveBeenCalledWith("g-multi", "src-fe", false),
    );
    expect(await screen.findByTestId("repo-revoke-receipt")).toHaveTextContent(
      "src/App.tsx",
    );
    expect(listSpy).toHaveBeenCalled();
  });

  it("lets owner set per-repo read/write permissions in ControlledExecutionFields for local_dir sources", () => {
    const onChange = vi.fn();
    const options = {
      ...createDefaultControlledOptions(true),
      source_ids: ["src-fe", "src-remote"],
      source_permissions: { "src-fe": "read" as const },
    };

    render(
      <ControlledExecutionFields
        enabled={true}
        onToggle={vi.fn()}
        options={options}
        onChange={onChange}
        hasTeam={true}
        availableRoles={[]}
        codeSources={[
          {
            source_id: "src-fe",
            name: "frontend-web",
            source_type: "local_dir",
            location: "/repo/fe",
            default_branch: "main",
            subdir: "",
            status: "ready",
            created_at: 1,
            updated_at: 1,
          },
          {
            source_id: "src-remote",
            name: "remote-git",
            source_type: "git_url",
            location: "https://example.com/repo.git",
            default_branch: "main",
            subdir: "",
            status: "ready",
            created_at: 1,
            updated_at: 1,
          },
        ]}
      />,
    );

    expect(
      screen.getByTestId("controlled-repo-permissions"),
    ).toBeInTheDocument();
    const feRow = screen.getByTestId("repo-perm-row-src-fe");
    const writeRadio = feRow.querySelector('input[value="write"]');
    expect(writeRadio).not.toBeDisabled();
    fireEvent.click(writeRadio as HTMLElement);
    expect(onChange).toHaveBeenCalledWith({
      source_permissions: { "src-fe": "write" },
    });

    const remoteRow = screen.getByTestId("repo-perm-row-src-remote");
    const remoteWrite = remoteRow.querySelector('input[value="write"]');
    expect(remoteWrite).toBeDisabled();
  });
});
