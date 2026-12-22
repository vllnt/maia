import { describe, expect, it } from "vitest";

import { answersOf, type AskedQuestion, OTHER, pickedOf } from "./questions";

const QUESTIONS: readonly AskedQuestion[] = [
  {
    multiSelect: false,
    options: [
      { hint: "A server.", id: "option_1", label: "Postgres" },
      { id: "option_2", label: "SQLite" },
    ],
    question: "Which store?",
  },
  {
    multiSelect: true,
    options: [
      { id: "option_1", label: "Lint" },
      { id: "option_2", label: "Tests" },
    ],
    question: "Which checks run?",
  },
];

const NONE = [new Set<string>(), new Set<string>()];

describe("pickedOf", () => {
  it("replaces a single-choice pick and toggles a multi-choice one", () => {
    const single = { index: 0, multiSelect: false };
    const multi = { index: 1, multiSelect: true };
    const first = pickedOf(pickedOf(NONE, single, { id: "option_1" }), single, {
      id: OTHER,
    });
    expect([...(first[0] ?? [])]).toEqual([OTHER]);
    const both = pickedOf(pickedOf(first, multi, { id: "option_1" }), multi, {
      id: OTHER,
    });
    expect([...(both[1] ?? [])]).toEqual(["option_1", OTHER]);
    expect([...(pickedOf(both, multi, { id: "option_1" })[1] ?? [])]).toEqual([
      OTHER,
    ]);
    expect([
      ...(pickedOf(both, multi, { id: OTHER, keep: true })[1] ?? []),
    ]).toEqual(["option_1", OTHER]);
  });
});

describe("answersOf", () => {
  it("answers only once every question has a label or typed words", () => {
    const picks = [new Set(["option_2"]), new Set(["option_1", OTHER])];
    expect(answersOf(QUESTIONS, picks, ["", "  e2e  "])).toEqual([
      ["SQLite"],
      ["Lint", "e2e"],
    ]);
    expect(
      answersOf(QUESTIONS, [new Set(["option_1"]), new Set()], ["", ""]),
    ).toBeUndefined();
    expect(
      answersOf(QUESTIONS, [new Set([OTHER]), new Set(["option_2"])], [" "]),
    ).toBeUndefined();
  });
});
