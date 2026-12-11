import { describe, expect, it } from "vitest";

import {
  acceptOf,
  actionsOf,
  ageOf,
  assignedToMeOf,
  columnOf,
  columnsOf,
  declineOf,
  dependencyHintOf,
  filterGoals,
  goalCountsOf,
  labelOptionsOf,
  runningOf,
  startBlockerOf,
  taskOrderOf,
  triageQueueOf,
} from "./board";
import { movedFocusOf } from "./keys";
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
  sessionIds: [],
  state,
  title: id,
  updatedAt: "2026-11-25T21:00:00.000Z",
  ...extra,
});

const idsOf = (goals: readonly Goal[]) => goals.map(({ id }) => id);

describe("columnOf", () => {
  it("files every state in one of the six lanes", () => {
    expect(
      (
        [
          "triage",
          "waiting",
          "ready",
          "blocked",
          "claimed",
          "in_review",
          "completed",
          "failed",
          "cancelled",
        ] as const
      ).map(columnOf),
    ).toEqual([
      "triage",
      "backlog",
      "backlog",
      "backlog",
      "in-progress",
      "in-review",
      "done",
      "done",
      "cancelled",
    ]);
  });
});

describe("columnsOf", () => {
  const goals = [
    goal("old", "ready", { updatedAt: "2026-11-20T00:00:00.000Z" }),
    goal("new", "ready", { updatedAt: "2026-11-25T00:00:00.000Z" }),
    goal("low", "ready", { priority: "low" }),
    goal("urgent", "ready", { priority: "urgent" }),
    goal("high", "ready", { priority: "high" }),
    goal("asked", "triage"),
    goal("run", "claimed"),
    goal("review", "in_review"),
    goal("done", "completed"),
    goal("broke", "failed"),
    goal("gone", "cancelled"),
  ];

  it("shows all six lanes in order, each by priority then the latest change", () => {
    expect(
      columnsOf(goals).map((column) => [column.id, idsOf(column.goals)]),
    ).toEqual([
      ["triage", ["asked"]],
      ["backlog", ["urgent", "high", "new", "old", "low"]],
      ["in-progress", ["run"]],
      ["in-review", ["review"]],
      ["done", ["done", "broke"]],
      ["cancelled", ["gone"]],
    ]);
  });

  it("keeps a lane's place, empty, when the state filter asks for another", () => {
    expect(
      columnsOf(goals, { column: "cancelled" }).map(({ goals: kept }) =>
        idsOf(kept),
      ),
    ).toEqual([[], [], [], [], [], ["gone"]]);
  });
});

describe("triageQueueOf", () => {
  it("queues the triage, held and failed tasks, most pressing first", () => {
    expect(
      idsOf(
        triageQueueOf([
          goal("held", "blocked"),
          goal("asked", "triage", { priority: "urgent" }),
          goal("broke", "failed", { priority: "low" }),
          goal("ready", "ready", { priority: "urgent" }),
          goal("review", "in_review"),
        ]),
      ),
    ).toEqual(["asked", "held", "broke"]);
  });
});

describe("taskOrderOf", () => {
  it("walks every task of the view in order, past what a window renders", () => {
    const backlog = Array.from({ length: 60 }, (_, index) =>
      goal(`ready-${String(index)}`, "ready"),
    );
    const goals = [
      goal("new", "triage"),
      ...backlog,
      goal("done", "completed"),
    ];
    const order = taskOrderOf("list", columnsOf(goals), triageQueueOf(goals));
    expect(order).toHaveLength(62);
    expect(order.slice(0, 2)).toEqual(["new", "ready-0"]);
    expect(order.at(-1)).toBe("done");
    expect(movedFocusOf(order, "ready-58", "next")).toBe("ready-59");
    expect(movedFocusOf(order, "ready-59", "next")).toBe("done");
    expect(
      taskOrderOf("triage", columnsOf(goals), triageQueueOf(goals)),
    ).toEqual(["new"]);
  });
});

describe("acceptOf and declineOf", () => {
  it("accepts or declines a triage or held task, and only reopens a failed one", () => {
    expect(
      (["triage", "blocked", "failed", "ready"] as const).map((state) => [
        acceptOf(goal("x", state)),
        declineOf(goal("x", state)),
      ]),
    ).toEqual([
      ["accept", "cancel"],
      ["accept", "cancel"],
      ["reopen", undefined],
      [undefined, "cancel"],
    ]);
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

  it("narrows to one priority, and to titles holding the search words in any case", () => {
    const more = [
      ...goals,
      goal("Fix the Login", "ready", { priority: "urgent" }),
    ];
    expect(idsOf(filterGoals(more, { priority: "urgent" }))).toEqual([
      "Fix the Login",
    ]);
    expect(idsOf(filterGoals(more, { query: " login " }))).toEqual([
      "Fix the Login",
    ]);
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
    ).toBe("Waits on 2 tasks");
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
    expect(actionsOf(goal("x", "triage"))).toEqual(["accept", "cancel"]);
    expect(startBlockerOf(goal("x", "waiting"))).toBe("Waits on other tasks");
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
          goal("f", "triage", { projectId: "p" }),
          goal("g", "in_review", { projectId: "p" }),
        ],
        "p",
        { s: { status: "needs-you" } },
      ),
    ).toEqual({ backlog: 3, done: 1, inProgress: 2, needsYou: 2 });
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
