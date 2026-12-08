import { describe, expect, it } from "vitest";

import {
  customStartOf,
  customUntilOf,
  snoozeChoicesOf,
  wakeWordsOf,
} from "./choices";

/** An instant on the person's own clock, as ISO. */
const local = (hours: number, minutes = 0) =>
  new Date(2026, 11, 8, hours, minutes).toISOString();

describe("the snooze choices", () => {
  it("offers 1 hour, Tonight at 19:00 and Tomorrow at 9:00 in the morning", () => {
    const now = local(10);
    expect(snoozeChoicesOf(now)).toStrictEqual([
      { label: "1 hour", until: local(11) },
      { label: "Tonight", until: local(19) },
      { label: "Tomorrow", until: new Date(2026, 11, 9, 9).toISOString() },
    ]);
  });

  it("drops Tonight once 19:00 is an hour off or past", () => {
    expect(snoozeChoicesOf(local(18)).map(({ label }) => label)).toStrictEqual([
      "1 hour",
      "Tomorrow",
    ]);
    expect(snoozeChoicesOf(local(22)).map(({ label }) => label)).toStrictEqual([
      "1 hour",
      "Tomorrow",
    ]);
  });

  it("takes a custom time after now and refuses an empty or past one", () => {
    const now = local(10);
    expect(customUntilOf("2026-12-08T12:30", now)).toBe(local(12, 30));
    expect(customUntilOf("2026-12-08T09:00", now)).toBeUndefined();
    expect(customUntilOf("", now)).toBeUndefined();
    expect(customStartOf(local(10, 5))).toBe("2026-12-08T11:05");
  });

  it("says when a snooze ends with the day and the time", () => {
    expect(wakeWordsOf(local(9))).toMatch(/9:00/u);
  });
});
