import { describe, expect, it } from "vitest";

import {
  changeBoard,
  type GoalBoardState,
  MAX_GOAL_TITLE_LENGTH,
  newGoalOf,
  startedSessionIdOf,
} from "./changes";
import type { Goal, GoalState } from "./model";

const NOW = "2026-11-25T22:00:00.000Z";

const goal = (
  id: string,
  state: GoalState,
  extra: Partial<Goal> = {},
): Goal => ({
  activity: [],
  createdAt: "2026-11-25T20:00:00.000Z",
  description: "",
  id,
  labels: [],
  needs: [],
  path: "goals",
  priority: "normal",
  reviewerIds: [],
  sessionIds: [],
  state,
  title: id,
  updatedAt: "2026-11-25T21:00:00.000Z",
  watcherIds: [],
  ...extra,
});

const board = (...goals: readonly Goal[]): GoalBoardState => ({
  goals,
  now: NOW,
  sessions: {},
});

const find = (state: GoalBoardState, id: string) =>
  state.goals.find((other) => other.id === id);

describe("changeBoard", () => {
  it("starts a ready goal in one step: a running Session for it, then the claim", () => {
    const ready = goal("g", "ready", {
      assigneeId: "agent-1",
      projectId: "pantry",
    });
    const after = changeBoard(board(ready), {
      actor: "person-alex",
      goalId: "g",
      kind: "start",
    });
    const sessionId = startedSessionIdOf(ready);
    expect(find(after, "g")).toMatchObject({
      sessionId,
      sessionIds: [sessionId],
      state: "claimed",
      updatedAt: NOW,
    });
    expect(after.sessions[sessionId]).toMatchObject({
      projectId: "pantry",
      status: "running",
      title: "g",
    });
    expect(find(after, "g")?.activity.at(-1)?.text).toBe(
      "Started a Session and claimed the goal",
    );
  });

  it("leaves the board unchanged for an action the goal does not allow", () => {
    const before = board(goal("g", "waiting", { assigneeId: "agent-1" }));
    expect(
      changeBoard(before, { actor: "person-alex", goalId: "g", kind: "start" }),
    ).toBe(before);
    expect(
      changeBoard(before, {
        actor: "person-alex",
        goalId: "missing",
        kind: "cancel",
      }),
    ).toBe(before);
  });

  it("turns the goals waiting on a completed goal ready once every need completed", () => {
    const after = changeBoard(
      board(
        goal("a", "claimed", { sessionId: "s" }),
        goal("b", "completed"),
        goal("c", "waiting", { needs: ["a", "b"] }),
        goal("d", "waiting", { needs: ["a", "x"] }),
        goal("x", "ready"),
      ),
      { actor: "person-alex", goalId: "a", kind: "complete" },
    );
    expect(after.goals.map(({ id, state }) => [id, state])).toEqual([
      ["a", "completed"],
      ["b", "completed"],
      ["c", "ready"],
      ["d", "waiting"],
      ["x", "ready"],
    ]);
    expect(find(after, "a")?.sessionId).toBeUndefined();
  });

  it("cancels an open goal and reopens it as ready or waiting by its needs", () => {
    const cancelled = changeBoard(
      board(goal("a", "ready"), goal("b", "ready", { needs: ["a"] })),
      {
        actor: "person-alex",
        goalId: "b",
        kind: "cancel",
      },
    );
    expect(find(cancelled, "b")?.state).toBe("cancelled");
    const reopened = changeBoard(cancelled, {
      actor: "person-alex",
      goalId: "b",
      kind: "reopen",
    });
    expect(find(reopened, "b")?.state).toBe("waiting");
  });

  it("clears a failed goal's reason when it reopens", () => {
    const after = changeBoard(
      board(goal("f", "failed", { reason: "Token rejected" })),
      {
        actor: "person-alex",
        goalId: "f",
        kind: "reopen",
      },
    );
    expect(find(after, "f")).toMatchObject({
      reason: undefined,
      state: "ready",
    });
  });
});

describe("newGoalOf", () => {
  it("takes the first line as the title and the rest as the description", () => {
    expect(
      newGoalOf({
        actorId: "person-alex",
        id: "n",
        now: NOW,
        projectId: "pantry",
        text: "  Ship it \nwith notes\n",
      }),
    ).toMatchObject({
      description: "with notes",
      path: "projects/pantry/goals",
      projectId: "pantry",
      state: "ready",
      title: "Ship it",
    });
  });

  it("cuts the title to the protocol bound and refuses blank text", () => {
    expect(
      newGoalOf({
        actorId: "person-alex",
        id: "n",
        now: NOW,
        text: "x".repeat(200),
      })?.title,
    ).toHaveLength(MAX_GOAL_TITLE_LENGTH);
    expect(
      newGoalOf({ actorId: "person-alex", id: "n", now: NOW, text: " \n " }),
    ).toBeUndefined();
  });

  it("adds a goal to the board", () => {
    const added = newGoalOf({
      actorId: "person-alex",
      id: "n",
      now: NOW,
      text: "New",
    });
    expect(added).toBeDefined();
    if (added === undefined) return;
    expect(changeBoard(board(), { goal: added, kind: "add" }).goals).toEqual([
      added,
    ]);
  });
});

describe("set-people", () => {
  it("replaces one role's principals and logs who changed it", () => {
    const before = board(goal("g", "ready"));
    const assigned = changeBoard(before, {
      actor: "person-noor",
      goalId: "g",
      ids: ["team-mobile"],
      kind: "set-people",
      role: "assignee",
    });
    const watched = changeBoard(assigned, {
      actor: "person-noor",
      goalId: "g",
      ids: ["person-sam", "agent-triage"],
      kind: "set-people",
      role: "watchers",
    });
    expect(watched.goals[0]).toMatchObject({
      assigneeId: "team-mobile",
      reviewerIds: [],
      watcherIds: ["person-sam", "agent-triage"],
    });
    expect(
      watched.goals[0]?.activity.map(
        ({ actorId, text }) => `${actorId}: ${text}`,
      ),
    ).toEqual([
      "person-noor: Changed the assignee",
      "person-noor: Changed the watchers",
    ]);
    const cleared = changeBoard(watched, {
      actor: "person-noor",
      goalId: "g",
      ids: [],
      kind: "set-people",
      role: "assignee",
    });
    expect(cleared.goals[0]?.assigneeId).toBeUndefined();
  });
});
