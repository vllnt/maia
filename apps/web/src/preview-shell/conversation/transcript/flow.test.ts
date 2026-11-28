import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../..";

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
