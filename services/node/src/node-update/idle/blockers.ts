import { Effect } from "effect";

import {
  hasPendingTurn,
  type PendingTurns,
  RUNNING_SESSION_STATES,
  stateBlockReason,
  TRANSITIONAL_SESSION_STATES,
  type UpdateBlockReason,
} from "./rule.js";

const PAGE = 100;
/** The most blocking Sessions a status lists, as the protocol bounds it. */
const BLOCKING_LIMIT = 32;
const STATES = [...TRANSITIONAL_SESSION_STATES, ...RUNNING_SESSION_STATES];

type Blocker = { readonly sessionId: string; readonly why: UpdateBlockReason };
type Listed = { readonly id: string; readonly state: string };

/**
 * The two reads of the Node's own stores the status needs, the same two the
 * updater's drain asks a Node for: a page of the Sessions in the rule's states
 * and one Session's turn queue.
 */
export type UpdateBlockerReads<TError> = {
  readonly listSessions: (input: {
    readonly afterCursor?: string;
    readonly limit: number;
    readonly states: typeof STATES;
  }) => Effect.Effect<
    { readonly items: readonly Listed[]; readonly nextCursor?: string },
    TError
  >;
  readonly readTurnQueue: (
    sessionId: string,
  ) => Effect.Effect<PendingTurns, TError>;
};

/** One listed Session as a blocker with its reason, or nothing for a running Session between turns. */
const blockerOf = <TError>(
  reads: UpdateBlockerReads<TError>,
  { id, state }: Listed,
): Effect.Effect<readonly Blocker[], TError> => {
  const reason = stateBlockReason(state);
  return reason === undefined
    ? Effect.map(reads.readTurnQueue(id), (turns) =>
        hasPendingTurn(turns) ? [{ sessionId: id, why: "turn" }] : [],
      )
    : Effect.succeed([{ sessionId: id, why: reason }]);
};

/** Every blocking Session from `cursor` on, in creation order, after the ones in `seen`. */
const blockersFrom = <TError>(
  reads: UpdateBlockerReads<TError>,
  cursor?: string,
  seen: readonly Blocker[] = [],
): Effect.Effect<readonly Blocker[], TError> =>
  Effect.gen(function* () {
    const page = yield* reads.listSessions({
      ...(cursor === undefined ? {} : { afterCursor: cursor }),
      limit: PAGE,
      states: STATES,
    });
    const found = yield* Effect.forEach(page.items, (session) =>
      blockerOf(reads, session),
    );
    const blockers = [...seen, ...found.flat()];
    return page.nextCursor === undefined
      ? blockers
      : yield* blockersFrom(reads, page.nextCursor, blockers);
  });

/**
 * What blocks an update of this Node now, read from its own Session and turn
 * stores with the rule the updater's drain applies: the first 32 blocking
 * Sessions in creation order and the count of them all.
 */
export const readUpdateBlockers = <TError>(reads: UpdateBlockerReads<TError>) =>
  Effect.map(blockersFrom(reads), (blockers) => ({
    blocking: blockers.slice(0, BLOCKING_LIMIT),
    blockingTotal: blockers.length,
  }));
