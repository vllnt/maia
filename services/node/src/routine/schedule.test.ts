import { describe, expect, it } from "vitest";

import {
  dueSlot,
  nextSlot,
  nextSlots,
  parseSchedule,
  validateSchedule,
} from "./schedule.js";

const utc = (expression: string) => ({ expression, timezone: "UTC" });
const paris = (expression: string) =>
  validateSchedule({ expression, timezone: "Europe/Paris" });

describe("routine schedule", () => {
  it("accepts a 15-minute schedule and lists its next fires in order", () => {
    const cron = validateSchedule(utc("*/15 * * * *"));
    expect(nextSlots(cron, "2026-10-01T00:00:00.000Z", 3)).toEqual([
      "2026-10-01T00:15:00.000Z",
      "2026-10-01T00:30:00.000Z",
      "2026-10-01T00:45:00.000Z",
    ]);
  });

  it("reads the expression in its time zone", () => {
    const cron = validateSchedule({
      expression: "0 9 * * *",
      timezone: "Europe/Paris",
    });
    expect(nextSlots(cron, "2026-10-01T00:00:00.000Z", 1)).toEqual([
      "2026-10-01T07:00:00.000Z",
    ]);
  });

  it.each([
    {
      after: "2026-10-01T00:00:00.000Z",
      expected: [
        "2026-10-01T00:04:00.000Z",
        "2026-10-01T00:24:00.000Z",
        "2026-10-01T00:44:00.000Z",
        "2026-10-01T01:04:00.000Z",
      ],
      expression: "4,24,44 * * * *",
      name: "a minute list every 20 minutes",
    },
    {
      after: "2026-10-01T00:00:00.000Z",
      expected: ["2026-10-01T00:30:00.000Z", "2026-10-01T01:00:00.000Z"],
      expression: "0,30 * * * *",
      name: "every 30 minutes",
    },
    {
      after: "2026-10-01T00:10:00.000Z",
      expected: ["2026-10-01T01:00:00.000Z", "2026-10-01T02:00:00.000Z"],
      expression: "0 * * * *",
      name: "hourly",
    },
    {
      after: "2026-10-24T00:00:00.000Z",
      expected: ["2026-10-24T05:30:00.000Z", "2026-10-25T06:30:00.000Z"],
      expression: "30 7 * * *",
      name: "daily across the end of summer time",
    },
    {
      after: "2026-10-01T00:00:00.000Z",
      expected: [
        "2026-10-05T05:00:00.000Z",
        "2026-10-12T05:00:00.000Z",
        "2026-10-19T05:00:00.000Z",
        "2026-10-26T06:00:00.000Z",
      ],
      expression: "0 7 * * 1",
      name: "weekly on Monday across the end of summer time",
    },
  ])("fires $name in Paris time", ({ after, expected, expression }) => {
    const cron = validateSchedule({ expression, timezone: "Europe/Paris" });
    expect(nextSlots(cron, after, expected.length)).toEqual(expected);
  });

  it.each([
    ["every 5 minutes", "*/5 * * * *"],
    ["two close minutes in one hour", "0,10 9 * * *"],
    ["two hours bridged by close minutes", "5,55 8,9 * * *"],
    ["a late and an early time across midnight", "5,55 23,0 * * *"],
    ["every minute", "* * * * *"],
  ])(
    "refuses a schedule below the minimum interval: %s",
    (_name, expression) => {
      expect(() => validateSchedule(utc(expression))).toThrow(
        /minimum interval is 15 minutes/u,
      );
    },
  );

  it.each([
    "*/15 * * * *",
    "0 * * * *",
    "0,30 9-17 * * 1-5",
    "5,50 8,9 * * *",
    "55 23,0 * * *",
    "0 9 1 * *",
  ])(
    "accepts a schedule at or above the minimum interval: %s",
    (expression) => {
      expect(() => validateSchedule(utc(expression))).not.toThrow();
    },
  );

  it("refuses an unknown time zone and an out-of-range field", () => {
    expect(() =>
      parseSchedule({ expression: "0 9 * * *", timezone: "Nope/Zone" }),
    ).toThrow(/schedule is invalid/u);
    expect(() => parseSchedule(utc("61 * * * *"))).toThrow(
      /schedule is invalid/u,
    );
  });

  describe("clock changes", () => {
    it("fires a time the clock repeats once, at its first pass", () => {
      expect(
        nextSlots(paris("*/15 * * * *"), "2026-10-24T23:45:00.000Z", 6),
      ).toEqual([
        "2026-10-25T00:00:00.000Z",
        "2026-10-25T00:15:00.000Z",
        "2026-10-25T00:30:00.000Z",
        "2026-10-25T00:45:00.000Z",
        "2026-10-25T02:00:00.000Z",
        "2026-10-25T02:15:00.000Z",
      ]);
      expect(
        nextSlots(paris("0 * * * *"), "2026-10-25T00:00:00.000Z", 2),
      ).toEqual(["2026-10-25T02:00:00.000Z", "2026-10-25T03:00:00.000Z"]);
    });

    it("fires a time the clock skips once, shifted by the change", () => {
      expect(
        nextSlots(paris("30 2 * * *"), "2026-03-28T01:30:00.000Z", 2),
      ).toEqual(["2026-03-29T01:30:00.000Z", "2026-03-30T00:30:00.000Z"]);
    });

    it.each([
      { around: "2026-03-29T01:00:00.000Z", zone: "Europe/Paris" },
      { around: "2026-10-25T01:00:00.000Z", zone: "Europe/Paris" },
      { around: "2026-11-01T06:00:00.000Z", zone: "America/New_York" },
      { around: "2026-04-04T15:00:00.000Z", zone: "Australia/Lord_Howe" },
      { around: "2026-10-03T15:30:00.000Z", zone: "Australia/Lord_Howe" },
    ])(
      "returns a slot after its start at every minute around the change in $zone at $around",
      ({ around, zone }) => {
        const cron = validateSchedule({
          expression: "*/15 * * * *",
          timezone: zone,
        });
        const starts = Array.from({ length: 480 }, (_, minute) =>
          new Date(Date.parse(around) + (minute - 240) * 60_000).toISOString(),
        );
        expect(
          starts.filter((start) => nextSlot(cron, start) <= start),
        ).toEqual([]);
      },
    );
  });

  describe("due slot", () => {
    const cron = parseSchedule(utc("*/15 * * * *"));

    it("finds the latest slot of a repeated hour from inside it", () => {
      expect(
        dueSlot(
          parseSchedule({
            expression: "*/15 * * * *",
            timezone: "Europe/Paris",
          }),
          "2026-10-25T00:15:00.000Z",
          "2026-10-25T01:00:00.000Z",
        ),
      ).toEqual({
        missed: 2,
        next: "2026-10-25T02:00:00.000Z",
        slot: "2026-10-25T00:45:00.000Z",
      });
    });

    it("never moves a slot before its cursor inside a repeated hour", () => {
      expect(
        dueSlot(
          parseSchedule({
            expression: "*/15 * * * *",
            timezone: "Europe/Paris",
          }),
          "2026-10-25T00:45:00.000Z",
          "2026-10-25T01:20:00.000Z",
        ),
      ).toEqual({
        next: "2026-10-25T02:00:00.000Z",
        slot: "2026-10-25T00:45:00.000Z",
      });
    });

    it("runs an on-time slot as itself and moves to the next", () => {
      expect(
        dueSlot(cron, "2026-10-01T10:00:00.000Z", "2026-10-01T10:00:00.000Z"),
      ).toEqual({
        next: "2026-10-01T10:15:00.000Z",
        slot: "2026-10-01T10:00:00.000Z",
      });
      expect(
        dueSlot(cron, "2026-10-01T10:00:00.000Z", "2026-10-01T10:14:59.999Z"),
      ).toEqual({
        next: "2026-10-01T10:15:00.000Z",
        slot: "2026-10-01T10:00:00.000Z",
      });
    });

    it("folds three missed slots into one catch-up at the latest", () => {
      expect(
        dueSlot(cron, "2026-10-01T10:00:00.000Z", "2026-10-01T10:50:30.000Z"),
      ).toEqual({
        missed: 3,
        next: "2026-10-01T11:00:00.000Z",
        slot: "2026-10-01T10:45:00.000Z",
      });
    });

    it("keeps a slot exactly at now and never a later one", () => {
      expect(
        dueSlot(cron, "2026-10-01T10:00:00.000Z", "2026-10-01T10:15:00.000Z"),
      ).toEqual({
        missed: 1,
        next: "2026-10-01T10:30:00.000Z",
        slot: "2026-10-01T10:15:00.000Z",
      });
    });

    it("counts a long outage up to a bound and still lands on the latest slot", () => {
      const result = dueSlot(
        cron,
        "2026-01-01T00:00:00.000Z",
        "2026-10-01T10:07:00.000Z",
      );
      expect(result).toEqual({
        missed: 1000,
        next: "2026-10-01T10:15:00.000Z",
        slot: "2026-10-01T10:00:00.000Z",
      });
    });
  });
});
