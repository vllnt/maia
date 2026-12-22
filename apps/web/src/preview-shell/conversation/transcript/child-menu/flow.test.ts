import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../../..";

import { AWAY_PX, flowOf, isAway } from "./flow";

const person = (id: string): ConversationMessage => ({
  id,
  kind: "person",
  text: "Hi",
});
const assistant = (id: string): ConversationMessage => ({
  id,
  kind: "assistant",
  text: "Hello",
});
const child = (id: string): ConversationMessage => ({
  id,
  kind: "child-session",
  session: { executor: "alpha", id: `s-${id}`, title: "Work" },
});

const receipt = (id: string): ConversationMessage => ({
  id,
  kind: "receipt",
  text: "Moved from studio-mac to build-linux-1 by AR",
});

const gaps = (messages: readonly ConversationMessage[]) =>
  flowOf(messages).map((item) => item.gap);

describe("flowOf gaps", () => {
  it("puts no space above the first message", () => {
    expect(gaps([person("a")])).toEqual(["none"]);
    expect(gaps([])).toEqual([]);
  });

  it("opens a turn after a person and a user turn after an assistant", () => {
    expect(gaps([person("a"), assistant("b"), person("c")])).toEqual([
      "none",
      "turn",
      "turn-user",
    ]);
  });

  it("separates consecutive paragraphs of one speaker", () => {
    expect(gaps([assistant("a"), assistant("b")])).toEqual([
      "none",
      "paragraph",
    ]);
    expect(gaps([person("a"), person("b")])).toEqual(["none", "paragraph"]);
  });

  it("sets a child row under its paragraph and stacks the next child tight", () => {
    expect(gaps([assistant("a"), child("b"), child("c")])).toEqual([
      "none",
      "child-first",
      "child",
    ]);
  });

  it("sets a receipt apart as its own turn, whoever spoke before it", () => {
    expect(gaps([person("a"), receipt("b")])).toEqual(["none", "turn"]);
    expect(gaps([assistant("a"), receipt("b")])).toEqual(["none", "turn"]);
  });

  it("opens a user turn after a receipt", () => {
    expect(gaps([receipt("a"), person("b")])).toEqual(["none", "turn-user"]);
  });

  it("returns to a user turn after the children", () => {
    expect(gaps([assistant("a"), child("b"), person("c")])).toEqual([
      "none",
      "child-first",
      "turn-user",
    ]);
    expect(gaps([assistant("a"), child("b"), assistant("c")])).toEqual([
      "none",
      "child-first",
      "turn-user",
    ]);
  });
});

const connectors = (messages: readonly ConversationMessage[]) =>
  flowOf(messages).map((item) => item.connector);

describe("flowOf connectors", () => {
  it("starts the first child's elbow at the paragraph and joins the rest to the row above", () => {
    expect(connectors([assistant("a"), child("b"), child("c")])).toEqual([
      "none",
      "start",
      "join",
    ]);
  });

  it("draws no elbow for a receipt", () => {
    expect(connectors([assistant("a"), receipt("b")])).toEqual([
      "none",
      "none",
    ]);
  });

  it("draws only the elbow for a child with no paragraph above it", () => {
    expect(connectors([person("a"), child("b")])).toEqual(["none", "tail"]);
    expect(connectors([child("a")])).toEqual(["tail"]);
  });
});

const tool = (
  id: string,
  outcome?: "failed" | "succeeded",
  turnId = "turn_1",
): ConversationMessage => ({
  id,
  kind: "tool",
  name: "Bash",
  output: id,
  turnId,
  ...(outcome === undefined ? {} : { outcome }),
});

const approval = (id: string): ConversationMessage => ({
  approval: {
    at: "2026-12-07T10:42:00.000Z",
    by: "You",
    outcome: "approved",
    summary: "Bash",
  },
  id,
  kind: "approval",
});

/** Each item as its id, or its steps' ids joined by "+". */
const shape = (
  messages: readonly ConversationMessage[],
  working = false,
  previews = (_text: string) => false,
) =>
  flowOf(messages, { previews, working }).map(
    ({ message, steps }) => steps?.map(({ id }) => id).join("+") ?? message.id,
  );

describe("flowOf steps", () => {
  const ok = "succeeded";

  it("keeps a run of two apart and folds three or more of one turn", () => {
    expect(shape([tool("a", ok), tool("b", ok)])).toEqual(["a", "b"]);
    expect(
      shape([person("p"), tool("a", ok), tool("b", ok), tool("c", ok)]),
    ).toEqual(["p", "a+b+c"]);
  });

  it("ends a run at a failed or unknown step, an approval and another turn", () => {
    const run = [tool("a", ok), tool("b", ok), tool("c", ok)];
    expect(shape([...run, tool("f", "failed"), ...run])).toEqual([
      "a+b+c",
      "f",
      "a+b+c",
    ]);
    expect(
      shape([tool("a", ok), tool("u"), tool("b", ok), tool("c", ok)]),
    ).toEqual(["a", "u", "b", "c"]);
    expect(
      shape([tool("a", ok), tool("b", ok), approval("x"), tool("c", ok)]),
    ).toEqual(["a", "b", "x", "c"]);
    expect(
      shape([tool("a", ok), tool("b", ok), tool("c", ok, "turn_2")]),
    ).toEqual(["a", "b", "c"]);
  });

  it("keeps the steps of a running turn open and a previewing step apart", () => {
    const run = [tool("a", ok), tool("b", ok), tool("c", ok)];
    expect(shape([person("p"), ...run], true)).toEqual(["p", "a", "b", "c"]);
    expect(shape([...run, assistant("r")], true)).toEqual(["a+b+c", "r"]);
    expect(shape(run, false, (text) => text === "b")).toEqual(["a", "b", "c"]);
  });

  it("stacks steps with no space between them", () => {
    expect(gaps([assistant("r"), tool("a"), tool("b")])).toEqual([
      "none",
      "paragraph",
      "none",
    ]);
  });
});

describe("isAway", () => {
  it("is false at the latest message and within the threshold", () => {
    expect(isAway(0)).toBe(false);
    expect(isAway(-AWAY_PX)).toBe(false);
  });

  it("is true once the person scrolls further up", () => {
    expect(isAway(-AWAY_PX - 1)).toBe(true);
    expect(isAway(-2000)).toBe(true);
  });
});
