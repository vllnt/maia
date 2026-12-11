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
  sessionIds: [],
  state,
  title: id,
  updatedAt: "2026-11-25T21:00:00.000Z",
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
      "Started a Session and claimed the task",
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

  it("files a new task in triage at its priority when asked", () => {
    expect(
      newGoalOf({
        actorId: "person-alex",
        id: "n",
        now: NOW,
        priority: "high",
        text: "Triage me",
        triage: true,
      }),
    ).toMatchObject({ priority: "high", state: "triage" });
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

describe("assign, update and accept", () => {
  it("assigns a person or an Agent, returns the task to the pool, and logs who changed it", () => {
    const assigned = changeBoard(board(goal("g", "ready")), {
      actor: "person-noor",
      assigneeId: "person-sam",
      goalId: "g",
      kind: "assign",
    });
    expect(assigned.goals[0]?.assigneeId).toBe("person-sam");
    const pooled = changeBoard(assigned, {
      actor: "person-noor",
      goalId: "g",
      kind: "assign",
    });
    expect(pooled.goals[0]?.assigneeId).toBeUndefined();
    expect(
      pooled.goals[0]?.activity.map(
        ({ actorId, text }) => `${actorId}: ${text}`,
      ),
    ).toEqual([
      "person-noor: Changed the assignee",
      "person-noor: Changed the assignee",
    ]);
  });

  it("updates the text (first line the title) and the priority", () => {
    const after = changeBoard(board(goal("g", "ready")), {
      actor: "person-noor",
      goalId: "g",
      kind: "update",
      priority: "urgent",
      text: "Ship it\n\nWith the notes",
    });
    expect(after.goals[0]).toMatchObject({
      description: "With the notes",
      priority: "urgent",
      title: "Ship it",
      updatedAt: NOW,
    });
  });

  it("accepts a triage task into the backlog, ready or waiting by its needs", () => {
    const after = changeBoard(
      board(
        goal("a", "triage"),
        goal("b", "blocked", { needs: ["c"] }),
        goal("c", "ready"),
      ),
      { actor: "person-noor", goalId: "a", kind: "accept" },
    );
    expect(find(after, "a")?.state).toBe("ready");
    expect(
      find(
        changeBoard(after, {
          actor: "person-noor",
          goalId: "b",
          kind: "accept",
        }),
        "b",
      )?.state,
    ).toBe("waiting");
  });
});
