import { describe, expect, it } from "vitest";

import { occurrencesOf, selectedOf } from "./highlight";
import { contextStartOf, holdsMatch, nextMatch, pageOf } from "./state";

describe("find in a Session", () => {
  it("wraps occurrence navigation and requests the page of the selected occurrence", () => {
    expect(nextMatch(0, -1, 53)).toBe(52);
    expect(nextMatch(52, 1, 53)).toBe(0);
    expect(nextMatch(0, 1, 0)).toBe(0);
    expect(pageOf(49)).toBe(0);
    expect(pageOf(50)).toBe(50);
  });

  it("reads a bounded window containing a hit even if native entries are sparse", () => {
    expect(contextStartOf(2)).toBe(0);
    expect(contextStartOf(227)).toBe(213);
    expect(contextStartOf(249)).toBe(213);
  });

  it("maps the second literal match when the rendered text preserves the source", () => {
    const source = "a+b and A+B";
    expect(occurrencesOf(source, "a+b")).toEqual([
      { end: 3, start: 0 },
      { end: 11, start: 8 },
    ]);
    expect(
      selectedOf(source, source, {
        after: "",
        before: "a+b and ",
        match: "A+B",
        messageIndex: 51,
        start: 8,
      }),
    ).toEqual({ end: 11, start: 8 });
  });

  it("uses the exact excerpt when Markdown creates a match with the same ordinal", () => {
    expect(
      selectedOf("# Title\n\nLater `#` Title", "TitleLater # Title", {
        after: "\n\nLater `#` Title",
        before: "",
        match: "# Title",
        messageIndex: 0,
        start: 0,
      }),
    ).toBeUndefined();
  });

  it("accepts a loaded hit only when its text and context still match", () => {
    const hit = {
      after: " ends",
      before: "One ",
      match: "hit",
      messageIndex: 2,
      start: 4,
    };
    expect(
      holdsMatch([{ id: "msg-2", kind: "person", text: "One hit ends" }], hit),
    ).toBe(true);
    expect(
      holdsMatch([{ id: "msg-2", kind: "person", text: "New hit ends" }], hit),
    ).toBe(false);
    expect(
      holdsMatch([{ id: "msg-3", kind: "person", text: "One hit ends" }], hit),
    ).toBe(false);
  });
});
