import { describe, expect, it } from "vitest";

import { edge, hasNext, key } from "./levels.js";

describe("key", () => {
  it("joins the kind and the ID", () => {
    expect(key("session", "session_1")).toBe("session:session_1");
  });
});

describe("edge", () => {
  it("names both ends and the kind of the link", () => {
    expect(edge("project:a", "contains", "workspace:b")).toEqual({
      from: "project:a",
      kind: "contains",
      to: "workspace:b",
    });
  });
});

describe("hasNext", () => {
  it("is true when any page has a cursor for more", () => {
    expect(hasNext([{}, { nextCursor: "cursor_2" }])).toBe(true);
  });

  it("is false when no page has one, or there is no page", () => {
    expect(hasNext([{}, {}])).toBe(false);
    expect(hasNext([])).toBe(false);
  });
});
