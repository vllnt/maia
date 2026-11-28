import { describe, expect, it } from "vitest";

import { MEMBERS, PROJECTS } from "../../testing/settings-access";
import { AUDIT_EVENTS } from "../../testing/settings-audit";

import {
  actionOptions,
  actorOptions,
  afterExport,
  emptyActionOf,
  eventRows,
  exportEvent,
  filterEvents,
  type Filters,
  NO_FILTERS,
  PAGE_SIZE,
  pageOf,
  projectOptions,
  rangeOf,
  receiptRows,
  relaxed,
  resultView,
  timeText,
} from "./view";

const NOW = Date.parse("2026-11-25T22:00:00Z");
const WIDE: Filters = { ...NO_FILTERS, range: "30d" };

describe("the sample events", () => {
  it("have unique ids, readable times and a receipt each", () => {
    const ids = AUDIT_EVENTS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(AUDIT_EVENTS.every(({ at }) => !Number.isNaN(Date.parse(at)))).toBe(
      true,
    );
    expect(
      AUDIT_EVENTS.every(({ receipt }) => receipt.digest.startsWith("sha256:")),
    ).toBe(true);
  });

  it("show an Agent acting on behalf of a person, and a refused request", () => {
    expect(
      AUDIT_EVENTS.some(({ onBehalfOfId }) => onBehalfOfId !== undefined),
    ).toBe(true);
    expect(AUDIT_EVENTS.some(({ result }) => result === "refused")).toBe(true);
  });
});

describe("filtering", () => {
  it("keeps the events inside the range, newest first", () => {
    const day = filterEvents(AUDIT_EVENTS, { ...NO_FILTERS, range: "1d" }, NOW);
    expect(day.every(({ at }) => Date.parse(at) >= NOW - 24 * 3_600_000)).toBe(
      true,
    );
    expect(day.length).toBeLessThan(
      filterEvents(AUDIT_EVENTS, WIDE, NOW).length,
    );
    const times = filterEvents(AUDIT_EVENTS, WIDE, NOW).map(({ at }) =>
      Date.parse(at),
    );
    expect(times).toEqual([...times].toSorted((left, right) => right - left));
  });

  it("applies every filter that is set", () => {
    const sam = filterEvents(
      AUDIT_EVENTS,
      { ...WIDE, actor: "person-sam" },
      NOW,
    );
    expect(sam.length).toBeGreaterThan(0);
    expect(sam.every(({ actorId }) => actorId === "person-sam")).toBe(true);
    const both = filterEvents(
      AUDIT_EVENTS,
      { ...WIDE, action: "session.start", project: "pantry" },
      NOW,
    );
    expect(
      both.every(
        ({ action, projectId }) =>
          action === "session.start" && projectId === "pantry",
      ),
    ).toBe(true);
  });

  it("reads a range from a form value", () => {
    expect(rangeOf("1d")).toBe("1d");
    expect(rangeOf("nonsense")).toBe("7d");
  });
});

describe("paging", () => {
  it("shows the newest page and counts what is left to load", () => {
    const all = filterEvents(AUDIT_EVENTS, WIDE, NOW);
    const first = pageOf(all, 1);
    expect(first.rows).toHaveLength(PAGE_SIZE);
    expect(first.remaining).toBe(all.length - PAGE_SIZE);
    expect(pageOf(all, 99).remaining).toBe(0);
  });
});

describe("the filter options", () => {
  it("list who acted, which actions ran and which Projects were touched", () => {
    expect(
      actorOptions(AUDIT_EVENTS, MEMBERS).map(({ label }) => label),
    ).toContain("Sam Okafor");
    expect(actionOptions(AUDIT_EVENTS).map(({ value }) => value)).toContain(
      "member.suspend",
    );
    expect(
      projectOptions(AUDIT_EVENTS, PROJECTS).map(({ label }) => label),
    ).toEqual(["Pantry", "Harbor", "Ledger", "Sample app"]);
  });
});

describe("an empty list", () => {
  it("offers a wider range, then clearing the filters, then nothing", () => {
    expect(emptyActionOf(NO_FILTERS)).toBe("widen");
    expect(emptyActionOf({ ...WIDE, actor: "person-sam" })).toBe("clear");
    expect(emptyActionOf(WIDE)).toBeUndefined();
  });

  it("widens one step, and clears the filters at the widest range", () => {
    expect(relaxed({ ...NO_FILTERS, range: "1d" }).range).toBe("7d");
    expect(relaxed(NO_FILTERS).range).toBe("30d");
    expect(relaxed({ ...WIDE, actor: "person-sam" })).toEqual(WIDE);
  });
});

describe("a row", () => {
  it("names the result in words with a tone", () => {
    expect(resultView("done")).toEqual({ label: "Done", tone: "done" });
    expect(resultView("failed").tone).toBe("failed");
    expect(resultView("refused").label).toBe("Refused");
  });

  it("says how long ago, or that the time is unknown", () => {
    expect(timeText("2026-11-25T21:57:00Z", NOW)).toBe("3m ago");
    expect(timeText("not a time", NOW)).toBe("Unknown time");
  });

  it("opens to a receipt with who confirmed", () => {
    const suspend = AUDIT_EVENTS.find(
      ({ action }) => action === "member.suspend",
    );
    if (suspend === undefined) throw new Error("No sample suspend event");
    const rows = receiptRows(suspend, MEMBERS);
    expect(rows.find(([label]) => label === "Confirmed by")?.[1]).toBe(
      "Noor Haddad",
    );
    expect(rows.map(([label]) => label)).toContain("Idempotency key");
    const stop = AUDIT_EVENTS.find(({ action }) => action === "session.stop");
    if (stop === undefined) throw new Error("No sample stop event");
    expect(
      receiptRows(stop, MEMBERS).find(
        ([label]) => label === "Confirmed by",
      )?.[1],
    ).toBe("No confirmation needed");
  });
});

describe("the export", () => {
  it("writes a header and one row per event, with the person an Agent acted for", () => {
    const rows = eventRows(AUDIT_EVENTS, MEMBERS, PROJECTS);
    expect(rows).toHaveLength(AUDIT_EVENTS.length + 1);
    expect(rows[0]?.[2]).toBe("On behalf of");
    const agent = rows.find((row) => row[1] === "Release manager");
    expect(agent?.[2]).toBe("Sam Okafor");
  });

  it("leaves an event in the log, since an export is audited", () => {
    const event = exportEvent({
      actorId: "person-noor",
      count: 12,
      now: NOW,
      sequence: 1,
    });
    expect(event.action).toBe("audit.export");
    expect(event.target).toBe("12 events");
    expect(event.at).toBe("2026-11-25T22:00:00.000Z");
  });

  it("adds the export to the log with a notice that counts what was exported", () => {
    const { events, notice } = afterExport({
      actorId: "person-noor",
      events: AUDIT_EVENTS,
      matching: 1,
      now: NOW,
    });
    expect(events).toHaveLength(AUDIT_EVENTS.length + 1);
    expect(events.at(-1)?.id).toBe(
      `ev-export-${String(AUDIT_EVENTS.length + 1)}`,
    );
    expect(notice).toBe("Exported 1 event. The export is in the log too.");
  });
});
