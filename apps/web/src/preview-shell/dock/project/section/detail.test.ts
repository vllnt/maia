import { describe, expect, it } from "vitest";

import type { RoutineView } from "../..";

import { routineDetailOf, routineStateWordsOf } from "./detail";

const routine = (extra: Partial<RoutineView>): RoutineView => ({
  id: "r",
  name: "Nightly build check",
  schedule: { kind: "cron", summary: "Daily 02:00" },
  state: "active",
  ...extra,
});

describe("routineDetailOf", () => {
  it("joins the schedule, the Agent and the next fire of an active Routine", () => {
    expect(
      routineDetailOf(routine({ nextRun: "in 4h" }), "Release manager"),
    ).toBe("Daily 02:00 · Release manager · next in 4h");
  });

  it("names the state instead of the next fire when a Routine is not active", () => {
    expect(
      routineDetailOf(routine({ nextRun: "in 4h", state: "paused" })),
    ).toBe("Daily 02:00 · Paused");
    expect(routineDetailOf(routine({ state: "disabled" }))).toBe(
      "Daily 02:00 · Disabled",
    );
  });

  it("leaves out what the Routine lacks", () => {
    expect(routineDetailOf(routine({}))).toBe("Daily 02:00");
  });
});

describe("routineStateWordsOf", () => {
  it("names each state", () => {
    expect(routineStateWordsOf(routine({ state: "paused" }))).toBe("Paused");
  });
});
