import { describe, expect, it } from "vitest";

import type { HarnessEntry } from "../../../chat-tools";
import { COMMANDS } from "../../commands";

import { pickWith } from "./use-menu";

const entry = (
  name: string,
  rest: Partial<HarnessEntry> = {},
): HarnessEntry => ({
  class: "mutating",
  name,
  summary: "Asks before it runs",
  takesArguments: false,
  ...rest,
});

/** A pick of `item`: what it sent, what it wrote in the field, and what it told the menu. */
const picked = (item: Parameters<ReturnType<typeof pickWith>>[0]) => {
  const sent: string[] = [];
  const drafts: string[] = [];
  const after: boolean[] = [];
  pickWith(
    {
      onDraftChange: (value) => {
        drafts.push(value);
      },
      onSend: (text) => {
        sent.push(text);
      },
    },
    (ran) => {
      after.push(ran);
    },
  )(item);
  return { after, drafts, sent };
};

describe("a pick from the command menu", () => {
  it("runs a command that takes no text and shuts the menu at this draft", () => {
    expect(picked({ entry: entry("clear"), kind: "harness" })).toEqual({
      after: [true],
      drafts: [],
      sent: ["/clear"],
    });
  });

  it("completes a command that takes text, and the menu stays open", () => {
    expect(
      picked({
        entry: entry("review", { takesArguments: true }),
        kind: "harness",
      }),
    ).toEqual({ after: [false], drafts: ["/review "], sent: [] });
    const goal = COMMANDS.find(({ name }) => name === "goal");
    if (goal === undefined) throw new Error("Maia lists /goal.");
    expect(picked({ kind: "app", spec: goal }).after).toEqual([false]);
  });

  it("takes no pick of a held row", () => {
    expect(
      picked({
        entry: entry("compact", { class: "refused" }),
        kind: "harness",
      }),
    ).toEqual({ after: [], drafts: [], sent: [] });
  });
});
