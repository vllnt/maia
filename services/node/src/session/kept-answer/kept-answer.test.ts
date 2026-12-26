import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Fiber, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makeApprovalService } from "../../approval/index.js";
import type { WorkerApprovalAsk } from "../../harness/conversation/index.js";
import { nodeAutomationActorId } from "../../node-automation/index.js";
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
import {
  checkTurnSend,
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  markTurnRunning,
  readTurnQueue,
  sendTurn,
  showTurn,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  deliverKeptAnswers,
  keptAnswerCommandId,
  type KeptAnswerServices,
  keptAnswerText,
  startKeptAnswers,
} from "./kept-answer.js";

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

/** The Node's turn path over one real database, with the approvals the restarted Node holds. */
const servicesFor = (
  database: DatabaseSync,
  approvals: ReturnType<typeof makeApprovalService>,
): KeptAnswerServices => ({
  database: {
    acknowledgeTurnInterrupt: unexpected,
    approvals,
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
  },
  pi: { interruptRunningTurn: unexpected, wakeSession: () => Effect.void },
});

let commands = 0;

/** A person's turn on the Session: queued, or taken up and running. */
const personTurn = (
  database: DatabaseSync,
  sessionId: string,
  running: boolean,
): string => {
  commands += 1;
  const parameters = {
    commandId: `command_person_${String(commands)}`,
    expectedRevision: readSession(database, sessionId).revision,
    input: { text: "Go on with the parser.", type: "text" },
    sessionId,
  } as const;
  const { turn } = sendTurn(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    AT,
  );
  if (running) {
    claimNextQueuedTurn(database, sessionId, AT);
    markTurnRunning(
      database,
      { runtimeTurnId: `runtime_${String(commands)}`, turnId: turn.id },
      AT,
    );
  }
  return turn.id;
};

const questionOf = (sessionId: string, turnId: string): WorkerApprovalAsk => ({
  executor: "codex-cli",
  forSessionOffered: false,
  kind: "question",
  options: [
    { label: "Postgres", optionId: "option_1" },
    { label: "SQLite", optionId: "option_2" },
  ],
  reason: undefined,
  sessionId,
  summary: "Database\nWhich one?",
  turnId,
  workspaceId: "workspace_01",
});

/**
 * A Session whose running turn asked a question when a Node stop cut it, the
 * Node that starts next, the kept question, and the answer a person gave
 * after that start, with no worker asking again.
 */
const answeredAfterRestart = (
  options: { readonly answered?: boolean; readonly host?: boolean } = {},
) =>
  Effect.gen(function* () {
    const database = makeSessionTestDatabase();
    const sessionId = makeReadySession(database);
    if (options.host === true) {
      // A person alone creates a host-authority Session; the test marks the ready one so.
      database.exec("DROP TRIGGER sessions_host_authority_immutable");
      database.exec("UPDATE sessions SET host_authority = 1");
    }
    const cutTurnId = personTurn(database, sessionId, true);
    const stopped = makeApprovalService({
      database,
      semaphore: yield* Semaphore.make(1),
      stopping: Effect.succeed(true),
    });
    const asked = yield* Effect.forkChild(
      stopped.ask(questionOf(sessionId, cutTurnId)),
    );
    const kept = yield* Effect.gen(function* () {
      yield* Effect.yieldNow;
      const [first] = (yield* stopped.list({ limit: 10 })).items;
      if (first === undefined) return yield* Effect.fail("not yet");
      return first;
    }).pipe(Effect.eventually);
    yield* Fiber.interrupt(asked);
    failTurn(
      database,
      {
        reason: "runtime_exited",
        state: "outcome-unknown",
        turnId: cutTurnId,
      },
      AT,
    );
    const approvals = makeApprovalService({
      database,
      semaphore: yield* Semaphore.make(1),
    });
    yield* approvals.reconcileAtStart(new Set([cutTurnId]));
    const answer = approvals.respond("actor_local_user", {
      answer: "SQLite",
      approvalId: kept.approvalId,
      commandId: "command_answer_kept",
      decision: "answer",
      requestDigest: kept.requestDigest,
    });
    if (options.answered !== false) yield* answer;
    return {
      answer,
      approvals,
      database,
      kept,
      services: servicesFor(database, approvals),
      sessionId,
    };
  });

/** The Session's turns that wait, in the order the runtime takes them up. */
const queued = (database: DatabaseSync, sessionId: string) =>
  readTurnQueue(database, sessionId).queue.map(({ id }) => id);

