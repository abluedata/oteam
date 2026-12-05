import { describe, expect, it } from "vitest";
import type { GoalTask } from "../../api/modules/octopBot";
import { goalCallEstimate } from "./goalEstimate";

const task = (review: boolean, max_fix_rounds = 2): GoalTask => ({
  id: "t",
  assignee_id: "a",
  task: "x",
  deliverables: [],
  checks: [
    { id: "c", kind: "manual", text: "ok" },
    ...(review ? [{ id: "r", kind: "review" as const, reviewer_id: "b" }] : []),
  ],
  max_fix_rounds,
});

describe("goalCallEstimate", () => {
  it("matches the server's bound: member rounds, reviews, two admin turns per stage, one final", () => {
    expect(
      goalCallEstimate({
        title: "G",
        criteria: "c",
        status: "draft",
        stages: [
          {
            id: "s",
            title: "S",
            status: "pending",
            evidence: "",
            tasks: [task(false), task(true, 0)],
          },
        ],
      }),
    ).toBe(3 + 2 + 2 + 1);
  });
});
