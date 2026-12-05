import { describe, expect, it } from "vitest";

import { GOAL } from "../testing/goal-fixtures";

import {
  draftOf,
  EMPTY_GOAL,
  GOAL_REQUIRED,
  LINE_REQUIRED,
  LINES_KEPT,
  readGoalDraft,
  readGoalUpdate,
} from "./draft";

describe("a goal draft", () => {
  it("is no goal when it holds no text and no line", () => {
    expect(readGoalDraft(EMPTY_GOAL)).toEqual({ status: "ready" });
    expect(
      readGoalDraft({ dod: [{ check: " ", text: "" }], text: "  " }),
    ).toEqual({ status: "ready" });
  });

  it("trims the texts, drops empty lines and names each line's check as its run", () => {
    expect(
      readGoalDraft({
        dod: [
          { check: " pnpm test ", text: " Tests pass. " },
          { check: "", text: "" },
          { check: "", text: "Docs updated." },
        ],
        text: " Ship the slice. ",
      }),
    ).toEqual({
      goal: {
        dod: [
          { run: "pnpm test", text: "Tests pass." },
          { text: "Docs updated." },
        ],
        text: "Ship the slice.",
      },
      status: "ready",
    });
  });

  it("needs the goal's text for its lines, and a line for each check", () => {
    expect(
      readGoalDraft({ dod: [{ check: "", text: "Tests pass." }], text: "" }),
    ).toEqual({ problem: GOAL_REQUIRED, status: "invalid" });
    expect(
      readGoalDraft({ dod: [{ check: "pnpm test", text: "" }], text: "Ship." }),
    ).toEqual({ problem: LINE_REQUIRED, status: "invalid" });
  });

  it("refuses what goal.set's schema refuses, in its words", () => {
    const reading = readGoalDraft({
      dod: Array.from({ length: 33 }, (_, index) => ({
        check: "",
        text: `Line ${String(index)}.`,
      })),
      text: "Ship.",
    });
    expect(reading.status).toBe("invalid");
    expect(reading).toHaveProperty(
      "problem",
      expect.stringMatching(/^The Node does not take this goal: /u),
    );
  });
});

describe("an edit of a goal", () => {
  it("starts from the goal's text and lines, each check in its field", () => {
    expect(draftOf(GOAL)).toEqual({
      dod: [
        { check: "pnpm test", text: "Tests pass." },
        { check: "", text: "Docs updated." },
      ],
      text: "Ship the slice.",
    });
  });

  it("sends nothing when nothing changed, and only what changed otherwise", () => {
    const same = readGoalDraft(draftOf(GOAL));
    if (same.status !== "ready" || same.goal === undefined)
      throw new Error("The goal reads.");
    expect(readGoalUpdate(GOAL, same.goal)).toEqual({ status: "unchanged" });
    expect(
      readGoalUpdate(GOAL, { ...same.goal, text: "Ship the docs." }),
    ).toEqual({ status: "ready", update: { text: "Ship the docs." } });
    const lines = [{ run: "pnpm test:e2e", text: "Tests pass." }];
    expect(readGoalUpdate(GOAL, { dod: lines, text: GOAL.text })).toEqual({
      status: "ready",
      update: { dod: lines },
    });
  });

  it("keeps a line once the goal has lines", () => {
    expect(readGoalUpdate(GOAL, { text: GOAL.text })).toEqual({
      problem: LINES_KEPT,
      status: "invalid",
    });
    expect(
      readGoalUpdate({ ...GOAL, dod: [] }, { text: "Ship the docs." }),
    ).toEqual({ status: "ready", update: { text: "Ship the docs." } });
  });
});
