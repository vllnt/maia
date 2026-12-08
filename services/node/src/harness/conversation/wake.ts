import type { Turn } from "@maiaos/protocol";
import { Effect, Queue } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

/**
 * Something the Session's own runtime did between turns that its agent must
 * act on (G-series self-wake): background work it started ended. `key` names
 * the event once, so a repeated report queues one turn. `adopted` means the
 * runtime already runs a turn for it on its own (Claude Code answers its own
 * task notification): the Node's wake turn takes that run as its own and
 * sends nothing. Otherwise the wake turn sends `text`.
 */
export type ConversationWake = {
  readonly adopted: boolean;
  /** The background jobs whose end this wake reports, by their harness keys; queuing it releases them. */
  readonly jobIds?: readonly string[];
  readonly key: string;
  readonly text: string;
};

/** Where an adapter reports a wake; a runtime that reports none gets none. */
export type ConversationWakeSink = (wake: ConversationWake) => void;

/** How the Node queues one wake as a turn on the Session; none where the Session takes no wake. */
export type QueueConversationWake = (
  wake: ConversationWake,
) => Effect.Effect<Turn | undefined, NodeRuntimeError>;

/**
 * The most wakes one activation holds before its turn worker queues them.
 * The inbox drops a report past the bound: the runtime reports one wake per
 * ended command or loop, and the Session's own queue bounds its turns.
 */
const MAX_PENDING_WAKES = 16;

/**
 * One activation's wakes: those reported and not yet queued, and the queued
 * turns that adopt a run their runtime already started, by turn ID. A key
 * reported again in the same activation is the same event and queues nothing.
 */
export type WakeInbox = {
  readonly adopted: Map<string, string>;
  readonly pending: ConversationWake[];
  readonly sink: ConversationWakeSink;
};

/** An inbox whose reports wake the activation's turn worker. */
export const makeWakeInbox = (worker: Queue.Queue<boolean>): WakeInbox => {
  const pending: ConversationWake[] = [];
  const seen = new Set<string>();
  return {
    adopted: new Map(),
    pending,
    sink: (wake) => {
      if (pending.length >= MAX_PENDING_WAKES || seen.has(wake.key)) return;
      seen.add(wake.key);
      pending.push(wake);
      Queue.offerUnsafe(worker, true);
    },
  };
};

/**
 * Queues every reported wake as a turn, in the turn worker before it claims
 * the next turn, so the worker knows the adopting turn before any claim can
 * take it. A wake the Session refuses (not running, a full queue, a stale
 * revision twice) goes to the log, and no further: the runtime's own history
 * still holds it. Returns the harness keys of the background jobs those wakes
 * reported, queued or refused, whose wait is now over.
 */
export const queuePendingWakes = Effect.fn("Conversation.queuePendingWakes")(
  function* (
    inbox: WakeInbox,
    queue: QueueConversationWake | undefined,
    sessionId: string,
  ) {
    const wakes = inbox.pending.splice(0);
    const jobIds = wakes.flatMap((wake) => wake.jobIds ?? []);
    if (queue === undefined) return jobIds;
    yield* Effect.forEach(
      wakes,
      (wake) =>
        queue(wake).pipe(
          Effect.map((turn) => {
            if (turn !== undefined && wake.adopted)
              inbox.adopted.set(turn.id, wake.key);
          }),
          Effect.catch((error: NodeRuntimeError) =>
            Effect.logWarning(
              "maia.node.self_wake_refused",
              new Map<string, unknown>([
                ["code", error.code],
                ["sessionId", sessionId],
              ]),
            ),
          ),
        ),
      { discard: true },
    );
    return jobIds;
  },
);
