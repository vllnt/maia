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
  type ChildWake,
  type ChildWakeDatabaseOperations,
  type PendingChildWakeBatch,
} from "../storage/index.js";

/** The turn services, and the wake rows the sender reads and settles. */
export type ParentWakeServices = TurnRequestServices & {
  readonly database: ChildWakeDatabaseOperations &
    TurnRequestServices["database"];
};

/** One command per wake batch, so a repeated send after a restart finds the turn the first send queued. */
export const parentWakeCommandId = (batchKey: string): string =>
  `parentwake_${createHash("sha256").update(batchKey).digest("hex").slice(0, 48)}`;

/** The lines that name one event: the tools first, the CLI command second. */
const wakeLines = (wake: ChildWake): readonly string[] => {
  const child = `Child Session: ${wake.childSessionId}`;
  if (wake.reason === "turn")
    return [
      "A turn of a child Session ended.",
      child,
      `Turn: ${wake.childTurnId}`,
      `State: ${wake.state}`,
      `Read the result with turn_show, or: maia session turn show ${wake.childTurnId} --include-content`,
    ];
  const show = `maia session approval show ${wake.approvalId}`;
  return wake.reason === "question"
    ? [
        "A child Session asks a question.",
        child,
        `Question: ${wake.approvalId}`,
        `Read it with approval_show and answer it with approval_respond, or: ${show}, then maia session approval answer ${wake.approvalId} --text <answer>`,
      ]
    : [
        "A child Session waits on an approval. A person decides it; you cannot approve it.",
        child,
        `Approval: ${wake.approvalId}`,
        `Read it with approval_show, or: ${show}`,
      ];
};

/**
 * The wake turn's text: each event the batch names, written by the Node.
 * Nothing a child wrote reaches the parent this way, not even a question's
 * text; the parent reads what it needs itself. A child's later events while
 * this wake waits are not repeated, so the text says to read each child's
 * current state.
 */
export const parentWakeText = (wakes: readonly ChildWake[]): string =>
  [
    "[Maia parent wake]",
    ...wakes.map((wake) => wakeLines(wake).join("\n")),
    "Later events of these children are not sent while this wake waits, and a child past the 4 waiting wakes is not named: list all your children with session_list and read what each one waits on with approval_list, or: maia session list --parent <your-session-id>, then maia session approval list --session <child-session-id>",
  ].join("\n\n");

/** Queues one batch's turn on its parent, or finds the turn an earlier send queued. */
const deliver = Effect.fn("ParentWake.deliver")(function* (
  services: ParentWakeServices,
  wake: PendingChildWakeBatch,
) {
  const commandId = parentWakeCommandId(wake.batchKey);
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
        input: { text: parentWakeText(wake.wakes), type: "text" },
        sessionId: wake.parentSessionId,
      },
    },
    nodeAutomationActorId("parent-wake", wake.wakes[0]?.childSessionId ?? ""),
  );
  return sent.turn.id;
});

/**
 * Delivers one batch: delivered with its parent turn, kept pending while the
 * parent is not running or the queue asks to retry, refused with the code of
 * any other refusal (a paused goal, a hold).
 */
const sendOne = (services: ParentWakeServices, wake: PendingChildWakeBatch) =>
  deliver(services, wake).pipe(
    Effect.flatMap((wakeTurnId) =>
      wakeTurnId === undefined
        ? Effect.void
        : services.database.settleChildWake({
            batchKey: wake.batchKey,
            wakeTurnId,
          }),
    ),
    Effect.catch((error: NodeRuntimeError) =>
      error.retryable
        ? Effect.void
        : services.database.settleChildWake({
            batchKey: wake.batchKey,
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
 * One pass over at most `CHILD_WAKE_BATCH` wake batches, one turn each. `cursor` holds the
 * last row the previous pass handled; this pass starts after it and wraps,
 * so wakes the queue keeps refusing for now never starve the rest. Returns
 * the batches it listed.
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
