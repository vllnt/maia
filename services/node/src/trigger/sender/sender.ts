import {
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Duration, Effect, Ref, Schedule } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type PendingTriggerWake,
  TRIGGER_WAKE_UNKNOWN_CODE,
  type TriggerWakeOutcome,
} from "./storage.js";

/** How often the Node delivers the wakes of fired triggers. */
export const TRIGGER_WAKE_EVERY: Duration.Duration = Duration.seconds(5);
/** The most batches one pass sends. */
export const TRIGGER_WAKES_PER_PASS = 16;

/** Sends one claimed batch as a turn on its Session under the batch's command and revision, and returns the turn. */
export type TriggerWakeSend = (
  wake: PendingTriggerWake,
) => Effect.Effect<string, NodeRuntimeError>;

/** The wake rows the sender reads, claims and settles. */
export type TriggerWakeStore = {
  /** Claims the Session's next batch right before its send; none when no fire waits for one. */
  readonly claimTriggerWake: (
    sessionId: string,
  ) => Effect.Effect<PendingTriggerWake | undefined, NodeRuntimeError>;
  /** Finds the turn an earlier send of the batch reached, if any. */
  readonly findTriggerWakeTurn: (
    wake: PendingTriggerWake,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** The Sessions with a wake to send, those after `after` first, at most `limit`. */
  readonly listTriggerWakeSessions: (input: {
    readonly after: string;
    readonly limit: number;
  }) => Effect.Effect<readonly string[], NodeRuntimeError>;
  /** Gives a batch the Node refused outright back to the fires that wait. */
  readonly releaseTriggerWake: (
    wake: PendingTriggerWake,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly settleTriggerWake: (
    wake: PendingTriggerWake,
    outcome: TriggerWakeOutcome,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type TriggerSenderInput = {
  readonly send: TriggerWakeSend;
  readonly store: TriggerWakeStore;
};

/**
 * The refusals no later pass changes: a host-authority Session takes a
 * person's prompts alone, an archived Session never runs again, and a
 * Session whose goal spent its budget stays stopped until a person sets a
 * new goal.
 */
const FINAL_REFUSALS: ReadonlySet<string> = new Set([
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES.archived,
  SESSION_ROLE_DENIED_ERROR_CODE,
]);

/**
 * The failures after which the send may have reached the Session: a write
 * that failed, which may be the receipt after a native steer, and an
 * outcome the executor could not know. Every other failure is a refusal the
 * Node gave before it handed anything over.
 */
const mayHaveReached = (code: string): boolean =>
  code === "outcome_unknown" ||
  code === "internal_error" ||
  (code.startsWith("storage_") && code !== "storage_conflict");

const logged =
  (event: string) =>
  (error: NodeRuntimeError): Effect.Effect<void> =>
    Effect.logWarning(
      `maia.node.${event}`,
      new Map<string, unknown>([["code", error.code]]),
    );

/**
 * The turn that carries a batch. A batch an earlier send left uncertain
 * goes again under its own command, so the turn path replays its receipt
 * and finishes an interrupt it still owes; a queued turn it already made
 * settles it at once. An uncertain steer with no receipt and no turn may
 * have reached the running turn, so the Node sends it no second time and
 * returns none.
 */
const sendOrRecover = (input: TriggerSenderInput, wake: PendingTriggerWake) =>
  Effect.gen(function* () {
    if (!wake.uncertain) return yield* input.send(wake);
    const found = yield* input.store.findTriggerWakeTurn(wake);
    if (found === undefined && wake.delivery === "now") return;
    if (found !== undefined && wake.delivery === "queue") return found;
    return yield* input.send(wake);
  });

/**
 * Releases a batch whose send left nothing behind. A send that queued its
 * turn and then met a refusal, as an interrupt a moved revision refuses,
 * keeps its claim, so the retry replays that turn and queues no second.
 */
const releaseUnsent = (input: TriggerSenderInput, wake: PendingTriggerWake) =>
  input.store
    .findTriggerWakeTurn(wake)
    .pipe(
      Effect.flatMap((found) =>
        found === undefined
          ? input.store.releaseTriggerWake(wake)
          : Effect.void,
      ),
    );

/** What a failed send leaves: a final refusal settles the batch, an uncertain one keeps its claim, any other releases it unless it left a turn. */
const afterFailure =
  (input: TriggerSenderInput, wake: PendingTriggerWake) =>
  (error: NodeRuntimeError): Effect.Effect<void, NodeRuntimeError> => {
    if (FINAL_REFUSALS.has(error.code))
      return input.store
        .settleTriggerWake(wake, { refusalCode: error.code })
        .pipe(Effect.andThen(logged("trigger_wake_refused")(error)));
    const kept = mayHaveReached(error.code)
      ? Effect.void
      : releaseUnsent(input, wake);
    return kept.pipe(Effect.andThen(logged("trigger_wake_deferred")(error)));
  };

/** Delivers one claimed batch and settles it with the turn that carries it. */
const deliverWake = (input: TriggerSenderInput, wake: PendingTriggerWake) =>
  sendOrRecover(input, wake).pipe(
    Effect.flatMap((wakeTurnId) =>
      input.store.settleTriggerWake(
        wake,
        wakeTurnId === undefined
          ? { refusalCode: TRIGGER_WAKE_UNKNOWN_CODE }
          : { wakeTurnId },
      ),
    ),
    Effect.catch(afterFailure(input, wake)),
  );

/** Claims the Session's batch and delivers it. */
const deliverSession = (input: TriggerSenderInput, sessionId: string) =>
  input.store.claimTriggerWake(sessionId).pipe(
    Effect.flatMap((wake) =>
      wake === undefined ? Effect.void : deliverWake(input, wake),
    ),
    Effect.catch(logged("trigger_wake_failed")),
    Effect.catchDefect(() =>
      Effect.logWarning("maia.node.trigger_wake_defect"),
    ),
  );

/**
 * One pass: at most `TRIGGER_WAKES_PER_PASS` batches, one per Session,
 * starting after the last Session the previous pass served.
 */
export const deliverTriggerWakes = (
  input: TriggerSenderInput,
  cursor: Ref.Ref<string>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const sessions = yield* input.store.listTriggerWakeSessions({
      after: yield* Ref.get(cursor),
      limit: TRIGGER_WAKES_PER_PASS,
    });
    yield* Effect.forEach(
      sessions,
      (sessionId) => deliverSession(input, sessionId),
      { discard: true },
    );
    const last = sessions.at(-1);
    if (last !== undefined) yield* Ref.set(cursor, last);
  }).pipe(Effect.catch(logged("trigger_wake_list_failed")));

/**
 * Delivers the wakes of fired triggers for the life of the caller's scope:
 * a pass at once, so a Node that was down delivers what fired meanwhile,
 * then one every `TRIGGER_WAKE_EVERY`.
 */
export const startTriggerWakes = (input: TriggerSenderInput) =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make("");
    yield* Effect.forkScoped(
      deliverTriggerWakes(input, cursor).pipe(
        Effect.repeat(Schedule.spaced(TRIGGER_WAKE_EVERY)),
      ),
    );
  });
