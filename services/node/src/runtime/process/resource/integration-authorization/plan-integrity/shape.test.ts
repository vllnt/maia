import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../../errors/index.js";

import {
  asObject,
  assertExactKeys,
  mapStorageFailedToCorrupt,
  readString,
} from "./shape.js";

describe("asObject", () => {
  it("returns a plain object and refuses anything else", () => {
    const value = { a: 1 };
    expect(asObject(value, "The plan")).toBe(value);
    expect(() => asObject([], "The plan")).toThrow(
      "The plan must be an object.",
    );
    expect(() => asObject("text", "The plan")).toThrow(
      "The plan must be an object.",
    );
    expect(() => asObject(JSON.parse("null"), "The plan")).toThrow(
      "The plan must be an object.",
    );
  });
});

describe("assertExactKeys", () => {
  it("accepts the expected keys in any order", () => {
    expect(() => {
      assertExactKeys({ a: 2, b: 1 }, ["a", "b"], "The plan");
    }).not.toThrow();
  });

  it("refuses a missing or an extra key", () => {
    expect(() => {
      assertExactKeys({ a: 1 }, ["a", "b"], "The plan");
    }).toThrow("The plan has an unexpected object shape.");
    expect(() => {
      assertExactKeys({ a: 1, b: 2, c: 3 }, ["a", "b"], "The plan");
    }).toThrow("The plan has an unexpected object shape.");
  });
});

describe("readString", () => {
  it("reads a string field and names the field it misses", () => {
    expect(readString({ key: "value" }, "key", "The plan")).toBe("value");
    expect(() => readString({ key: 1 }, "key", "The plan")).toThrow(
      "The plan must contain string field 'key'.",
    );
  });
});

describe("mapStorageFailedToCorrupt", () => {
  it("turns a storage failure into corruption and keeps other errors", () => {
    expect(() =>
      mapStorageFailedToCorrupt(() => {
        throw makeNodeRuntimeError("storage_failed", "disk");
      }, "The plan is corrupt."),
    ).toThrow("The plan is corrupt.");
    expect(() =>
      mapStorageFailedToCorrupt(() => {
        throw new Error("other");
      }, "The plan is corrupt."),
    ).toThrow("other");
  });
});