const commandOf = (database: DatabaseSync, turnId: string) =>
  database
    .prepare(
      `SELECT turn.command_id AS commandId, receipt.actor_id AS actorId,
        turn.input_text AS text
      FROM session_turns AS turn
      JOIN command_receipts AS receipt ON receipt.command_id = turn.command_id
      WHERE turn.turn_id = ?`,
    )
    .get(turnId);

describe("an answer to a question a Node stop cut off", () => {
  it.effect(
    "goes to the Session as a turn, once, when the worker did not ask again",
    () =>
      Effect.gen(function* () {
        const { approvals, database, kept, services, sessionId } =
          yield* answeredAfterRestart();

        yield* deliverKeptAnswers(services);

        const [answer] = queued(database, sessionId);
        expect(commandOf(database, answer ?? "")).toEqual({
          actorId: nodeAutomationActorId("kept-answer", kept.approvalId),
          commandId: keptAnswerCommandId(kept.approvalId),
          text: keptAnswerText({
            ...kept,
            resolution: { ...kept.resolution, answer: "SQLite" },
          } as typeof kept),
        });
        expect(yield* approvals.heldAnswers).toEqual([]);

        yield* deliverKeptAnswers(services);
        expect(queued(database, sessionId)).toEqual([answer]);
      }),
  );

  it.effect(
    "waits while a turn waits or runs, whose worker may still ask again",
    () =>
      Effect.gen(function* () {
        const { approvals, database, services, sessionId } =
          yield* answeredAfterRestart();
        const waiting = personTurn(database, sessionId, false);

        yield* deliverKeptAnswers(services);
        expect(queued(database, sessionId)).toEqual([waiting]);

        claimNextQueuedTurn(database, sessionId, AT);
        markTurnRunning(
          database,
          { runtimeTurnId: "runtime_waiting", turnId: waiting },
          AT,
        );
        yield* deliverKeptAnswers(services);
        expect(queued(database, sessionId)).toEqual([]);
        expect(yield* approvals.heldAnswers).toHaveLength(1);

        completeTurn(database, { responseText: "Done.", turnId: waiting }, AT);
        yield* deliverKeptAnswers(services);
        expect(queued(database, sessionId)).toHaveLength(1);
        expect(yield* approvals.heldAnswers).toEqual([]);
      }),
  );

  it.effect("waits while the Session is not running", () =>
    Effect.gen(function* () {
      const { approvals, database, services, sessionId } =
        yield* answeredAfterRestart();
      database
        .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
        .run(sessionId);

      yield* deliverKeptAnswers(services);
      expect(queued(database, sessionId)).toEqual([]);
      expect(yield* approvals.heldAnswers).toHaveLength(1);
    }),
  );

  it.effect("keeps an answer the queue refuses, for a later pass", () =>
    Effect.gen(function* () {
      const { approvals, database, services, sessionId } =
        yield* answeredAfterRestart();
      const refusing: KeptAnswerServices = {
        ...services,
        database: {
          ...services.database,
          sendTurn: () =>
            Effect.fail(
              makeNodeRuntimeError("internal_error", "The queue refused."),
            ),
        },
      };

      yield* deliverKeptAnswers(refusing);
      expect(yield* approvals.heldAnswers).toHaveLength(1);

      yield* deliverKeptAnswers(services);
      expect(queued(database, sessionId)).toHaveLength(1);
      expect(yield* approvals.heldAnswers).toEqual([]);
    }),
  );

  it.effect("reaches a host-authority Session through its prompt check", () =>
    Effect.gen(function* () {
      const { approvals, database, kept, services, sessionId } =
        yield* answeredAfterRestart({ host: true });

      yield* deliverKeptAnswers(services);

      const [first] = queued(database, sessionId);
      expect(commandOf(database, first ?? "")).toMatchObject({
        actorId: nodeAutomationActorId("kept-answer", kept.approvalId),
      });
      expect(yield* approvals.heldAnswers).toEqual([]);
    }),
  );

  it.effect(
    "reaches the Session through the running loop once the approvals hold it, with no commit to wake the loop",
    () =>
      Effect.gen(function* () {
        const { answer, database, services, sessionId } =
          yield* answeredAfterRestart({ answered: false });
        const quiet = {
          awaitAfter: () => Effect.never,
          generation: Effect.succeed(0),
        };
        const loop = yield* Effect.forkChild(startKeptAnswers(services, quiet));
        yield* Effect.yieldNow;
        expect(queued(database, sessionId)).toEqual([]);

        yield* answer;
        yield* Effect.gen(function* () {
          yield* Effect.yieldNow;
          if (queued(database, sessionId).length === 0)
            return yield* Effect.fail("not yet");
        }).pipe(Effect.eventually);
        expect(queued(database, sessionId)).toHaveLength(1);
        yield* Fiber.interrupt(loop);
      }),
  );
});
