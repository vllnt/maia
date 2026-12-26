import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makeGoalDatabaseOperations } from "../../goal/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { findPersistedCommand } from "../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { makeReadySession } from "../../testing/seeds/index.js";
import { makePreviewProofs } from "../preview-proof/index.js";
import {
  readSession,
  sessionRuntimeProfile,
  showSession,
} from "../storage/index.js";
import type { TurnRequestServices } from "../turn/application/index.js";
import {
  checkTurnSend,
  claimNextQueuedTurn,
  markTurnRunning,
  readTurnQueue,
  sendTurn,
  showTurn,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  MESSAGE_NOTICE_TEXT,
  messageWakeActorId,
  queueMessageNotice,
  queueSelfWake,
  selfWakeActorId,
  selfWakeCommandId,
} from "./index.js";

const AT = "2026-08-10T08:00:10.000Z";

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "The test took an unexpected path."),
  );

const read = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(error, "storage_failed", "The read failed."),
    try: operation,
  });

/** The Node's turn path over one real database, as the Node composes it. */
const servicesFor = (database: DatabaseSync): TurnRequestServices => ({
  database: {
    acknowledgeTurnInterrupt: unexpected,
    cancelTurn: unexpected,
    checkTurnSend: (parameters) =>
      read(() => {
        checkTurnSend(database, { parameters }, AT);
      }),
    claimPreparedTurnInterrupt: unexpected,
    commit: unexpected,
    editTurn: unexpected,
    fenceTurnInterruptUnknown: unexpected,
    findCommand: (input) => read(() => findPersistedCommand(database, input)),
    prepareTurnInterrupt: unexpected,
    previewProofs: makePreviewProofs(),
    promoteTurn: unexpected,
    readSessionIdentity: (sessionId) =>
      read(() => sessionRuntimeProfile(readSession(database, sessionId))),
    readTurnInterrupt: unexpected,
    readTurnQueue: (sessionId) =>
      read(() => readTurnQueue(database, sessionId)),
    sendTurn: (input) => read(() => sendTurn(database, input, AT)),
    settleTurnInterrupt: unexpected,
    showSession: (sessionId) => read(() => showSession(database, sessionId)),
    showTurn: (turnId) => read(() => showTurn(database, turnId)),
    spendGoalBudget: makeGoalDatabaseOperations({
      database,
      previewProofs: makePreviewProofs(),
      semaphore: Semaphore.makeUnsafe(1),
    }).spendGoalBudget,
  },
  pi: { interruptRunningTurn: unexpected, wakeSession: () => Effect.void },
});

const WAKE = {
  adopted: false,
  key: "codex:turn_native:exec_1",
  text: "[Maia background wake]\nExit code: 0",
} as const;

describe("a Session's own wake", () => {
  it.effect(
    "queues a turn through turn.send as the Node acting for that Session",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const sessionId = makeReadySession(database);
        const queue = queueSelfWake(servicesFor(database), sessionId);
        const { revision } = readSession(database, sessionId);
        const first = yield* queue(WAKE);
        expect(first?.input).toEqual({ text: WAKE.text, type: "text" });
        expect(first?.state).toBe("queued");
        const commandId = selfWakeCommandId(sessionId, WAKE.key);
        const receipt = findPersistedCommand(database, {
          actorId: selfWakeActorId(sessionId),
          commandId,
          method: "turn.send",
          requestDigest: turnSendRequestDigest({
            commandId,
            expectedRevision: revision,
            input: { text: WAKE.text, type: "text" },
            sessionId,
          }),
        });
        expect(receipt?.actorId).toBe(
          `actor_node-automation_self-wake_${sessionId}`,
        );
        expect(readTurnQueue(database, sessionId).queue).toHaveLength(1);
      }),
  );

  it.effect("keys each wake by its Session and its event", () =>
    Effect.sync(() => {
      expect(selfWakeCommandId("session_a", "k")).toMatch(
        /^selfwake_[0-9a-f]{48}$/u,
      );
      expect(selfWakeCommandId("session_a", "k")).not.toBe(
        selfWakeCommandId("session_b", "k"),
      );
      expect(selfWakeCommandId("session_a", "k")).not.toBe(
        selfWakeCommandId("session_a", "l"),
      );
    }),
  );
});

describe("a message's notice to its recipient", () => {
  it.effect(
    "queues one notice as the Node acting for the recipient, and no second while it waits",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const recipient = makeReadySession(database);
        const services = servicesFor(database);
        const first = yield* queueMessageNotice(
          services,
          recipient,
          "message_1",
        );
        expect(first?.input).toEqual({
          text: MESSAGE_NOTICE_TEXT,
          type: "text",
        });
        const second = yield* queueMessageNotice(
          services,
          recipient,
          "message_2",
        );
        expect(second).toBeUndefined();
        expect(readTurnQueue(database, recipient).queue).toHaveLength(1);
        const commandId = selfWakeCommandId(recipient, "message:message_1");
        const receipt = findPersistedCommand(database, {
          actorId: messageWakeActorId(recipient),
          commandId,
          method: "turn.send",
          requestDigest: turnSendRequestDigest({
            commandId,
            expectedRevision: "3",
            input: { text: MESSAGE_NOTICE_TEXT, type: "text" },
            sessionId: recipient,
          }),
        });
        expect(receipt?.actorId).toBe(
          `actor_node-automation_message-wake_${recipient}`,
        );
      }),
  );

  it.effect("queues a new notice once the last one left the queue", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const recipient = makeReadySession(database);
      const services = servicesFor(database);
      const first = yield* queueMessageNotice(services, recipient, "message_1");
      claimNextQueuedTurn(database, recipient, AT);
      markTurnRunning(
        database,
        { runtimeTurnId: "runtime_turn_notice", turnId: first?.id ?? "" },
        AT,
      );
      const next = yield* queueMessageNotice(services, recipient, "message_2");
      expect(next?.state).toBe("queued");
      expect(next?.id).not.toBe(first?.id);
    }),
  );

  it.effect("keeps the notice short enough to show whole in the queue", () =>
    Effect.sync(() => {
      expect(
        new TextEncoder().encode(MESSAGE_NOTICE_TEXT).byteLength,
      ).toBeLessThanOrEqual(160);
    }),
  );
});
