import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-01T00:00:00.000Z";
const later = "2026-10-01T00:05:00.000Z";
const holdId = `hold_${"a".repeat(32)}`;
const targets = [
  { id: "project_01", kind: "project" },
  { id: "connection_01", kind: "connection" },
] as const;
const hold = {
  createdAt: at,
  id: holdId,
  reason: "Credential leak suspected",
  revision: "1",
  running: "stop",
  schemaVersion: "maia.hold/v1",
  state: "active",
  targets,
  updatedAt: at,
} as const;
const place = {
  commandId: "command_hold_01",
  reason: hold.reason,
  running: "stop",
  targets,
} as const;
const release = {
  commandId: "command_hold_release_01",
  expectedRevision: "1",
  holdId,
} as const;
const confirmation = {
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-10-01T00:00:30.000Z",
  issuedAt: at,
};
const placePreview = {
  ...place,
  ...issued,
  holdId,
  method: "hold.place.preview",
  sessions: [
    {
      connectionId: "connection_01",
      projectId: "project_01",
      sessionId: "session_01",
      state: "running",
    },
  ],
};
const releasePreview = {
  ...release,
  ...issued,
  method: "hold.release.preview",
  targets,
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: place.commandId,
  createdAt: at,
  eventCursor: "7",
  method: "hold.place.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: holdId, type: "hold" },
  updatedAt: at,
};
const placed = {
  actorId: issued.actorId,
  commandId: place.commandId,
  delivery: "new",
  hold,
  inputDigest: confirmation.inputDigest,
  method: "hold.place.confirm",
  receipt,
  stoppedSessionIds: ["session_01"],
};
const released = {
  actorId: issued.actorId,
  commandId: release.commandId,
  delivery: "new",
  expectedRevision: "1",
  hold: { ...hold, revision: "2", state: "released", updatedAt: later },
  inputDigest: confirmation.inputDigest,
  method: "hold.release.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    commandId: release.commandId,
    createdAt: later,
    method: "hold.release.confirm",
    updatedAt: later,
  },
};
const list = { items: [hold], method: "hold.list", nextCursor: "cursor_01" };

const clientFor = (
  result: unknown,
  capture?: (payload: unknown, signal: AbortSignal | undefined) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });
const invalidResponse = (error: unknown) =>
  error instanceof MaiaClientError &&
  error.code === "invalid_response" &&
  !error.message.includes(confirmation.proof);
/** A confirmation whose answer does not verify may have committed. */
const unverifiedConfirmation = (error: unknown) =>
  error instanceof MaiaClientError &&
  error.code === "outcome_unknown" &&
  !error.message.includes(confirmation.proof);

void test("hold SDK maps all five methods losslessly with cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const signal = new AbortController().signal;
      const options = { messageId: "request_01", signal };
      type Client = ReturnType<typeof clientFor>;
      const calls = [
        {
          invoke: (client: Client) =>
            client.listHolds({ limit: 10, state: "active" }, options),
          method: "hold.list",
          parameters: { limit: 10, state: "active" },
          result: list,
        },
        {
          invoke: (client: Client) => client.previewHoldPlace(place, options),
          method: "hold.place.preview",
          parameters: place,
          result: placePreview,
        },
        {
          invoke: (client: Client) =>
            client.confirmHoldPlace({ ...place, ...confirmation }, options),
          method: "hold.place.confirm",
          parameters: { ...place, ...confirmation },
          result: placed,
        },
        {
          invoke: (client: Client) =>
            client.previewHoldRelease(release, options),
          method: "hold.release.preview",
          parameters: release,
          result: releasePreview,
        },
        {
          invoke: (client: Client) =>
            client.confirmHoldRelease({ ...release, ...confirmation }, options),
          method: "hold.release.confirm",
          parameters: { ...release, ...confirmation },
          result: released,
        },
      ];
      yield* Effect.forEach(calls, (entry) =>
        Effect.gen(function* () {
          const client = clientFor(entry.result, (payload, actualSignal) => {
            assert.deepEqual(payload, {
              method: entry.method,
              parameters: entry.parameters,
            });
            assert.equal(actualSignal, signal);
          });
          const result = yield* Effect.promise<unknown>(() =>
            entry.invoke(client),
          );
          assert.deepEqual(result, entry.result);
        }),
      );
    }),
  ));

