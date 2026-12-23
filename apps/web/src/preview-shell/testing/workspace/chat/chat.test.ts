import { describe, expect, it } from "vitest";

import { SYNC_QUESTION } from "../sessions";

import { CONVERSATIONS } from "./conversations";
import { PICKER_OPTIONS, PICKERS } from "./pickers";
import { TURNS } from "./turns";

describe("the sample conversations (test data)", () => {
  it("opens every picker on an executor the picker offers", () => {
    const offered = new Set(PICKER_OPTIONS.executors.map(({ id }) => id));
    expect(
      Object.entries(PICKERS)
        .filter(([, { executor }]) => !offered.has(executor ?? ""))
        .map(([id]) => id),
    ).toEqual([]);
  });

  it("keeps a conversation for every Session that has a turn", () => {
    expect(
      Object.keys(TURNS).filter((id) => CONVERSATIONS[id] === undefined),
    ).toEqual([]);
  });

  it("asks in the turn the question that the row asks", () => {
    expect(TURNS["pantry-sync"]).toMatchObject({
      kind: "question",
      question: SYNC_QUESTION,
    });
  });
});
