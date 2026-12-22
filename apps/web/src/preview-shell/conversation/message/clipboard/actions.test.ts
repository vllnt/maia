import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../../..";

import { actionsOf, copiedTextOf, MISSING, promptOf, turnOf } from "./actions";

/** A Claude Code reply names no turn; a Codex one does; a steer names none. */
const MESSAGES: readonly ConversationMessage[] = [
  { id: "msg-0", kind: "person", text: "Fix the login", turnId: "turn_1" },
  { id: "msg-1", kind: "assistant", text: "Done:\n```ts\nlogin()\n```" },
  { id: "msg-2", kind: "receipt", text: "Moved" },
  { id: "msg-3", kind: "person", text: "Now the tests", turnId: "turn_2" },
  { id: "msg-4", kind: "person", text: "and the lint" },
  { id: "msg-5", kind: "assistant", text: "Tests pass.", turnId: "turn_2" },
];

/** A native session from before Maia held it: no message names a turn. */
const UNNAMED: readonly ConversationMessage[] = [
  { id: "msg-0", kind: "person", text: "Hello" },
  { id: "msg-1", kind: "assistant", text: "Hi" },
];

const ids = (
  index: number,
  fork = true,
  messages: readonly ConversationMessage[] = MESSAGES,
) =>
  actionsOf(messages, index, { fork }).map(({ id, missing }) => [
    id,
    missing === undefined,
  ]);

const pointOf = (index: number, id: "fork" | "retry") =>
  actionsOf(MESSAGES, index, { fork: true }).find((action) => action.id === id)
    ?.point;

describe("promptOf", () => {
  it("finds the person's message above a reply", () => {
    expect(promptOf(MESSAGES, 5)).toBe("and the lint");
    expect(promptOf(MESSAGES, 1)).toBe("Fix the login");
  });

  it("finds nothing above the first message", () => {
    expect(promptOf(MESSAGES, 0)).toBeUndefined();
  });
});

describe("turnOf", () => {
  it("names a message's own turn, and a reply that names none the turn of its prompt", () => {
    expect(turnOf(MESSAGES, 0)).toBe("turn_1");
    expect(turnOf(MESSAGES, 1)).toBe("turn_1");
    expect(turnOf(MESSAGES, 5)).toBe("turn_2");
  });

  it("names no turn of a steer or of a session from before Maia", () => {
    expect(turnOf(MESSAGES, 4)).toBeUndefined();
    expect(turnOf(UNNAMED, 1)).toBeUndefined();
  });
});

describe("actionsOf", () => {
  it("gives a person's message copy, link, Fork and Edit at its turn", () => {
    expect(ids(0)).toEqual([
      ["copy", true],
      ["permalink", true],
      ["fork", true],
      ["edit", true],
    ]);
    expect(pointOf(0, "fork")).toEqual({ turnId: "turn_1" });
  });

  it("gives any reply its prompt, its code, Fork at its turn and Retry of its turn", () => {
    expect(ids(1)).toEqual([
      ["copy", true],
      ["copy-prompt", true],
      ["copy-code", true],
      ["permalink", true],
      ["fork", true],
      ["retry", true],
    ]);
    expect(pointOf(1, "fork")).toEqual({ turnId: "turn_1" });
    expect(pointOf(1, "retry")).toEqual({ rerun: {}, turnId: "turn_1" });
    expect(pointOf(5, "retry")).toEqual({ rerun: {}, turnId: "turn_2" });
  });

  it("leaves Fork, Retry and Edit off, saying why, where no turn is named or the page cannot fork", () => {
    const steer = actionsOf(MESSAGES, 4, { fork: true });
    expect(ids(4)).toContainEqual(["edit", false]);
    expect(steer.find(({ id }) => id === "fork")?.missing).toBe(
      MISSING.unnamed,
    );
    expect(ids(1, true, UNNAMED)).toContainEqual(["retry", false]);
    const offline = actionsOf(MESSAGES, 5, { fork: false });
    expect(offline.find(({ id }) => id === "retry")?.missing).toBe(
      MISSING.offline,
    );
  });

  it("edits a turn's first prompt alone: never a Codex steer in that turn, nor a prompt the Node cut short", () => {
    const codex: readonly ConversationMessage[] = [
      { id: "msg-0", kind: "person", text: "Fix it", turnId: "turn_1" },
      { id: "msg-1", kind: "person", text: "and lint", turnId: "turn_1" },
      {
        id: "msg-2",
        kind: "person",
        text: "Long",
        truncated: true,
        turnId: "turn_2",
      },
    ];
    const editOf = (index: number) =>
      actionsOf(codex, index, { fork: true }).find(({ id }) => id === "edit");
    expect([0, 1, 2].map((index) => editOf(index)?.missing)).toEqual([
      undefined,
      MISSING.steer,
      MISSING.cut,
    ]);
    expect(ids(1, true, codex)).toContainEqual(["edit", false]);
    expect(ids(2, true, codex)).toContainEqual(["edit", false]);
    expect(ids(1, true, codex)).toContainEqual(["fork", true]);
  });

  it("gives nothing to a receipt or a missing index", () => {
    expect(ids(2)).toEqual([]);
    expect(ids(9)).toEqual([]);
  });
});

describe("copiedTextOf", () => {
  it("copies the message, its prompt and its code", () => {
    expect(copiedTextOf("copy", MESSAGES, 5)).toBe("Tests pass.");
    expect(copiedTextOf("copy-prompt", MESSAGES, 1)).toBe("Fix the login");
    expect(copiedTextOf("copy-code", MESSAGES, 1)).toBe("login()");
  });

  it("copies nothing for the actions that are not copies", () => {
    expect(copiedTextOf("fork", MESSAGES, 5)).toBeUndefined();
    expect(copiedTextOf("permalink", MESSAGES, 5)).toBeUndefined();
  });
});
