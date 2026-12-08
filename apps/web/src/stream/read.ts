import { isVendorExecutorId } from "@maiaos/protocol";
import {
  classifyClientError,
  type Session,
  type SessionHistoryMessage,
  type TurnQueueListResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { type Fault, faultOf, readNode } from "../connection";

import { earlierOf, type HeldHistories, readNewest } from "./history";

/** The turn now dispatching or running, as `turn.queue.list` names it. */
export type ActiveTurn = NonNullable<TurnQueueListResult["activeTurn"]>;

/** A turn that waits behind the running one, as `turn.queue.list` lists it. */
export type QueuedTurn = TurnQueueListResult["queue"][number];

/** What the centre pane shows of one Session: its transcript, and whether a turn runs. */
export type Stream = {
  /** The turn that runs now; absent when none does. */
  readonly activeTurn?: ActiveTurn;
  /** The count of older messages the Node holds before the first one in `messages` (`readEarlier` loads them); absent means none. */
  readonly earlier?: number;
  /** Why the Node gave no transcript, when it gave none. */
  readonly fault?: Fault;
  /** The newest messages, oldest first: up to `TAIL` on a first read, and every one after. */
  readonly messages: readonly SessionHistoryMessage[];
  /** The turns that wait behind the running one, in dispatch order; absent reads as none. */
  readonly queue?: readonly QueuedTurn[];
  /** The count of turns that wait behind the running one. */
  readonly queued: number;
};

const readQueue = (sessionId: string) =>
  readNode((client, options) => client.listTurnQueue({ sessionId }, options));

/**
 * Whether the Node holds a history for a Session yet: the history is the
 * native session of its vendor executor, and the Node starts one with the
 * Session's first turn. Before that, `session.history.read` answers
 * not-found, so a page does not ask: a new Session, one whose start failed,
 * or one without an executor has an empty transcript.
 */
export const hasHistory = ({
  executor,
  latestTurnId,
}: Pick<Session, "executor" | "latestTurnId">): boolean =>
  executor !== undefined && latestTurnId !== undefined;

/** Find reads an adopted transcript before the Session runs its first Maia turn. */
export const canFindHistory = ({ executor }: Pick<Session, "executor">) =>
  executor !== undefined && isVendorExecutorId(executor.kind);

const NO_HISTORY: Pick<Stream, "earlier" | "messages"> = {
  earlier: 0,
  messages: [],
};

/**
 * The transcript, or why the Node gave none. A not-found is an empty
 * transcript, not a fault. A Node busy with other requests (HTTP 429) fails
 * the read instead: the page keeps the transcript it shows and reads again,
 * and never shows a Session with messages as having none.
 */
const readHistory = (sessionId: string, held?: HeldHistories) =>
  readNewest(sessionId, held).pipe(
    Effect.matchEffect({
      onFailure: (error) => {
        const fault = faultOf(error);
        // A Node with no room keeps the transcript on screen too, never an empty one.
        if (fault === "busy" || fault === "full") return Effect.fail(fault);
        return Effect.succeed<Pick<Stream, "earlier" | "fault" | "messages">>(
          classifyClientError(error, { mutation: false }).kind === "not_found"
            ? NO_HISTORY
            : { earlier: 0, fault, messages: [] },
        );
      },
      onSuccess: (messages) =>
        Effect.succeed<Pick<Stream, "earlier" | "fault" | "messages">>({
          earlier: earlierOf(messages),
          messages,
        }),
    }),
  );

/**
 * One Session's transcript from `session.history.read` and its running turn
 * from `turn.queue.list`. Each read fails on its own: a Node with no history
 * for the Session still says whether a turn runs, and the reverse. Pass
 * `history` as `hasHistory` reads the Session's record: without one, the
 * page reads the queue alone. It fails while the Node is busy (`busy`) and
 * in no other case. With `held` (one per page), a read after the first asks
 * for the messages after the held ones alone; without it each read finds the newest again.
 */
export const readStream = (
  sessionId: string,
  history: boolean,
  held?: HeldHistories,
) =>
  Effect.all(
    {
      history: history
        ? readHistory(sessionId, held)
        : Effect.succeed(NO_HISTORY),
      queue: readQueue(sessionId).pipe(
        Effect.match({
          onFailure: () => ({ queue: [] }),
          onSuccess: ({ activeTurn, queue }) =>
            activeTurn === undefined ? { queue } : { activeTurn, queue },
        }),
      ),
    },
    { concurrency: 2 },
  ).pipe(
    Effect.map(({ history: transcript, queue }): Stream => ({
      ...transcript,
      ...("activeTurn" in queue ? { activeTurn: queue.activeTurn } : {}),
      queue: queue.queue,
      queued: queue.queue.length,
    })),
  );
