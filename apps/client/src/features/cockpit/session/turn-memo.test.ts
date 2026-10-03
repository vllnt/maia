import assert from "node:assert/strict";
import test from "node:test";

import {
  initialSessionAttachView,
  reduceSessionAttach,
  type SessionAttachView,
} from "@maiaos/client-core/session-attach";
import {
  initialLiveState,
  projectConversation,
} from "@maiaos/client-core/session-view";

import { sameTurn, sameTurnEntry } from "./turn-memo.ts";

type Frame = Parameters<typeof reduceSessionAttach>[1];
type StreamRecord = Extract<
  Frame,
  { readonly kind: "records" }
>["data"]["records"][number];

const SESSION = "session_memo";

const envelope = {
  correlationId: "attach_memo",
  operationId: "session.attach",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  streamId: "stream_memo",
} as const;

const at = (sequence: number, turnId: string) =>
  ({
    epoch: "instance_memo",
    recordedAt: "2026-10-03T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sequence,
    sessionId: SESSION,
    turnId,
  }) as const;

const records = (...items: readonly StreamRecord[]): Frame => ({
  ...envelope,
  data: { records: items },
  kind: "records",
  terminal: false,
});

const answer = (sequence: number, turnId: string): StreamRecord => ({
  ...at(sequence, turnId),
  item: { kind: "message", role: "assistant", text: "" },
  itemId: `item_${turnId}`,
  type: "item.started",
});

const delta = (sequence: number, turnId: string): StreamRecord => ({
  ...at(sequence, turnId),
  delta: "more ",
  itemId: `item_${turnId}`,
  type: "item.delta",
});

const conversationOf = (view: SessionAttachView) =>
  projectConversation([], { ...initialLiveState, status: "live", view });

void test("a streamed delta re-renders only the turn it changed", () => {
  const attached = reduceSessionAttach(initialSessionAttachView, {
    ...envelope,
    data: { epoch: "instance_memo", mode: "replay", sessionId: SESSION },
    kind: "attached",
    terminal: false,
  });
  const two = reduceSessionAttach(
    attached,
    records(
      { ...at(1, "turn_a"), type: "turn.started" },
      answer(2, "turn_a"),
      { ...at(3, "turn_b"), type: "turn.started" },
      answer(4, "turn_b"),
    ),
  );
  const next = reduceSessionAttach(two, records(delta(5, "turn_b")));
  const [firstBefore, secondBefore] = conversationOf(two);
  const [firstAfter, secondAfter] = conversationOf(next);
  assert.ok(firstBefore && firstAfter && secondBefore && secondAfter);
  assert.notEqual(firstBefore, firstAfter);
  assert.equal(sameTurn(firstBefore, firstAfter), true);
  assert.equal(sameTurn(secondBefore, secondAfter), false);
  assert.equal(secondAfter.items[0]?.text, "more ");
});

void test("a settled turn renders again even with the same items", () => {
  const turn = {
    items: [],
    status: "running",
    turnId: "turn_a",
  } as const;
  assert.equal(sameTurn(turn, { ...turn }), true);
  assert.equal(sameTurn(turn, { ...turn, status: "completed" }), false);
  assert.equal(sameTurn(turn, { ...turn, responseText: "Done." }), false);
  assert.equal(sameTurn(turn, { ...turn, turnId: "turn_b" }), false);
});

void test("a busy flip re-renders only a turn that holds an approval", () => {
  const attached = reduceSessionAttach(initialSessionAttachView, {
    ...envelope,
    data: { epoch: "instance_memo", mode: "replay", sessionId: SESSION },
    kind: "attached",
    terminal: false,
  });
  const view = reduceSessionAttach(
    attached,
    records(
      { ...at(1, "turn_a"), type: "turn.started" },
      answer(2, "turn_a"),
      { ...at(3, "turn_b"), type: "turn.started" },
      {
        ...at(4, "turn_b"),
        item: {
          approvalId: "approval_memo",
          kind: "approval_request",
          summary: "Run the tests.",
        },
        itemId: "item_approval",
        type: "item.started",
      },
    ),
  );
  const [plain, asking] = conversationOf(view);
  assert.ok(plain && asking);
  const idle = { actions: { busy: false }, agent: "Codex" };
  const busy = { actions: { busy: true }, agent: "Codex" };
  assert.equal(
    sameTurnEntry({ ...idle, turn: plain }, { ...busy, turn: plain }),
    true,
  );
  assert.equal(
    sameTurnEntry({ ...idle, turn: asking }, { ...busy, turn: asking }),
    false,
  );
  assert.equal(
    sameTurnEntry({ ...idle, turn: asking }, { ...idle, turn: asking }),
    true,
  );
});
