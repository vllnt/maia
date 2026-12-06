import { describe, expect, it } from "vitest";

import {
  admitSchedule,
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
    ["every 4 minutes", "*/4 * * * *"],
    ["two close minutes in one hour", "0,4 9 * * *"],
    ["two hours bridged by close minutes", "2,58 8,9 * * *"],
    ["a late and an early time across midnight", "2,58 23,0 * * *"],
    ["every minute", "* * * * *"],
  ])(
    "refuses a schedule below the minimum interval: %s",
    (_name, expression) => {
      expect(() => validateSchedule(utc(expression))).toThrow(
        /minimum interval is 5 minutes/u,
      );
    },
  );

  it.each([
    "*/5 * * * *",
    "*/10 * * * *",
    "*/15 * * * *",
    "0 * * * *",
    "0,30 9-17 * * 1-5",
    "0,5 9 * * *",
    "5,50 8,9 * * *",
    "57 23,0 * * *",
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
          starts.filter((start) => {
            const slot = nextSlot(cron, start);
            return slot === undefined || slot <= start;
          }),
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

    describe("on the day the clock skips the slot", () => {
      const skipped = parseSchedule({
        expression: "30 2 * * *",
        timezone: "Europe/Paris",
      });
      const shifted = "2026-03-29T01:30:00.000Z";
      const nextDay = "2026-03-30T00:30:00.000Z";

      it.each([
        ["on time", "2026-03-29T01:30:05.000Z"],
        ["hours late", "2026-03-29T20:00:00.000Z"],
        ["a minute before the next day's slot", "2026-03-30T00:29:00.000Z"],
      ])("runs the shifted slot once when it is %s", (_label, now) => {
        expect(dueSlot(skipped, shifted, now)).toEqual({
          next: nextDay,
          slot: shifted,
        });
      });

      it("folds the day before into the shifted slot after downtime", () => {
        expect(
          dueSlot(
            skipped,
            "2026-03-28T01:30:00.000Z",
            "2026-03-29T05:00:00.000Z",
          ),
        ).toEqual({ missed: 1, next: nextDay, slot: shifted });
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

  describe("weekday times", () => {
    it("fires at one local time on the listed weekdays and skips the weekend", () => {
      expect(
        nextSlots(paris("0 9 * * 1-5"), "2026-10-23T08:00:00.000Z", 3),
      ).toEqual([
        "2026-10-26T08:00:00.000Z",
        "2026-10-27T08:00:00.000Z",
        "2026-10-28T08:00:00.000Z",
      ]);
    });

    it("follows the local clock across a change, so the same local time moves in UTC", () => {
      expect(
        nextSlots(paris("0 9 * * 1,3,5"), "2026-10-21T00:00:00.000Z", 3),
      ).toEqual([
        "2026-10-21T07:00:00.000Z",
        "2026-10-23T07:00:00.000Z",
        "2026-10-26T08:00:00.000Z",
      ]);
    });
  });

  describe("once schedule", () => {
    const at = "2026-12-01T09:00:00.000Z";
    const once = { at };

    it("has one slot, strictly after the instant it is asked from", () => {
      const slots = validateSchedule(once);
      expect(nextSlots(slots, "2026-12-01T08:59:59.999Z", 3)).toEqual([at]);
      expect(nextSlot(slots, at)).toBeUndefined();
      expect(nextSlot(slots, "2026-12-01T09:00:00.001Z")).toBeUndefined();
    });

    it("runs its slot as itself however late the claim is, with no slot after it", () => {
      const slots = parseSchedule(once);
      expect(dueSlot(slots, at, at)).toEqual({ slot: at });
      expect(dueSlot(slots, at, "2027-03-01T00:00:00.000Z")).toEqual({
        slot: at,
      });
    });

    it("is admitted with its one slot, and refused once the instant has passed", () => {
      expect(admitSchedule(once, "2026-11-30T00:00:00.000Z", 3)).toEqual([at]);
      expect(() => admitSchedule(once, at, 3)).toThrow(
        expect.objectContaining({ code: "routine_schedule_invalid" }),
      );
    });
  });

  describe("interval schedule", () => {
    const startsAt = "2026-12-01T09:00:00.000Z";
    const every90 = validateSchedule({ everyMinutes: 90, startsAt });

    it("fires at its start and every step after it", () => {
      expect(nextSlots(every90, "2026-12-01T08:00:00.000Z", 3)).toEqual([
        "2026-12-01T09:00:00.000Z",
        "2026-12-01T10:30:00.000Z",
        "2026-12-01T12:00:00.000Z",
      ]);
    });

    it("returns the slot strictly after an instant on the grid and one between two slots", () => {
      expect(nextSlot(every90, "2026-12-01T09:00:00.000Z")).toBe(
        "2026-12-01T10:30:00.000Z",
      );
      expect(nextSlot(every90, "2026-12-01T10:31:00.000Z")).toBe(
        "2026-12-01T12:00:00.000Z",
      );
      expect(nextSlot(every90, "2027-12-01T09:00:00.000Z")).toBe(
        "2027-12-01T10:30:00.000Z",
      );
    });

    it("counts from its start and never from the last run, however late a run is", () => {
      expect(
        dueSlot(
          every90,
          "2026-12-01T10:30:00.000Z",
          "2026-12-01T10:37:00.000Z",
        ),
      ).toEqual({
        next: "2026-12-01T12:00:00.000Z",
        slot: "2026-12-01T10:30:00.000Z",
      });
    });

    it("folds an outage into one fire at the latest step on the grid", () => {
      expect(
        dueSlot(
          every90,
          "2026-12-01T10:30:00.000Z",
          "2026-12-01T15:20:00.000Z",
        ),
      ).toEqual({
        missed: 3,
        next: "2026-12-01T16:30:00.000Z",
        slot: "2026-12-01T15:00:00.000Z",
      });
    });

    it("bounds the folded count and still lands on the grid after a long outage", () => {
      const every15 = validateSchedule({ everyMinutes: 15, startsAt });
      expect(dueSlot(every15, startsAt, "2027-06-01T10:07:00.000Z")).toEqual({
        missed: 1000,
        next: "2027-06-01T10:15:00.000Z",
        slot: "2027-06-01T10:00:00.000Z",
      });
    });

    it("counts real minutes, so a clock change moves no slot", () => {
      const daily = validateSchedule({
        everyMinutes: 1440,
        startsAt: "2026-03-27T08:00:00.000Z",
      });
      expect(nextSlots(daily, "2026-03-27T08:00:00.000Z", 3)).toEqual([
        "2026-03-28T08:00:00.000Z",
        "2026-03-29T08:00:00.000Z",
        "2026-03-30T08:00:00.000Z",
      ]);
    });

    it("starts at a start in the past on the next step, and at a start in the future on that start", () => {
      expect(
        nextSlot(
          validateSchedule({
            everyMinutes: 60,
            startsAt: "2020-01-01T00:30:00.000Z",
          }),
          "2026-12-01T09:00:00.000Z",
        ),
      ).toBe("2026-12-01T09:30:00.000Z");
      expect(nextSlot(every90, "2026-01-01T00:00:00.000Z")).toBe(startsAt);
    });

    it("refuses a step below the minimum interval", () => {
      expect(() => validateSchedule({ everyMinutes: 4, startsAt })).toThrow(
        expect.objectContaining({ code: "routine_interval_too_short" }),
      );
      expect(() =>
        validateSchedule({ everyMinutes: 5, startsAt }),
      ).not.toThrow();
    });
  });
});
