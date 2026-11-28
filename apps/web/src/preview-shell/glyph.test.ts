import { describe, expect, it } from "vitest";

import { panelDotOf, railMarkOf } from "./glyph";

describe("railMarkOf", () => {
  it.each([
    ["needs-you", "question"],
    ["failed", "alert"],
    ["unread", "unread"],
    ["running", "age"],
    ["idle", "age"],
    ["done", "age"],
  ] as const)("marks a %s row with %s", (status, mark) => {
    expect(railMarkOf(status)).toBe(mark);
  });
});

describe("panelDotOf", () => {
  it.each([
    ["needs-you", "attention"],
    ["failed", "failed"],
    ["running", "open"],
    ["idle", "open"],
    ["unread", "open"],
    ["done", "done"],
  ] as const)("dots a %s row with %s", (status, dot) => {
    expect(panelDotOf(status)).toBe(dot);
  });
});
