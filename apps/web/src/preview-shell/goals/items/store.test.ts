import { describe, expect, it } from "vitest";

import {
  type Filed,
  type FiledTasks,
  filedWith,
  retriedWith,
  settledWith,
} from "./store";

const filedOf = (goalId: string): Filed => ({
  assigneeId: "agent_one",
  goalId,
  status: "filed",
  text: "The Node refused the request.",
  title: `Task ${goalId}`,
});

const sameAgain = () => {
  /* The same assignment again: never run here. */
};

const FIRST = { attempt: 1, goalId: "task_a" };
const SECOND = { attempt: 2, goalId: "task_a" };

describe("filed tasks", () => {
  it("settles a Retry's late answer on its own task alone, so a newer task's notice stays", () => {
    const pending = filedWith(
      retriedWith(filedWith({}, filedOf("task_a")), FIRST),
      filedOf("task_b"),
    );
    const settled = settledWith(pending, FIRST, { status: "done" });
    expect(Object.keys(settled)).toEqual(["task_b"]);
    expect(settled.task_b).toEqual(filedOf("task_b"));
  });

  it("ignores an answer to a Retry that no longer owns its task's entry", () => {
    const pending = retriedWith(filedWith({}, filedOf("task_a")), FIRST);
    const replaced = filedWith(pending, filedOf("task_a"));
    expect(settledWith(replaced, FIRST, { status: "done" })).toBe(replaced);
  });

  it("keeps the same assignment of a Retry the Node never answered after a refusal, and starts no second Retry while one waits", () => {
    const refused: FiledTasks = filedWith({}, filedOf("task_a"));
    const pending = retriedWith(refused, FIRST);
    expect(retriedWith(pending, SECOND)).toBe(pending);
    const lost = settledWith(pending, FIRST, {
      again: sameAgain,
      goalId: "task_a",
      status: "filed",
      text: "The Node did not answer.",
    });
    expect(lost.task_a).toMatchObject({ again: sameAgain, goalId: "task_a" });
    expect(lost.task_a?.attempt).toBeUndefined();
    const refusedAgain = settledWith(retriedWith(lost, SECOND), SECOND, {
      status: "failed",
      text: "Busy.",
    });
    expect(refusedAgain.task_a).toEqual({
      ...filedOf("task_a"),
      text: "Busy.",
    });
  });
});
