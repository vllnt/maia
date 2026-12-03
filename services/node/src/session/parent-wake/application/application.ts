import { createHash } from "node:crypto";

import { Effect, Ref } from "effect";

import { nodeAutomationActorId } from "../../../node-automation/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ObservationCommitSignal } from "../../../storage/journal/index.js";
import {
  sendTurnRequest,
  type TurnRequestServices,
} from "../../turn/application/index.js";
import {
  CHILD_WAKE_BATCH,
  type ChildWakeDatabaseOperations,
  type PendingChildWake,
} from "../storage/index.js";

/** The turn services, and the wake rows the sender reads and settles. */
export type ParentWakeServices = TurnRequestServices & {
  readonly database: ChildWakeDatabaseOperations &
    TurnRequestServices["database"];
};

/** One command per child turn, so a repeated send after a restart finds the turn the first send queued. */
export const parentWakeCommandId = (childTurnId: string): string =>
  `parentwake_${createHash("sha256").update(childTurnId).digest("hex").slice(0, 48)}`;

/**
 * The wake turn's text: the child, its turn and how the turn ended, written
 * by the Node. Nothing the child wrote reaches the parent this way; the
 * parent reads the result itself when it wants it.
 */
export const parentWakeText = (wake: PendingChildWake): string =>
  [
    "[Maia parent wake] A turn of a child Session ended.",
    `Child Session: ${wake.childSessionId}`,
    `Turn: ${wake.childTurnId}`,
    `State: ${wake.state}`,
    `Read the result with: maia session turn show ${wake.childTurnId} --include-content`,
  ].join("\n");

/** Queues one wake on its parent, or finds the turn an earlier send queued. */
const deliver = Effect.fn("ParentWake.deliver")(function* (
  services: ParentWakeServices,
  wake: PendingChildWake,
) {
  const commandId = parentWakeCommandId(wake.childTurnId);
  const queued = yield* services.database.findChildWakeTurn({
    commandId,
    parentSessionId: wake.parentSessionId,
  });
  if (queued !== undefined) return queued;
  const { session } = yield* services.database.showSession(
    wake.parentSessionId,
  );
  if (session.state !== "running") return;
  const sent = yield* sendTurnRequest(
    services,
    {
      method: "turn.send",
      parameters: {
        commandId,
        expectedRevision: session.revision,
        input: { text: parentWakeText(wake), type: "text" },
        sessionId: wake.parentSessionId,
      },
    },
    nodeAutomationActorId("parent-wake", wake.childSessionId),
  );
  return sent.turn.id;
});

/**
 * Delivers one wake: delivered with its parent turn, kept pending while the
 * parent is not running or the queue asks to retry, refused with the code of
 * any other refusal (a paused goal, a hold).
 */
const sendOne = (services: ParentWakeServices, wake: PendingChildWake) =>
  deliver(services, wake).pipe(
    Effect.flatMap((wakeTurnId) =>
      wakeTurnId === undefined
        ? Effect.void
        : services.database.settleChildWake({
            childTurnId: wake.childTurnId,
            wakeTurnId,
          }),
    ),
    Effect.catch((error: NodeRuntimeError) =>
      error.retryable
        ? Effect.void
        : services.database.settleChildWake({
            childTurnId: wake.childTurnId,
            refusalCode: error.code,
          }),
    ),
    Effect.catch((error: NodeRuntimeError) =>
      Effect.logWarning(
        "maia.node.parent_wake_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

/**
 * One pass over a batch of pending wakes, one at a time. `cursor` holds the
 * last row the previous pass handled; this pass starts after it and wraps,
 * so wakes the queue keeps refusing for now never starve the rest. Returns
 * the wakes it listed.
 */
export const sendPendingChildWakes = Effect.fn("ParentWake.sendPending")(
  function* (services: ParentWakeServices, cursor: Ref.Ref<number>) {
    const pending = yield* services.database.listPendingChildWakes(
      yield* Ref.get(cursor),
    );
    const last = pending.at(-1);
    if (last !== undefined) yield* Ref.set(cursor, last.rowId);
    yield* Effect.forEach(pending, (wake) => sendOne(services, wake), {
      discard: true,
    });
    return pending;
  },
);

/**
 * Whether a pass that started after row `from` and ended at row `last`
 * reached row `start` on the wrapping scan: the rows after `from` up to the
 * end, then from the first row, hold `start`.
 */
const reachedStart = (from: number, last: number, start: number): boolean =>
  from < last ? from < start && start <= last : start > from || start <= last;

/**
 * One cycle of passes from the cursor's value at its start: a pass that
 * listed a full batch runs the next at once, until a pass lists fewer or the
 * scan wraps back to that value. So a cycle tries every wake pending at its
 * start at least once (at most twice), in at most one pass per batch of
 * them. A pass that fails ends
 * the cycle.
 */
const sendCycle = (services: ParentWakeServices, cursor: Ref.Ref<number>) =>
  Effect.gen(function* () {
    const start = yield* Ref.get(cursor);
    const pass = Effect.gen(function* () {
      const from = yield* Ref.get(cursor);
      const listed = yield* sendPendingChildWakes(services, cursor);
      const last = listed.at(-1);
      return (
        last !== undefined &&
        listed.length >= CHILD_WAKE_BATCH &&
        !reachedStart(from, last.rowId, start)
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "maia.node.parent_wake_failed",
          new Map<string, unknown>([["code", error.code]]),
        ).pipe(Effect.as(false)),
      ),
    );
    yield* pass.pipe(Effect.repeat({ while: (again) => again }));
  });

/**
 * Sends pending parent wakes for the life of the caller's scope (SELF-3):
 * a cycle at start, which delivers what a stopped Node left pending, then a
 * cycle after each journal commit, which a turn's end always makes. A cycle
 * never waits between its passes; it writes nothing for a wake the queue
 * refuses for now, so it then waits for the next commit, not looping.
 */
export const startParentWakes = (
  services: ParentWakeServices,
  commits: ObservationCommitSignal,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make(0);
    const cycle = Effect.gen(function* () {
      const generation = yield* commits.generation;
      yield* sendCycle(services, cursor);
      yield* commits.awaitAfter(generation);
    });
    return yield* Effect.forever(cycle);
  });
