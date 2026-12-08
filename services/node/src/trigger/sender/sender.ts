import {
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Duration, Effect, Ref, Schedule } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type PendingTriggerWake,
  triggerWakeCommandId,
  type TriggerWakeOutcome,
} from "./storage.js";

/** How often the Node delivers the wakes of fired triggers. */
export const TRIGGER_WAKE_EVERY: Duration.Duration = Duration.seconds(5);
/** The most batches one pass sends. */
export const TRIGGER_WAKES_PER_PASS = 16;

/** Sends one batch as a turn on its Session and returns the turn, under the command the Session's revision names. */
export type TriggerWakeSend = (wake: {
  readonly commandIdAt: (revision: string) => string;
  readonly delivery: "now" | "queue";
  /** Whether the send may resume a stopped Session: a person's trigger may, a Session's own may not. */
  readonly resume: boolean;
  readonly sessionId: string;
  readonly text: string;
  readonly triggerId: string;
}) => Effect.Effect<string, NodeRuntimeError>;

/** The wake rows the sender reads and settles. */
export type TriggerWakeStore = {
  /** The batch as it stands now, with the fires that still wait and their text; none once every fire settled, by a cancel or otherwise. */
  readonly currentTriggerWake: (
    wake: PendingTriggerWake,
  ) => Effect.Effect<PendingTriggerWake | undefined, NodeRuntimeError>;
  /** Finds the turn an earlier send of the batch reached, if any. */
  readonly findTriggerWakeTurn: (
    wake: PendingTriggerWake,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** Revives unread wakes, names new batches, and lists every batch in flight, oldest first. */
  readonly nextTriggerWakes: () => Effect.Effect<
    readonly PendingTriggerWake[],
    NodeRuntimeError
  >;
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
 * new goal. Any other refusal waits for the next pass, so a wake is never
 * lost to a passing state.
 */
const FINAL_REFUSALS: ReadonlySet<string> = new Set([
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  SESSION_RESUME_REFUSED_ERROR_CODES.archived,
  SESSION_ROLE_DENIED_ERROR_CODE,
]);

const logged =
  (event: string) =>
  (error: NodeRuntimeError): Effect.Effect<void> =>
    Effect.logWarning(
      `maia.node.${event}`,
      new Map<string, unknown>([["code", error.code]]),
    );

/** Sends the batch as it stands now, re-read at once before the send, so a cancel earlier in the pass leaves its fires out; nothing when none still waits. */
const sendCurrent = (input: TriggerSenderInput, wake: PendingTriggerWake) =>
  Effect.gen(function* () {
    const current = yield* input.store.currentTriggerWake(wake);
    if (current === undefined) return;
    return yield* input.send({
      commandIdAt: (revision) =>
        triggerWakeCommandId(current.batchKey, revision),
      delivery: current.delivery,
      resume: current.resume,
      sessionId: current.sessionId,
      text: current.text,
      triggerId: current.triggerId,
    });
  });

/**
 * Delivers one batch: finds the turn an earlier send reached, or sends one,
 * then settles the batch with it. A refusal no retry changes settles it
 * refused; any other failure leaves it pending for the next pass.
 */
const deliverWake = (input: TriggerSenderInput, wake: PendingTriggerWake) =>
  Effect.gen(function* () {
    const wakeTurnId =
      (yield* input.store.findTriggerWakeTurn(wake)) ??
      (yield* sendCurrent(input, wake));
    if (wakeTurnId !== undefined)
      yield* input.store.settleTriggerWake(wake, { wakeTurnId });
  }).pipe(
    Effect.catch((error) =>
      FINAL_REFUSALS.has(error.code)
        ? input.store
            .settleTriggerWake(wake, { refusalCode: error.code })
            .pipe(Effect.andThen(logged("trigger_wake_refused")(error)))
        : logged("trigger_wake_deferred")(error),
    ),
    Effect.catch(logged("trigger_wake_failed")),
    Effect.catchDefect(() =>
      Effect.logWarning("maia.node.trigger_wake_defect"),
    ),
  );

/** The batches of the Sessions after `cursor` first, then the rest, so no Session waits behind the others for long. */
const fromCursor = (
  wakes: readonly PendingTriggerWake[],
  cursor: string,
): readonly PendingTriggerWake[] => [
  ...wakes.filter(({ sessionId }) => sessionId > cursor),
  ...wakes.filter(({ sessionId }) => sessionId <= cursor),
];

/**
 * One pass: at most `TRIGGER_WAKES_PER_PASS` batches, one per Session,
 * starting after the last Session the previous pass served.
 */
export const deliverTriggerWakes = (
  input: TriggerSenderInput,
  cursor: Ref.Ref<string>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const wakes = yield* input.store.nextTriggerWakes();
    const turn = fromCursor(
      wakes.toSorted((left, right) =>
        left.sessionId < right.sessionId ? -1 : 1,
      ),
      yield* Ref.get(cursor),
    ).slice(0, TRIGGER_WAKES_PER_PASS);
    yield* Effect.forEach(turn, (wake) => deliverWake(input, wake), {
      discard: true,
    });
    const last = turn.at(-1);
    if (last !== undefined) yield* Ref.set(cursor, last.sessionId);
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
