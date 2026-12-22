import { describe, expect, it } from "vitest";

import type { AnswerOption } from "../../..";

import { answerOf, orderedOptions, rowOfKey } from "./answer";

const OPTIONS: readonly AnswerOption[] = [
  { id: "a", label: "Retry for two minutes" },
  { hint: "Can run long", id: "b", label: "Keep trying" },
  { id: "c", label: "Stop" },
];

describe("orderedOptions", () => {
  it("lists the recommended option first and keeps the rest in order", () => {
    expect(orderedOptions(OPTIONS, "b").map(({ id }) => id)).toEqual([
      "b",
      "a",
      "c",
    ]);
  });

  it("keeps the order when nothing is recommended or the id is unknown", () => {
    expect(orderedOptions(OPTIONS)).toBe(OPTIONS);
    expect(orderedOptions(OPTIONS, "zzz")).toBe(OPTIONS);
  });
});

describe("rowOfKey", () => {
  it.each([
    ["1", 0],
    ["2", 1],
    ["4", 3],
  ])("reads %s as row %i", (key, row) => {
    expect(rowOfKey(key, 4)).toBe(row);
  });

  it.each(["0", "a", "Enter", "10", "", " "])("ignores %j", (key) => {
    expect(rowOfKey(key, 9)).toBeUndefined();
  });

  it("ignores a number past the last row", () => {
    expect(rowOfKey("5", 4)).toBeUndefined();
    expect(rowOfKey("9", 9)).toBe(8);
  });
});

describe("answerOf", () => {
  it("answers with the chosen option's id and label", () => {
    expect(answerOf(OPTIONS, 1, "")).toEqual({
      kind: "option",
      optionId: "b",
      text: "Keep trying",
    });
  });

  it("answers with the person's own words from the last row", () => {
    expect(answerOf(OPTIONS, 3, "  Ask me again tomorrow ")).toEqual({
      kind: "text",
      text: "Ask me again tomorrow",
    });
  });

  it("gives no answer while nothing is chosen, or the last row is empty", () => {
    expect(answerOf(OPTIONS, undefined, "typed")).toBeUndefined();
    expect(answerOf(OPTIONS, 3, "   ")).toBeUndefined();
  });

  it("gives no answer for a row past the last", () => {
    expect(answerOf(OPTIONS, 4, "typed")).toBeUndefined();
  });

  it("ignores typed text when an option is chosen", () => {
    expect(answerOf(OPTIONS, 0, "typed")?.kind).toBe("option");
  });
});
