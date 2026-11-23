import assert from "node:assert/strict";
import test from "node:test";

import * as Option from "effect/Option";

import { formatGoalResult } from "./format.js";

/** The protocol's absent value, taken from `Option` so no `null` literal appears. */
const NONE = Option.getOrNull(Option.none());
const at = "2026-11-03T12:00:00.000Z";
const DIGEST = `sha256:${"b".repeat(64)}`;
const sessionId = `session_${"c".repeat(32)}`;
const goal = (text: string) => ({
  digest: DIGEST,
  revision: "2",
  sessionId,
  setAt: at,
  text,
});
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: "command_1",
  createdAt: at,
  eventCursor: "3",
  method: "goal.update",
  receiptId: "receipt_1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: sessionId, type: "session-goal" },
  updatedAt: at,
} as const;
const shown = (text: string) =>
  formatGoalResult({
    command: "goal.show",
    result: {
      goal: goal(text),
      method: "goal.show",
      revision: "2",
      sessionId,
    },
  });

void test("a shown goal ends in one line break, whether or not its text did", () => {
  const expected = `Revision: 2\nDigest:   ${DIGEST}\nSet:      ${at}\n\nShip it.\n`;
  assert.equal(shown("Ship it."), expected);
  assert.equal(shown("Ship it.\n"), expected);
});

void test("a shown goal keeps its line breaks and tabs, and replaces every other control character", () => {
  assert.match(
    shown("a\tb\nc\u0007d\u202Ee\n"),
    /\n\na\tb\nc\uFFFDd\uFFFDe\n$/u,
  );
});

void test("a Session without a goal says so, never an empty result", () => {
  assert.equal(
    formatGoalResult({
      command: "goal.show",
      result: { goal: NONE, method: "goal.show", revision: "3", sessionId },
    }),
    "No goal.\n",
  );
});

void test("a set or an update is one line with its revision, digest, receipt and delivery", () => {
  assert.equal(
    formatGoalResult({
      command: "goal.update",
      result: {
        commandId: "command_1",
        delivery: "duplicate",
        expectedRevision: "1",
        goal: goal("Ship it."),
        method: "goal.update",
        receipt,
      },
    }),
    `${sessionId}\trevision 2\t${DIGEST}\treceipt_1\tduplicate\n`,
  );
});

void test("a clear is one line that says cleared and keeps the record's revision", () => {
  assert.equal(
    formatGoalResult({
      command: "goal.clear",
      result: {
        commandId: "command_1",
        delivery: "new",
        expectedRevision: "1",
        method: "goal.clear",
        receipt,
        revision: "2",
        sessionId,
      },
    }),
    `${sessionId}\tcleared\trevision 2\treceipt_1\tnew\n`,
  );
});
