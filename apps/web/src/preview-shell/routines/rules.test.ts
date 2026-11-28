import { describe, expect, it } from "vitest";

import type { RoutineBoard, RoutineEntry, RoutineRun } from "./model";
import {
  cronWordsOf,
  durationOf,
  emptyStateOf,
  listedOf,
  openingStateOf,
  routineAlarmOf,
  routineHrefOf,
  routinesInProject,
  scheduleWordsOf,
  untilOf,
} from "./rules";

describe("schedule words", () => {
  it("reads plain cron times in words and keeps other expressions as they are", () => {
    expect(cronWordsOf("30 7 * * 1-5")).toBe("Every weekday at 07:30");
    expect(cronWordsOf("0 9 * * 1")).toBe("Every Monday at 09:00");
    expect(cronWordsOf("0 2 * * *")).toBe("Every day at 02:00");
    expect(cronWordsOf("*/5 * * * *")).toBe("Cron */5 * * * *");
  });

  it("adds the time zone to cron schedules", () => {
    expect(
      scheduleWordsOf({
        expression: "0 9 * * 1",
        kind: "cron",
        timezone: "Europe/Paris",
      }),
    ).toBe("Every Monday at 09:00, Europe/Paris");
    expect(scheduleWordsOf({ kind: "interval", minutes: 30 })).toBe(
      "Every 30 minutes",
    );
    expect(scheduleWordsOf({ kind: "interval", minutes: 120 })).toBe(
      "Every 2 hours",
    );
    expect(scheduleWordsOf({ event: "a tag is pushed", kind: "event" })).toBe(
      "When a tag is pushed",
    );
  });
});

describe("times", () => {
  const now = "2026-11-25T22:00:00.000Z";
  it("reads the next run and a run's length", () => {
    expect(untilOf("2026-11-25T22:18:00.000Z", now)).toBe("in 18m");
    expect(untilOf("2026-11-26T02:00:00.000Z", now)).toBe("in 4h");
    expect(untilOf("2026-11-25T21:00:00.000Z", now)).toBe("now");
    expect(durationOf(45)).toBe("45s");
    expect(durationOf(412)).toBe("6m 52s");
    expect(durationOf(3900)).toBe("1h 5m");
  });
});

describe("routineAlarmOf", () => {
  const now = "2026-11-26T12:00:00.000Z";
  const run = (
    index: number,
    status: RoutineRun["status"],
    minutesAgo: number,
  ): RoutineRun => ({
    id: `run-${String(index)}`,
    routineId: "routine-a",
    startedAt: new Date(Date.parse(now) - minutesAgo * 60_000).toISOString(),
    status,
    summary: "",
    trigger: "cron",
  });

  it("flags a Routine whose last three runs failed, and not one that recovered", () => {
    const failing = [
      run(1, "failed", 10),
      run(2, "failed", 70),
      run(3, "failed", 130),
    ];
    expect(routineAlarmOf(failing, "routine-a", now)).toBe(
      "Failed 3 runs in a row",
    );
    const recovered = [run(0, "done", 5), ...failing];
    expect(routineAlarmOf(recovered, "routine-a", now)).toBeUndefined();
    expect(
      routineAlarmOf(failing.slice(0, 2), "routine-a", now),
    ).toBeUndefined();
  });

  it("flags a Routine that ran more than six times in the last hour", () => {
    const often = Array.from({ length: 7 }, (_, index) =>
      run(index, "done", index * 5),
    );
    expect(routineAlarmOf(often, "routine-a", now)).toBe(
      "Ran 7 times in the last hour",
    );
    expect(routineAlarmOf(often.slice(0, 6), "routine-a", now)).toBeUndefined();
    expect(routineAlarmOf(often, "routine-b", now)).toBeUndefined();
  });
});

describe("routine links", () => {
  it("names a Routine's page in its Workspace, escaping both ids", () => {
    expect(routineHrefOf("maia-labs", "routine-nightly")).toBe(
      "/preview/w/maia-labs/routines/routine-nightly",
    );
    expect(routineHrefOf("a b", "r/1")).toBe("/preview/w/a%20b/routines/r%2F1");
  });

  it("names it under its Project when the list was the Project's", () => {
    expect(routineHrefOf("maia-labs", "routine-nightly", "p 1")).toBe(
      "/preview/w/maia-labs/p/p%201/routines/routine-nightly",
    );
  });
});

describe("a Project's Routines", () => {
  const routines = [
    { id: "a", projectId: "pantry" },
    { id: "b", projectId: "ledger" },
    { id: "c", projectId: "pantry" },
  ];

  it("keeps only the named Project's, and every one when none is named", () => {
    expect(routinesInProject(routines, "pantry").map(({ id }) => id)).toEqual([
      "a",
      "c",
    ]);
    expect(routinesInProject(routines, "harbor")).toEqual([]);
    expect(routinesInProject(routines)).toBe(routines);
  });

  it("lists a Project's runs and state counts alone", () => {
    const board: RoutineBoard = {
      now: "2026-11-25T22:00:00.000Z",
      routines: [
        { ...ENTRY, id: "a", projectId: "pantry" },
        { ...ENTRY, id: "b", projectId: "ledger" },
        { ...ENTRY, id: "c", projectId: "pantry", state: "paused" },
      ],
      runs: [run("r1", "a"), run("r2", "b"), run("r3", "c")],
    };
    const listed = listedOf(board, "pantry");
    expect(listed.routineIds).toEqual(["a", "c"]);
    expect(listed.runs.map(({ id }) => id)).toEqual(["r1", "r3"]);
    expect(listed.counts).toEqual({ active: 1, paused: 1 });
    expect(listedOf(board).runs).toHaveLength(3);
  });
});

const run = (id: string, routineId: string): RoutineRun => ({
  id,
  routineId,
  startedAt: "2026-11-25T21:00:00.000Z",
  status: "done",
  summary: "Done",
  trigger: "cron",
});

const ENTRY: RoutineEntry = {
  id: "a",
  name: "Nightly",
  projectId: "pantry",
  schedule: { kind: "interval", minutes: 30 },
  state: "active",
};

describe("the state filter of the Routines page", () => {
  const onlyPaused = { active: 0, paused: 98 };

  it("opens on Paused when every Routine is paused", () => {
    expect(openingStateOf(onlyPaused)).toBe("paused");
    expect(openingStateOf({ active: 2, paused: 98 })).toBe("active");
    expect(openingStateOf({ active: 0, paused: 0 })).toBe("active");
  });

  it("says an empty filter is empty for this filter only, and offers the other", () => {
    expect(emptyStateOf(onlyPaused, "active")).toStrictEqual({
      other: "paused",
      text: "No active Routines · 98 paused",
    });
    expect(emptyStateOf(onlyPaused, "paused")).toBeUndefined();
    expect(emptyStateOf({ active: 0, paused: 0 }, "active")).toBeUndefined();
  });
});
