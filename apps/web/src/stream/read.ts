import {
  classifyClientError,
  type SessionHistoryMessage,
  type TurnQueueListResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  attemptNode,
  type Connection,
  type Fault,
  faultOf,
  readNode,
} from "../connection";

/** The most messages one `session.history.read` returns. */
const PAGE_SIZE = 50;

/** Pages one read follows: a longer history shows its first 500 messages. */
const MAX_PAGES = 10;

/** The turn now dispatching or running, as `turn.queue.list` names it. */
export type ActiveTurn = NonNullable<TurnQueueListResult["activeTurn"]>;

/** What the centre pane shows of one Session: its transcript, and whether a turn runs. */
export type Stream = {
  /** The turn that runs now; absent when none does. */
  readonly activeTurn?: ActiveTurn;
  /** Why the Node gave no transcript, when it gave none. */
  readonly fault?: Fault;
  readonly messages: readonly SessionHistoryMessage[];
  /** The count of turns that wait behind the running one. */
  readonly queued: number;
};

/** Where a read of the history stands: the messages kept, the next offset, and the page count. */
type Position = {
  readonly kept: readonly SessionHistoryMessage[];
  readonly offset: number;
  readonly page: number;
};

const readPage = (
  sessionId: string,
  { kept, offset, page }: Position,
): Effect.Effect<readonly SessionHistoryMessage[], unknown, Connection> =>
  attemptNode((client, options) =>
    client.readSessionHistory(
      { limit: PAGE_SIZE, offset, target: { kind: "session", sessionId } },
      options,
    ),
  ).pipe(
    Effect.flatMap(({ messages, nextOffset }) => {
      const all = [...kept, ...messages];
      return nextOffset === undefined || page + 1 >= MAX_PAGES
        ? Effect.succeed(all)
        : readPage(sessionId, {
            kept: all,
            offset: nextOffset,
            page: page + 1,
          });
    }),
  );

const readQueue = (sessionId: string) =>
  readNode((client, options) => client.listTurnQueue({ sessionId }, options));

/**
 * One Session's transcript from `session.history.read` and its running turn
 * from `turn.queue.list`. Each read fails on its own: a Node with no history
 * for the Session still says whether a turn runs, and the reverse. A Session
 * that has not run has no native session, so the Node finds no history: that
 * is an empty transcript, not a fault.
 */
export const readStream = (sessionId: string) =>
  Effect.all(
    {
      history: readPage(sessionId, { kept: [], offset: 0, page: 0 }).pipe(
        Effect.match({
          onFailure: (error): Pick<Stream, "fault" | "messages"> =>
            classifyClientError(error, { mutation: false }).kind === "not_found"
              ? { messages: [] }
              : { fault: faultOf(error), messages: [] },
          onSuccess: (messages) => ({ messages }),
        }),
      ),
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
    Effect.map(({ history, queue }): Stream => ({
      ...history,
      ...("activeTurn" in queue ? { activeTurn: queue.activeTurn } : {}),
      queued: queue.queue.length,
    })),
  );
