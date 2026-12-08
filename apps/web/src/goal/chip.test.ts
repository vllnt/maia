import type { GoalShowResult } from "@maiaos/protocol";
import type { SessionGoal } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { GOAL } from "../testing/goal-fixtures";

import { movedOf, textSaveOf } from "./chip";

/** What the Node sends for no goal: the record as it arrives. */
const NONE = JSON.parse("null") as null;

const shownOf = (goal: null | SessionGoal): GoalShowResult => ({
  goal,
  method: "goal.show",
  revision: goal?.revision ?? NONE,
  sessionId: GOAL.sessionId,
});

describe("the goal chip's sheet", () => {
  it("saves a new goal, a changed text, and nothing for the text it opened on", () => {
    const save = (goal: null | SessionGoal, text: string) =>
      textSaveOf(GOAL.sessionId, { opened: shownOf(goal), text });
    expect(save(NONE, "Ship it.").program).toBeDefined();
    expect(save(GOAL, "Ship the docs.").program).toBeDefined();
    expect(save(GOAL, GOAL.text)).toEqual({});
  });

  it("asks for the text instead of saving an empty goal", () => {
    const plan = textSaveOf(GOAL.sessionId, {
      opened: shownOf(NONE),
      text: "  ",
    });
    expect(plan.program).toBeUndefined();
    expect(plan.problem).toBeDefined();
  });

  it("names the goal as it stands once it moved since the sheet opened", () => {
    const editing = { opened: shownOf(GOAL), text: "Ship the docs." };
    expect(movedOf(undefined, GOAL)).toBeUndefined();
    expect(movedOf(editing, GOAL)).toBeUndefined();
    expect(
      movedOf(editing, { ...GOAL, revision: "4", text: "Ship it all." }),
    ).toBe("Ship it all.");
    expect(movedOf(editing, NONE)).toBe("No goal.");
  });
});
