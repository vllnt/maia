import { describe, expect, it } from "vitest";

import {
  actionsOf,
  ageOf,
  assignedToMeOf,
  columnOf,
  columnsOf,
  dependencyHintOf,
  filterGoals,
  goalCountsOf,
  labelOptionsOf,
  runningOf,
  startBlockerOf,
} from "./board";
import { type Goal, type GoalState, WORKSPACE_SCOPE } from "./model";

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

describe("columnOf", () => {
  it("puts waiting, ready and held goals in the backlog and claimed ones in progress", () => {
    expect(
      (
        [
          "waiting",
          "ready",
          "blocked",
          "claimed",
          "completed",
          "failed",
          "cancelled",
        ] as const
      ).map(columnOf),
    ).toEqual([
      "backlog",
      "backlog",
      "backlog",
      "in-progress",
      "done",
      "failed",
      "cancelled",
    ]);
  });
});

describe("columnsOf", () => {
  const goals = [
    goal("old", "ready", { createdAt: "2026-11-20T00:00:00.000Z" }),
    goal("urgent", "ready", { priority: "high" }),
    goal("run", "claimed"),
    goal("done-old", "completed", { updatedAt: "2026-11-21T00:00:00.000Z" }),
    goal("done-new", "completed", { updatedAt: "2026-11-25T00:00:00.000Z" }),
    goal("gone", "cancelled"),
  ];

  it("shows the four board columns, empty ones included, without cancelled goals", () => {
    const columns = columnsOf(goals);
    expect(
      columns.map((column) => [column.id, column.goals.map(({ id }) => id)]),
    ).toEqual([
      ["backlog", ["urgent", "old"]],
      ["in-progress", ["run"]],
      ["done", ["done-new", "done-old"]],
      ["failed", []],
    ]);
  });

  it("shows only the cancelled column when the state filter asks for it", () => {
    expect(
      columnsOf(goals, { column: "cancelled" }).map(({ goals: kept }) =>
        kept.map(({ id }) => id),
      ),
    ).toEqual([["gone"]]);
  });
});

describe("filterGoals", () => {
  const goals = [
    goal("a", "ready", {
      assigneeId: "agent-1",
      labels: [{ key: "release", value: "tablet" }],
    }),
    goal("b", "ready", { labels: [{ key: "release" }], projectId: "pantry" }),
    goal("c", "claimed", { assigneeId: "agent-1" }),
  ];

  it("keeps goals that match every field given", () => {
    expect(
      filterGoals(goals, { assigneeId: "agent-1", column: "backlog" }).map(
        ({ id }) => id,
      ),
    ).toEqual(["a"]);
  });

  it("matches a label by its key or by key and value", () => {
    expect(
      filterGoals(goals, { label: "release" }).map(({ id }) => id),
    ).toEqual(["a", "b"]);
    expect(
      filterGoals(goals, { label: "release: tablet" }).map(({ id }) => id),
    ).toEqual(["a"]);
  });

  it("scopes to the organisation's own goals or to one Project", () => {
    expect(
      filterGoals(goals, { project: WORKSPACE_SCOPE }).map(({ id }) => id),
    ).toEqual(["a", "c"]);
    expect(
      filterGoals(goals, { project: "pantry" }).map(({ id }) => id),
    ).toEqual(["b"]);
  });

  it("lists each label once, sorted", () => {
    expect(labelOptionsOf(goals)).toEqual(["release", "release: tablet"]);
  });
});

describe("dependencyHintOf", () => {
  const first = goal("first", "claimed", { title: "Write the text" });
  const second = goal("second", "ready");

  it("names the one open need, or counts several", () => {
    expect(
      dependencyHintOf(goal("x", "waiting", { needs: ["first"] }), [
        first,
        second,
      ]),
    ).toBe("Waits on “Write the text”");
    expect(
      dependencyHintOf(goal("x", "waiting", { needs: ["first", "second"] }), [
        first,
        second,
      ]),
    ).toBe("Waits on 2 goals");
  });

  it("says the needs are met once every one completed, and nothing without needs", () => {
    expect(
      dependencyHintOf(goal("x", "ready", { needs: ["first"] }), [
        { ...first, state: "completed" },
      ]),
    ).toBe("Ready: its needs are done");
    expect(dependencyHintOf(goal("x", "ready"), [first])).toBeUndefined();
  });
});

