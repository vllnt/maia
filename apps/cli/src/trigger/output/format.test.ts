import assert from "node:assert/strict";
import test from "node:test";

import { formatTriggerResult } from "./format.js";

const at = "2026-12-08T09:00:00.000Z";
const sessionId = `session_${"c".repeat(32)}`;
const watchedId = `session_${"d".repeat(32)}`;
const FIRST = `trg_${"1".repeat(32)}`;
const SECOND = `trg_${"2".repeat(32)}`;

const trigger = {
  createdAt: at,
  createdBy: "actor_local_user",
  delivery: "steer",
  expiresAt: "2026-12-09T09:00:00.000Z",
  firesUsed: 1,
  maxFires: 3,
  origin: "person",
  sessionId,
  source: "session",
  state: "armed",
  target: { sessionId: watchedId },
  topics: ["turn.settled", "question"],
  triggerId: FIRST,
  updatedAt: at,
} as const;
const { target: _target, ...untargeted } = trigger;
const timed = {
  ...untargeted,
  firesUsed: 0,
  maxFires: 1,
  nextDueAt: at,
  schedule: { at },
  source: "time",
  topics: ["due"],
  triggerId: SECOND,
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_1",
  createdAt: at,
  eventCursor: "3",
  method: "trigger.cancel",
  receiptId: "receipt_1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: sessionId, type: "session-trigger" },
  updatedAt: at,
} as const;

void test("a cancel prints one line per trigger it names, with the receipt and whether the command was new", () => {
  assert.equal(
    formatTriggerResult({
      command: "trigger.cancel",
      result: {
        commandId: "command_1",
        delivery: "duplicate",
        method: "trigger.cancel",
        receipt,
        triggers: [
          { ...trigger, state: "cancelled" },
          { ...timed, state: "fired" },
        ],
      },
    }),
    `${FIRST}\tcancelled\treceipt_1\tduplicate\n${SECOND}\tfired\treceipt_1\tduplicate\n`,
  );
});

void test("a list names what each trigger watches: the Session, the instant, the interval or the pull request link", () => {
  const listed = formatTriggerResult({
    command: "trigger.list",
    result: {
      items: [
        trigger,
        timed,
        { ...timed, schedule: { everyMinutes: 30 }, triggerId: SECOND },
        {
          ...trigger,
          maxFires: 100,
          source: "pull_request",
          target: { linkId: "prl_0001" },
          topics: ["merged"],
        },
      ],
      method: "trigger.list",
    },
  })
    .split("\n")
    .map((row) => row.split(/\s{2,}/u));
  assert.deepEqual(listed.slice(1, 5), [
    [
      FIRST,
      sessionId,
      "session",
      "armed",
      "1/3",
      watchedId,
      "turn.settled,question",
    ],
    [SECOND, sessionId, "time", "armed", "0/1", `at ${at}`, "due"],
    [SECOND, sessionId, "time", "armed", "0/1", "every 30m", "due"],
    [FIRST, sessionId, "pull_request", "armed", "1/100", "prl_0001", "merged"],
  ]);
});

void test("a show prints the record, then the newest fires, and leaves out what the trigger lacks", () => {
  const shown = formatTriggerResult({
    command: "trigger.show",
    result: {
      fires: [
        {
          eventKey: "turn:turn_01",
          occurredAt: at,
          outcome: "refused",
          refusalCode: "session_archived",
          topic: "turn.settled",
        },
      ],
      method: "trigger.show",
      trigger: {
        ...trigger,
        note: "Review it.",
        state: "failed",
        stateReason: "session_archived",
      },
    },
  });
  assert.match(shown, /^Trigger: +trg_1{32}\n/u);
  assert.match(shown, /\nReason: +session_archived\n/u);
  assert.match(shown, /\nNote: +Review it\.\n/u);
  assert.doesNotMatch(shown, /Next due:/u);
  assert.ok(
    shown.endsWith(
      `\nFires:\n${at}\tturn.settled\trefused\tsession_archived\tturn:turn_01\n`,
    ),
  );
});