void test("hold SDK accepts targets in any order but rejects a changed binding", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const reordered = yield* Effect.promise(() =>
        clientFor({
          ...placePreview,
          targets: [targets[1], targets[0]],
        }).previewHoldPlace(place, { messageId: "request_01" }),
      );
      assert.equal(reordered.holdId, holdId);
      yield* Effect.forEach(
        [
          { targets: [targets[0]] },
          { running: "keep" },
          { reason: "Other" },
          { commandId: "other" },
        ],
        (patch) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({ ...placePreview, ...patch }).previewHoldPlace(place, {
                messageId: "request_01",
              }),
              invalidResponse,
            ),
          ),
      );
      yield* Effect.forEach(
        [
          { holdId: `hold_${"c".repeat(32)}` },
          { expectedRevision: "2" },
          { commandId: "other" },
        ],
        (patch) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({ ...releasePreview, ...patch }).previewHoldRelease(
                release,
                { messageId: "request_01" },
              ),
              invalidResponse,
            ),
          ),
      );
    }),
  ));

void test("hold SDK reports a mismatched confirmation as outcome unknown and rejects a wrong page", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [
          { ...placed, inputDigest: `sha256:${"c".repeat(64)}` },
          { ...placed, hold: { ...hold, reason: "Other" } },
          {
            ...placed,
            commandId: "other",
            receipt: { ...receipt, commandId: "other" },
          },
          {
            ...placed,
            hold: { ...hold, running: "keep" },
            stoppedSessionIds: [],
          },
        ],
        (result) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor(result).confirmHoldPlace(
                { ...place, ...confirmation },
                { messageId: "request_01" },
              ),
              unverifiedConfirmation,
            ),
          ),
      );
      const otherHold = `hold_${"d".repeat(32)}`;
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor({
            ...released,
            hold: { ...released.hold, id: otherHold },
            receipt: {
              ...released.receipt,
              target: { id: otherHold, type: "hold" },
            },
          }).confirmHoldRelease(
            { ...release, ...confirmation },
            { messageId: "request_01" },
          ),
          unverifiedConfirmation,
        ),
      );
      yield* Effect.promise(() =>
        assert.rejects(
          clientFor(list).listHolds(
            { limit: 1, state: "released" },
            { messageId: "request_01" },
          ),
          invalidResponse,
        ),
      );
    }),
  ));

void test("hold SDK validates input before transport and reports a failed confirmation as outcome unknown", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const client = clientFor(placed, () => {
        calls += 1;
      });
      yield* Effect.promise(() =>
        assert.rejects(
          client.confirmHoldPlace(
            { ...place, ...confirmation, proof: "bad" },
            { messageId: "request_01" },
          ),
        ),
      );
      assert.equal(calls, 0);
      const duplicate = { ...placed, delivery: "duplicate" };
      const result = yield* Effect.promise(() =>
        clientFor(duplicate).confirmHoldPlace(
          { ...place, ...confirmation },
          { messageId: "request_02" },
        ),
      );
      assert.deepEqual(result, duplicate);
      const failing = createLocalNodeClient({
        request: () => Promise.reject(new Error("connection reset")),
      });
      yield* Effect.promise(() =>
        assert.rejects(
          failing.confirmHoldRelease(
            { ...release, ...confirmation },
            { messageId: "request_03" },
          ),
          (error: unknown) =>
            error instanceof MaiaClientError &&
            error.code === "outcome_unknown",
        ),
      );
    }),
  ));