describe("actionsOf", () => {
  it("offers Start on every ready goal, with an assignee or not: the Node decides who may claim it", () => {
    expect(actionsOf(goal("x", "ready", { assigneeId: "agent-1" }))).toEqual([
      "start",
      "cancel",
    ]);
    expect(actionsOf(goal("x", "ready"))).toEqual(["start", "cancel"]);
    expect(startBlockerOf(goal("x", "ready"))).toBeUndefined();
  });

  it("completes a claimed goal and reopens a settled one", () => {
    expect(actionsOf(goal("x", "claimed"))).toEqual(["complete", "cancel"]);
    expect(actionsOf(goal("x", "failed"))).toEqual(["reopen"]);
    expect(actionsOf(goal("x", "waiting"))).toEqual(["cancel"]);
    expect(startBlockerOf(goal("x", "waiting"))).toBe("Waits on other goals");
  });
});

describe("ageOf", () => {
  it("reads minutes, hours, days and weeks", () => {
    expect(
      [
        NOW,
        "2026-11-25T21:41:00.000Z",
        "2026-11-25T19:00:00.000Z",
        "2026-11-22T22:00:00.000Z",
        "2026-10-25T22:00:00.000Z",
      ].map((iso) => ageOf(iso, NOW)),
    ).toEqual(["now", "19m", "3h", "3d", "4w"]);
  });
});

describe("needsYouOf", () => {
  it("reads held goals and goals whose Session asks a question as needing you", () => {
    const sessions = {
      asks: { status: "needs-you" },
      works: { status: "running" },
    } as const;
    const goals = [
      goal("held", "blocked"),
      goal("asks", "claimed", { sessionId: "asks" }),
      goal("works", "claimed", { sessionId: "works" }),
      goal("ready", "ready"),
    ];
    expect(
      filterGoals(goals, { needsYou: true }, sessions).map(({ id }) => id),
    ).toEqual(["held", "asks"]);
  });
});

describe("runningOf", () => {
  it("marks a claimed goal whose Session runs, not one that waits on you", () => {
    const sessions = {
      asks: { status: "needs-you" },
      works: { status: "running" },
    } as const;
    expect(
      [
        goal("works", "claimed", { sessionId: "works" }),
        goal("asks", "claimed", { sessionId: "asks" }),
        goal("done", "completed", { sessionId: "works" }),
      ].map((each) => runningOf(each, sessions)),
    ).toEqual([true, false, false]);
  });
});

describe("goalCountsOf", () => {
  it("counts one Project's goals in progress, in the backlog and needing you", () => {
    expect(
      goalCountsOf(
        [
          goal("a", "claimed", { projectId: "p", sessionId: "s" }),
          goal("b", "ready", { projectId: "p" }),
          goal("c", "blocked", { projectId: "p" }),
          goal("d", "ready", { projectId: "q" }),
          goal("e", "completed", { projectId: "p" }),
        ],
        "p",
        { s: { status: "needs-you" } },
      ),
    ).toEqual({ backlog: 2, done: 1, inProgress: 1, needsYou: 2 });
  });
});

describe("assignedToMeOf", () => {
  it("keeps the viewer's goals and their Teams' goals", () => {
    const principals = [
      { id: "me" },
      { id: "team-a", memberIds: ["me", "other"] },
      { id: "team-b", memberIds: ["other"] },
    ];
    const mine = assignedToMeOf(principals, "me");
    expect(mine).toEqual(["me", "team-a"]);
    const goals = [
      goal("own", "ready", { assigneeId: "me" }),
      goal("team", "ready", { assigneeId: "team-a" }),
      goal("theirs", "ready", { assigneeId: "team-b" }),
      goal("nobody", "ready"),
    ];
    expect(
      filterGoals(goals, { assigneeIds: mine }).map(({ id }) => id),
    ).toEqual(["own", "team"]);
  });
});
