import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-12-07T12:00:00.000Z";
const triggerId = `trg_${"a".repeat(32)}`;
const trigger = (state = "armed") => ({
  createdAt: at,
  createdBy: "actor_local_user",
  delivery: "queue",
  expiresAt: "2026-12-08T12:00:00.000Z",
  firesUsed: 0,
  maxFires: 1,
  origin: "person",
  projectId: "project_01",
  sessionId: "session_01",
  source: "session",
  state,
  target: { sessionId: "session_02" },
  topics: ["turn.settled"],
  triggerId,
  updatedAt: at,
});
const receipt = (commandId: string, method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "session-trigger" },
  updatedAt: at,
});
const created = {
  commandId: "command_create",
  delivery: "new",
  method: "trigger.create",
  receipt: receipt("command_create", "trigger.create"),
  trigger: trigger(),
};
const cancelled = {
  commandId: "command_cancel",
  delivery: "new",
  method: "trigger.cancel",
  receipt: receipt("command_cancel", "trigger.cancel"),
  triggers: [trigger("cancelled")],
};
const listed = { items: [trigger()], method: "trigger.list" };
const shown = { fires: [], method: "trigger.show", trigger: trigger() };
const createInput = {
  commandId: "command_create",
  sessionId: "session_01",
  source: "session",
  target: { sessionId: "session_02" },
  topics: ["turn.settled"],
} as const;
const cancelInput = { commandId: "command_cancel", triggerIds: [triggerId] };

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const failsWith =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

void test("trigger SDK maps every operation to its method and back", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(created, seen).createTrigger(createInput, options),
    created,
  );
  assert.deepEqual(
    await clientFor(listed, seen).listTriggers(
      { sessionId: "session_01" },
      options,
    ),
    listed,
  );
  assert.deepEqual(
    await clientFor(shown, seen).showTrigger({ triggerId }, options),
    shown,
  );
  assert.deepEqual(
    await clientFor(cancelled, seen).cancelTriggers(cancelInput, options),
    cancelled,
  );
  assert.deepEqual(
    seen.map((payload) =>
      typeof payload === "object" && payload !== null && "method" in payload
        ? payload.method
        : undefined,
    ),
    ["trigger.create", "trigger.list", "trigger.show", "trigger.cancel"],
  );
});

void test("trigger SDK treats a write echo for another Session or trigger as an unknown outcome", async () => {
  await assert.rejects(
    clientFor(created).createTrigger(
      { ...createInput, sessionId: "session_03" },
      options,
    ),
    failsWith("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(cancelled).cancelTriggers(
      { ...cancelInput, triggerIds: [`trg_${"b".repeat(32)}`] },
      options,
    ),
    failsWith("outcome_unknown"),
  );
});

void test("trigger SDK refuses a read that answers another Session, state or trigger", async () => {
  await assert.rejects(
    clientFor(listed).listTriggers({ sessionId: "session_03" }, options),
    failsWith("invalid_response"),
  );
  await assert.rejects(
    clientFor(listed).listTriggers({ state: "fired" }, options),
    failsWith("invalid_response"),
  );
  await assert.rejects(
    clientFor(shown).showTrigger(
      { triggerId: `trg_${"c".repeat(32)}` },
      options,
    ),
    failsWith("invalid_response"),
  );
});
