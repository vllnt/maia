import { Effect } from "effect";

import { type HeldHistories, readStream } from "../../../stream";
import { readApprovalHistory } from "../../requests";
import type { LiveTranscript } from "../snapshot";

/**
 * A transcript as the page read it: the messages, and why the Node gave none
 * (`fault`) so a view says the read failed instead of showing an empty
 * Session, and the count of older messages a "Load earlier" control offers.
 */
export type ReadTranscript = LiveTranscript & {
  readonly earlier?: number;
};

/**
 * What a busy read leaves the page: the transcript it shows, marked busy so
 * the view says "Refreshing…", or an empty one marked busy before any.
 */
export const heldThroughBusy = (
  held: ReadTranscript | undefined,
  sessionId: string,
): ReadTranscript =>
  held?.sessionId === sessionId
    ? { ...held, fault: "busy" }
    : {
        fault: "busy",
        messages: [],
        notYetRead: true,
        running: false,
        sessionId,
      };

/**
 * The transcripts the shell assembles from the one the centre shows: the
 * last read, or, while the first read of a Session with a history is on its
 * way, an empty one marked not yet read. So a page never says "no messages"
 * before the Node said so.
 */
export const shownTranscripts = (
  shown: LiveTranscript | undefined,
  transcriptId: string | undefined,
  history: boolean,
): readonly LiveTranscript[] => {
  if (shown !== undefined && shown.sessionId === transcriptId) return [shown];
  return transcriptId === undefined || !history
    ? []
    : [
        {
          messages: [],
          notYetRead: true,
          running: false,
          sessionId: transcriptId,
        },
      ];
};

/**
 * A Session's stream read beside its approval history (`approval.list`),
 * which a Session with no history yet has none of.
 */
const withApprovals = <TStream, TError, TNeeds>(
  sessionId: string,
  history: boolean,
  stream: Effect.Effect<TStream, TError, TNeeds>,
) =>
  Effect.all(
    [stream, history ? readApprovalHistory(sessionId) : Effect.succeed([])],
    { concurrency: 2 },
  );

/**
 * The transcript of one Session and whether a turn runs on it now; `history`
 * as `hasHistory` reads the Session. The page's `histories` hold what it read,
 * so the next read asks for the newer messages alone. A busy Node fails the read,
 * so the page keeps the transcript it shows.
 */
export const readTranscript = (
  sessionId: string,
  history: boolean,
  histories?: HeldHistories,
) =>
  withApprovals(
    sessionId,
    history,
    readStream(sessionId, history, histories),
  ).pipe(
    Effect.map(
      ([
        { activeTurn, earlier, fault, messages, queue },
        approvals,
      ]): ReadTranscript => ({
        ...(activeTurn === undefined ? {} : { activeTurnId: activeTurn.id }),
        ...(approvals.length === 0 ? {} : { approvals }),
        ...(earlier === undefined || earlier === 0 ? {} : { earlier }),
        ...(fault === undefined ? {} : { fault }),
        messages,
        queue: (queue ?? []).map(({ id, inputPreview, revision }) => ({
          id,
          revision,
          text: inputPreview,
        })),
        running: activeTurn !== undefined,
        sessionId,
      }),
    ),
  );
