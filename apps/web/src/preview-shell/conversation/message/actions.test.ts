import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../..";

import { actionsOf, copiedTextOf, MISSING, promptOf } from "./actions";

const MESSAGES: readonly ConversationMessage[] = [
  { id: "msg-0", kind: "person", text: "Fix the login" },
  { id: "msg-1", kind: "assistant", text: "Done:\n```ts\nlogin()\n```" },
  { id: "msg-2", kind: "receipt", text: "Moved" },
  { id: "msg-3", kind: "person", text: "Now the tests" },
  { id: "msg-4", kind: "assistant", text: "Tests pass." },
];

const ids = (index: number, fork = false) =>
  actionsOf(MESSAGES, index, { fork }).map(({ id, missing }) => [
    id,
    missing === undefined,
  ]);

describe("promptOf", () => {
  it("finds the person's message above a reply", () => {
    expect(promptOf(MESSAGES, 4)).toBe("Now the tests");
    expect(promptOf(MESSAGES, 1)).toBe("Fix the login");
  });

  it("finds nothing above the first message", () => {
    expect(promptOf(MESSAGES, 0)).toBeUndefined();
  });
});

describe("actionsOf", () => {
  it("gives a person's message copy, link, and edit disabled with what it needs", () => {
    expect(ids(0)).toEqual([
      ["copy", true],
      ["permalink", true],
      ["fork", false],
      ["edit", false],
    ]);
    expect(actionsOf(MESSAGES, 0, { fork: false }).at(-1)?.missing).toBe(
      MISSING.edit,
    );
  });

  it("gives a reply its prompt and its code, and retry disabled", () => {
    expect(ids(1)).toEqual([
      ["copy", true],
      ["copy-prompt", true],
      ["copy-code", true],
      ["permalink", true],
      ["fork", false],
      ["retry", false],
    ]);
  });

  it("runs Fork on the newest reply only, when the conversation can fork", () => {
    expect(ids(4, true)).toContainEqual(["fork", true]);
    expect(ids(1, true)).toContainEqual(["fork", false]);
    expect(ids(4, false)).toContainEqual(["fork", false]);
  });

  it("gives nothing to a receipt or a missing index", () => {
    expect(ids(2)).toEqual([]);
    expect(ids(9)).toEqual([]);
  });
});

describe("copiedTextOf", () => {
  it("copies the message, its prompt and its code", () => {
    expect(copiedTextOf("copy", MESSAGES, 4)).toBe("Tests pass.");
    expect(copiedTextOf("copy-prompt", MESSAGES, 4)).toBe("Now the tests");
    expect(copiedTextOf("copy-code", MESSAGES, 1)).toBe("login()");
  });

  it("copies nothing for the actions that are not copies", () => {
    expect(copiedTextOf("fork", MESSAGES, 4)).toBeUndefined();
    expect(copiedTextOf("permalink", MESSAGES, 4)).toBeUndefined();
  });
});
