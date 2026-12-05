import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GoalProgress } from "./GroupForms";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("GoalProgress", () => {
  it("shows each task's checks, the failed detail and the fix rounds used", () => {
    render(
      <GoalProgress
        bots={[
          {
            agent_id: "writer",
            name: "Writer",
            is_main: false,
            is_private: false,
          },
        ]}
        goal={{
          title: "Notes",
          criteria: "done",
          status: "active",
          stages: [
            {
              id: "s1",
              title: "Write",
              status: "active",
              evidence: "",
              tasks: [
                {
                  id: "t1",
                  assignee_id: "writer",
                  task: "Write notes.md",
                  deliverables: [{ id: "f", path: "notes.md", kind: "md" }],
                  checks: [
                    { id: "e", kind: "exists", deliverable: "f" },
                    { id: "s", kind: "sections", deliverable: "f" },
                  ],
                  max_fix_rounds: 2,
                  status: "fixing",
                  fix_rounds: 1,
                  failures: ["notes.md is missing sections: Risks"],
                  results: [
                    { check_id: "e", passed: true, detail: "" },
                    {
                      check_id: "s",
                      passed: false,
                      detail: "notes.md is missing sections: Risks",
                    },
                  ],
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("Writer")).toBeInTheDocument();
    expect(screen.getByText("botGoal.task_fixing")).toBeInTheDocument();
    expect(screen.getByText("botGoal.fixRounds")).toBeInTheDocument();
    const failed = screen
      .getAllByRole("listitem")
      .find((item) => item.getAttribute("data-passed") === "false");
    expect(failed).toHaveTextContent("✗ botGoal.check_sections · notes.md");
    expect(
      screen.getAllByText(/notes.md is missing sections: Risks/).length,
    ).toBeGreaterThan(0);
  });
});
