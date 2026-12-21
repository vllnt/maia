import type { BoardTaskSummary } from "@maiaos/sdk";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { GoalOutcome } from "../../../preview-shell/goals";
import { type LiveSnapshot, workspacesOf } from "../..";

import { goalIdOf, goalSourceOf, refusalOf, runGoal } from "./goals";
import { runningCommand } from "./testing/command";

const AT = "2026-11-23T08:00:00.000Z";

const task: BoardTaskSummary = {
  author: { id: "actor_operator", kind: "person" },
  createdAt: AT,
  id: "task_one",
  labels: [],
  ownedBy: "board",
  path: "goals",
  priority: "normal",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  title: "Ship the release notes",
  updatedAt: AT,
  workspaceId: "workspace_one",
};

const live: LiveSnapshot = {
  boards: [
    { projectId: "project_one", tasks: [task], workspaceId: "workspace_one" },
  ],
  byProject: new Map(),
  projects: [{ id: "project_one", name: "One" }],
  readAt: 0,
};

const REFUSED = { text: "The Node refused it." };

describe("goalIdOf", () => {
  it("names the goal the address opens while the Node holds it", () => {
    expect(goalIdOf("/preview/w/home/tasks/task_one", live)).toBe("task_one");
  });

  it("names none for a goal the Node does not hold, before its boards, or off a goal", () => {
    expect(goalIdOf("/preview/w/home/tasks/task_gone", live)).toBeUndefined();
    expect(
      goalIdOf("/preview/w/home/tasks/task_one", {
        ...live,
        boards: undefined,
      }),
    ).toBeUndefined();
    expect(goalIdOf("/preview/w/home/tasks/task_one")).toBeUndefined();
    expect(goalIdOf("/preview/w/home", live)).toBeUndefined();
  });
});

describe("refusalOf", () => {
  it("tells a refused change as failed, a filed task as filed, and sends again only an assignment the Node never answered", () => {
    const sentAgain: unknown[] = [];
    const sendAgain = (retry: unknown) => {
      sentAgain.push(retry);
    };
    expect(refusalOf(REFUSED, sendAgain)).toEqual({
      status: "failed",
      text: REFUSED.text,
    });
    expect(refusalOf({ ...REFUSED, filed: "task_one" }, sendAgain)).toEqual({
      goalId: "task_one",
      status: "filed",
      text: REFUSED.text,
    });
    const unanswered = refusalOf(
      {
        ...REFUSED,
        again: Effect.fail(REFUSED),
        filed: "task_one",
        unanswered: true,
      },
      sendAgain,
    );
    expect(unanswered).toMatchObject({ goalId: "task_one", status: "filed" });
    if (unanswered.status === "filed")
      unanswered.again?.(() => {
        // The test reads what reached `sendAgain`.
      });
    expect(sentAgain).toHaveLength(1);
  });
});

describe("runGoal", () => {
  it("tells the caller a change the Node took, and reads the Node again", async () => {
    const page = runningCommand();
    const outcomes: GoalOutcome[] = [];
    runGoal(page)(Effect.void, (outcome) => outcomes.push(outcome));
    await page.settled();
    expect(outcomes).toEqual([{ status: "done" }]);
    expect(page.refreshes()).toBe(1);
  });

  it("tells the caller a refusal in the Node's words", async () => {
    const page = runningCommand();
    const outcomes: GoalOutcome[] = [];
    runGoal(page)(Effect.fail(REFUSED), (outcome) => outcomes.push(outcome));
    await page.settled();
    expect(outcomes).toEqual([{ status: "failed", text: REFUSED.text }]);
    expect(page.refreshes()).toBe(0);
  });

  it("reports a task filed whose assignment went unanswered, and its again sends the assignment once more", async () => {
    const page = runningCommand();
    const outcomes: GoalOutcome[] = [];
    let assignments = 0;
    const again = Effect.sync(() => {
      assignments += 1;
    });
    runGoal(page)(
      Effect.fail({ ...REFUSED, again, filed: "task_two", unanswered: true }),
      (outcome) => outcomes.push(outcome),
    );
    await page.settled();
    const [filed] = outcomes;
    expect(filed).toMatchObject({
      goalId: "task_two",
      status: "filed",
      text: REFUSED.text,
    });
    expect(page.refreshes()).toBe(1);
    if (filed?.status === "filed")
      filed.again?.((outcome) => outcomes.push(outcome));
    await page.settled();
    expect(assignments).toBe(1);
    expect(outcomes.at(-1)).toEqual({ status: "done" });
  });

  it("offers no again for a filed task whose assignment the Node refused", async () => {
    const page = runningCommand();
    const outcomes: GoalOutcome[] = [];
    runGoal(page)(
      Effect.fail({ ...REFUSED, again: Effect.void, filed: "task_two" }),
      (outcome) => outcomes.push(outcome),
    );
    await page.settled();
    expect(outcomes[0]).not.toHaveProperty("again");
  });
});

describe("goalSourceOf", () => {
  it("lists a Workspace's Projects, none for a Workspace the Node lacks, and says whether the host sends task updates", () => {
    const page = runningCommand();
    const source = goalSourceOf({
      ...page,
      canUpdate: false,
      live,
      submissions: new WeakMap(),
      transcripts: [],
    });
    expect(source.canUpdate).toBe(false);
    expect(source.projectsOf(workspacesOf(live)[0]?.id ?? "", [])).toEqual([
      { id: "project_one", name: "One" },
    ]);
    expect(source.projectsOf("workspace_none", [])).toEqual([]);
  });
});
