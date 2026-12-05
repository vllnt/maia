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
  budget: NONE,
  digest: DIGEST,
  dod: [],
  revision: "2",
  sessionId,
  setAt: at,
  state: "active" as const,
  text,
  version: 2,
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
  const expected = `Revision: 2\nVersion:  2\nState:    active\nDigest:   ${DIGEST}\nSet:      ${at}\n\nShip it.\n`;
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

void test("a set or an update is one line with its revision, state, digest, receipt and delivery", () => {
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
    `${sessionId}\trevision 2\tactive\t${DIGEST}\treceipt_1\tduplicate\n`,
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

void test("a shown goal names its state and spent budget, then numbers its definition of done with the evidence of each line done", () => {
  const text = formatGoalResult({
    command: "goal.show",
    result: {
      goal: {
        ...goal("Ship it."),
        budget: { limit: 10, unit: "turns", used: 3 },
        dod: [
          {
            done: { at, by: "actor_local_user", evidence: "commit 1a2b3c4" },
            line: 1,
            text: "Tests pass.",
          },
          { done: NONE, line: 2, text: "Docs \u0007updated." },
        ],
        state: "paused",
      },
      method: "goal.show",
      revision: "2",
      sessionId,
    },
  });
  assert.equal(
    text,
    `Revision: 2\nVersion:  2\nState:    paused\nBudget:   3/10 turns\nDigest:   ${DIGEST}\nSet:      ${at}\n\nShip it.\n1. [x] Tests pass. (commit 1a2b3c4, actor_local_user)\n2. [ ] Docs \uFFFDupdated.\n`,
  );
});

void test("a mark and a transition are one line with the goal's new revision and state", () => {
  const moved = {
    commandId: "command_1",
    delivery: "new" as const,
    expectedRevision: "1",
    goal: { ...goal("Ship it."), state: "done" as const },
    receipt,
  };
  assert.equal(
    formatGoalResult({
      command: "goal.transition",
      result: { ...moved, method: "goal.transition" },
    }),
    `${sessionId}\trevision 2\tdone\t${DIGEST}\treceipt_1\tnew\n`,
  );
  assert.equal(
    formatGoalResult({
      command: "goal.mark",
      result: { ...moved, method: "goal.mark" },
    }),
    `${sessionId}\trevision 2\tdone\t${DIGEST}\treceipt_1\tnew\n`,
  );
});

void test("a shown goal names each line's check, and the versions asked for, the current one marked", () => {
  const text = formatGoalResult({
    command: "goal.show",
    result: {
      goal: {
        ...goal("Ship it."),
        dod: [{ done: NONE, line: 1, run: "pnpm test", text: "Tests pass." }],
      },
      history: [
        {
          digest: DIGEST,
          dod: [],
          setAt: at,
          setBy: "actor_local_user",
          text: "Ship it.",
          version: 2,
        },
        {
          digest: DIGEST,
          dod: [],
          setAt: at,
          text: "Start.\nThen more.",
          version: 1,
        },
      ],
      method: "goal.show",
      revision: "2",
      sessionId,
    },
  });
  assert.equal(
    text,
    `Revision: 2\nVersion:  2\nState:    active\nDigest:   ${DIGEST}\nSet:      ${at}\n\nShip it.\n1. [ ] Tests pass. Check: pnpm test\n\nHistory:\nversion 2\tcurrent\t${at}\tactor_local_user\tShip it.\nversion 1\tearlier\t${at}\t-\tStart.\n`,
  );
});
