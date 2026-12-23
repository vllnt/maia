import { describe, expect, it } from "vitest";

import { liveOf, reasonOf } from "./releases.js";

describe("liveOf", () => {
  it("reads the version and the previous release from key=value lines", () => {
    expect(liveOf("version=1.2.3\nprevious=1.2.2\n")).toEqual({
      previous: "1.2.2",
      version: "1.2.3",
    });
  });

  it("keeps a missing field empty and skips lines without a key", () => {
    expect(liveOf("=orphan\nnoise\nversion=1.2.3")).toEqual({
      previous: "",
      version: "1.2.3",
    });
  });

  it("keeps the equals signs of a value", () => {
    expect(liveOf("version=a=b").version).toBe("a=b");
  });
});

describe("reasonOf", () => {
  it("is empty when the step wrote nothing to stderr", () => {
    expect(reasonOf("")).toBe("");
    expect(reasonOf("  \n\n")).toBe("");
  });

  it("quotes the first line that has text", () => {
    expect(reasonOf("\nno space left\nsecond line")).toBe(": no space left");
  });
});
