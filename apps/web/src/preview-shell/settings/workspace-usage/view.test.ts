import { describe, expect, it } from "vitest";

import { SETTINGS_DATA } from "../../testing/settings";
import { MEMBERS } from "../../testing/settings-access";
import { USAGE } from "../../testing/settings-usage";

import {
  creditsText,
  daysOf,
  detailOf,
  dimensionOf,
  headlineOf,
  limitOf,
  measureOf,
  peakText,
  rangeOf,
  rowsOf,
  seatsText,
  seriesOf,
  sparkline,
  tokensText,
  totalsOf,
  usageRows,
} from "./view";

const NOW = SETTINGS_DATA.now;
const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);
const sumOf = (rows: readonly { readonly credits: number }[]): number =>
  sum(rows.map(({ credits }) => credits));

describe("the sample figures", () => {
  it("add up the same way in every breakdown, so a breakdown never disagrees with the total", () => {
    const total = sum(USAGE.daily.credits);
    expect(sumOf(USAGE.rows.project)).toBe(total);
    expect(sumOf(USAGE.rows.model)).toBe(total);
    expect(sumOf(USAGE.rows.person) + sumOf(USAGE.rows.agent)).toBe(total);
    expect(sum(USAGE.rows.project.map(({ sessions }) => sessions))).toBe(
      sum(USAGE.daily.sessions),
    );
  });

  it("hold one figure per day for 30 days", () => {
    expect(USAGE.daily.credits).toHaveLength(30);
    expect(USAGE.daily.sessions).toHaveLength(30);
  });
});

describe("range, breakdown and measure", () => {
  it("read a form value and fall back to 30 days, person and cost", () => {
    expect(rangeOf("7d")).toBe("7d");
    expect(rangeOf("year")).toBe("30d");
    expect(dimensionOf("model")).toBe("model");
    expect(dimensionOf("")).toBe("person");
    expect(measureOf("activity")).toBe("activity");
    expect(measureOf("x")).toBe("cost");
  });

  it("start this month on the 1st", () => {
    expect(daysOf("7d", NOW)).toBe(7);
    expect(daysOf("30d", NOW)).toBe(30);
    expect(daysOf("month", NOW)).toBe(25);
  });
});

describe("the chart", () => {
  it("takes the days its range covers, ending today", () => {
    const options = { measure: "cost", now: NOW } as const;
    expect(seriesOf(USAGE, { ...options, range: "7d" })).toEqual(
      USAGE.daily.credits.slice(-7),
    );
    expect(seriesOf(USAGE, { ...options, range: "month" })).toHaveLength(25);
  });

  it("draws the largest value as the tallest block and an empty series as the lowest", () => {
    expect(sparkline([0, 5, 10])).toBe("▁▅█");
    expect(sparkline([0, 0])).toBe("▁▁");
    expect(sparkline([])).toBe("");
  });

  it("names the busiest day with its figure", () => {
    expect(peakText([1, 9, 3], { measure: "cost", now: NOW })).toBe(
      "Busiest day 24 Nov 2026: 9 credits",
    );
    expect(peakText([1, 1, 4], { measure: "activity", now: NOW })).toBe(
      "Busiest day 25 Nov 2026: 4 Sessions",
    );
  });
});

describe("the rows", () => {
  const options = {
    dimension: "project",
    measure: "cost",
    now: NOW,
    range: "30d",
  } as const;

  it("run biggest first and share the whole between them", () => {
    const rows = rowsOf(USAGE, options);
    expect(rows.map(({ name }) => name)).toEqual([
      "Pantry",
      "Harbor",
      "Ledger",
      "Sample app",
    ]);
    expect(sum(rows.map(({ share }) => share))).toBeCloseTo(1, 5);
  });

  it("re-sort by Sessions when the measure is Activity", () => {
    const rows = rowsOf(USAGE, {
      ...options,
      dimension: "person",
      measure: "activity",
    });
    expect(rows[0]?.name).toBe("Alex Rivera");
    expect(rows.map(({ sessions }) => sessions)).toEqual(
      rows
        .map(({ sessions }) => sessions)
        .toSorted((left, right) => right - left),
    );
  });

  it("shrink to the days a shorter range covers", () => {
    const week = totalsOf(rowsOf(USAGE, { ...options, range: "7d" }));
    const all = totalsOf(rowsOf(USAGE, options));
    expect(week.credits).toBeLessThan(all.credits);
    expect(week.credits).toBeGreaterThan(0);
    expect(all.credits).toBe(sum(USAGE.daily.credits));
  });

  it("carry the face of a person or an Agent and read when they were last active", () => {
    const [first] = rowsOf(USAGE, { ...options, dimension: "agent" });
    expect(first?.principal?.kind).toBe("agent");
    expect(first?.lastActive).toMatch(/ago|now/u);
  });
});

describe("the limit", () => {
  it("shows the month so far against the limit, and tells owners at the warning share", () => {
    const view = limitOf(USAGE, NOW);
    expect(view.figure).toMatch(/^[\d,]+ of 2,000 credits \(\d+(\.\d)?%\)$/u);
    expect(view.note).toContain("Owners are told at 80%");
    expect(view.note).toContain("1 Dec 2026");
  });

  it("changes tone at the warning and at the limit", () => {
    const at = (credits: number) =>
      limitOf({ ...USAGE, limit: { ...USAGE.limit, credits } }, NOW).tone;
    const used = sum(USAGE.daily.credits.slice(-25));
    expect(at(Math.ceil(used / 0.5))).toBe("muted");
    expect(at(Math.ceil(used / 0.85))).toBe("needs-you");
    expect(at(used)).toBe("failed");
  });
});

describe("seats and text", () => {
  it("count the people and Agents who are in, and leave out the suspended and the invited", () => {
    expect(seatsText(MEMBERS)).toBe("5 people and 5 Agents hold a seat.");
  });

  it("lead a line with credits for Cost and Sessions for Activity, and put the rest beneath", () => {
    const figures = { credits: 260, sessions: 34, tokens: 4800 };
    expect(headlineOf(figures, "cost")).toBe("260 credits");
    expect(detailOf(figures, "cost")).toBe("34 Sessions · 4.8M tokens");
    expect(headlineOf(figures, "activity")).toBe("34 Sessions");
    expect(detailOf(figures, "activity")).toBe("260 credits · 4.8M tokens");
  });

  it("write credits and tokens the way the page shows them", () => {
    expect(creditsText(1)).toBe("1 credit");
    expect(creditsText(2300)).toBe("2,300 credits");
    expect(tokensText(700)).toBe("700K");
    expect(tokensText(9100)).toBe("9.1M");
  });
});

describe("the export", () => {
  it("writes a header, a line per row and a total", () => {
    const rows = usageRows(
      rowsOf(USAGE, {
        dimension: "model",
        measure: "cost",
        now: NOW,
        range: "30d",
      }),
      "model",
    );
    expect(rows[0]?.[0]).toBe("Model");
    expect(rows).toHaveLength(USAGE.rows.model.length + 2);
    expect(rows.at(-1)).toEqual(["Total", "340", "41000", "2300", "", ""]);
  });
});
