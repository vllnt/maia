import { describe, expect, it } from "vitest";

import { decodeActivationRow, decodeInstructionRow } from "./schema.js";

describe("decodeInstructionRow", () => {
  it("reads the instruction column", () => {
    expect(decodeInstructionRow({ instruction: "Run the tests." })).toEqual({
      instruction: "Run the tests.",
    });
  });

  it("refuses a row without an instruction", () => {
    expect(() => decodeInstructionRow({})).toThrow();
  });
});

describe("decodeActivationRow", () => {
  it("refuses a row that is not an activation", () => {
    expect(() => decodeActivationRow({ status: "running" })).toThrow();
  });
});
