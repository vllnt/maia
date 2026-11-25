import { describe, expect, it } from "vitest";

import {
  after,
  HOUR,
  MINUTE,
  NOW,
  snapshotOf,
  usageResult,
  windowOf,
} from "../testing/usage-fixtures";

import { displayUsage, type UsageDisplay } from "./display";

const SESSION = windowOf({
  id: "five_hour",
  kind: "session",
  resetsAt: after(3 * HOUR),
  usedPercent: 42,
  windowMinutes: 300,
});
const WEEKLY = windowOf({
  resetsAt: after(2 * 24 * HOUR),
  usedPercent: 7,
  windowMinutes: 10_080,
});

const show = (...results: Parameters<typeof usageResult>[]) =>
  displayUsage({
    readAt: NOW,
    results: results.map((arguments_) => usageResult(...arguments_)),
  });

const rowsOf = (display: readonly UsageDisplay[]) => {
  const [first] = display;
  if (first?.kind !== "meters")
    throw new Error("Expected an account of meters.");
  return first.rows;
};

describe("an account with windows", () => {
  const display = show(["connection-a", snapshotOf([SESSION, WEEKLY])]);

  it("gives the account's name and one meter per window, in the Node's order", () => {
    expect(display).toHaveLength(1);
    expect(display[0]).toMatchObject({
      connectionId: "connection_connection-a",
      kind: "meters",
      name: "connection-a",
    });
    expect(rowsOf(display).map(({ id }) => id)).toStrictEqual([
      "five_hour",
      "seven_day",
    ]);
  });

  it("shows the Node's figure, names the window by its length and fills the bar to the figure", () => {
    expect(
      rowsOf(display).map(({ figure, label, percent }) => [
        label,
        figure,
        percent,
      ]),
    ).toStrictEqual([
      ["5h", "42%", 42],
      ["7d", "7%", 7],
    ]);
  });

  it("says when each window resets, from the Node's instant and the instant of the read", () => {
    expect(rowsOf(display).map(({ reset }) => reset)).toStrictEqual([
      { at: after(3 * HOUR), spoken: "resets in 3h", text: "in 3h" },
      { at: after(2 * 24 * HOUR), spoken: "resets in 2d", text: "in 2d" },
    ]);
  });

  it("names each meter for a screen reader with the account, the window, the figure and the reset", () => {
    expect(rowsOf(display)[0]).toMatchObject({
      spoken: "42% used, resets in 3h",
      title: "connection-a 5h",
    });
  });

  it("carries nothing the Node did not give: no limit, no total, no other figure", () => {
    const [row] = rowsOf(
      show(["connection-a", snapshotOf([windowOf({ usedPercent: 12.3 })])]),
    );
    expect(row).toStrictEqual({
      figure: "12.3%",
      id: "seven_day",
      label: "weekly",
      percent: 12.3,
      spoken: "12.3% used",
      title: "connection-a weekly",
    });
    expect(JSON.stringify(row)).not.toMatch(/limit|total|\/\s*100/u);
  });
});

describe("the figure", () => {
  it.each([
    [0, "0%"],
    [42, "42%"],
    [12.3, "12.3%"],
    [99.95, "100%"],
    [100, "100%"],
    [12.34, "12.3%"],
    [0.000_000_1, "0%"],
  ])("shows %s as %s", (usedPercent, figure) => {
    expect(
      rowsOf(show(["connection-a", snapshotOf([windowOf({ usedPercent })])]))[0]
        ?.figure,
    ).toBe(figure);
  });
});

describe("the name of a window", () => {
  it.each([
    [{ windowMinutes: 300 }, "5h"],
    [{ windowMinutes: 10_080 }, "7d"],
    [{ windowMinutes: 1440 }, "1d"],
    [{ windowMinutes: 90 }, "90m"],
    [{ windowMinutes: 45 }, "45m"],
    [{ kind: "session" as const }, "session"],
    [{ kind: "weekly" as const }, "weekly"],
    [{ id: "credits_month", kind: "other" as const }, "credits_month"],
    [
      { id: "credits_month", kind: "other" as const, windowMinutes: 43_200 },
      "30d",
    ],
  ])("reads %j as %s", (fields, label) => {
    expect(
      rowsOf(show(["connection-a", snapshotOf([windowOf(fields)])]))[0]?.label,
    ).toBe(label);
  });
});

const resetOf = (resetsAt?: string) =>
  rowsOf(
    show([
      "connection-a",
      snapshotOf([windowOf(resetsAt === undefined ? {} : { resetsAt })]),
    ]),
  )[0]?.reset;

describe("when a window resets", () => {
  it("leaves the reset out when the Node gave none", () => {
    expect(resetOf()).toBeUndefined();
  });

  it.each([
    [after(45 * MINUTE), "in 45m", "resets in 45m"],
    [after(HOUR), "in 1h", "resets in 1h"],
    [after(7 * 24 * HOUR), "in 1w", "resets in 1w"],
    [after(-2 * HOUR), "2h ago", "reset 2h ago"],
    [after(-3 * 24 * HOUR), "3d ago", "reset 3d ago"],
    [after(30_000), "now", "resets now"],
    [after(-30_000), "now", "resets now"],
  ])("reads %s as %s", (instant, text, spoken) => {
    expect(resetOf(instant)).toStrictEqual({ at: instant, spoken, text });
  });

  it("shows no reset for a value that is not an instant", () => {
    expect(resetOf("soon")).toBeUndefined();
  });
});

const note = (usage: object) => show(["connection-a", usage])[0];

describe("an account the Node says has no usage", () => {
  it("shows the Node's own message", () => {
    expect(
      note({
        checkedAt: after(0),
        unavailable: {
          message: "Usage has not been read yet.",
          reason: "probe_failed",
        },
        windows: [],
      }),
    ).toStrictEqual({
      connectionId: "connection_connection-a",
      kind: "note",
      name: "connection-a",
      text: "Usage has not been read yet.",
    });
  });

  it.each([
    ["probe_failed", "Usage could not be read."],
    ["signed_out", "This account is signed out."],
    ["unsupported", "This account does not report usage."],
  ] as const)(
    "says %s in plain words when the Node gave no message",
    (reason, text) => {
      expect(
        note({ checkedAt: after(0), unavailable: { reason }, windows: [] }),
      ).toMatchObject({ kind: "note", text });
    },
  );
});

describe("what the sidebar leaves out", () => {
  it("shows nothing for a Node that reports no accounts", () => {
    expect(displayUsage({ readAt: NOW, results: [] })).toStrictEqual([]);
  });

  it("leaves out an account with no snapshot, and one whose snapshot has no windows and no reason", () => {
    expect(
      show(
        ["connection-a", undefined],
        ["connection-b", snapshotOf([])],
        ["connection-c", snapshotOf([WEEKLY])],
      ).map(({ name }) => name),
    ).toStrictEqual(["connection-c"]);
  });

  it("keeps the Node's order across accounts of both kinds", () => {
    expect(
      show(
        ["connection-b", snapshotOf([WEEKLY])],
        [
          "connection-a",
          {
            checkedAt: after(0),
            unavailable: { reason: "signed_out" },
            windows: [],
          },
        ],
        ["connection-c", snapshotOf([SESSION])],
      ).map(({ kind, name }) => `${name}:${kind}`),
    ).toStrictEqual([
      "connection-b:meters",
      "connection-a:note",
      "connection-c:meters",
    ]);
  });
});
