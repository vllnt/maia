import {
  AUTO_RESUME_ACTOR_ID,
  type ResumeSender,
  type ResumeWriters,
} from "../../../session/resume/index.js";
import {
  continueCutTurn,
  requireContinuableSession,
  rewriteResumeText,
  sendTurn,
  turnSendRequestDigest,
} from "../../../session/turn/storage/index.js";
import type { SqliteDatabase } from "../open/index.js";

/** An automatic resume is a turn the Node sends as itself. */
const sendResumeAsNode =
  (database: SqliteDatabase, recordedAt: string): ResumeSender =>
  ({ commandId, expectedRevision, first, sessionId, text }) => {
    const parameters = {
      commandId,
      // `now` puts the note first in the queue; with no turn running it interrupts nothing.
      ...(first ? { delivery: "now" as const } : {}),
      expectedRevision,
      input: { text, type: "text" as const },
      sessionId,
    };
    return sendTurn(
      database,
      {
        actorId: AUTO_RESUME_ACTOR_ID,
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      recordedAt,
    ).turn.id;
  };

/** How an automatic resume writes, as the Node: the cut turn continues as itself; a settled one gets a note turn. */
export const resumeWritersOf = (
  database: SqliteDatabase,
  recordedAt: string,
): ResumeWriters => ({
  continueTurn: ({ sessionId, text, turnId }) => {
    requireContinuableSession(database, {
      actorId: AUTO_RESUME_ACTOR_ID,
      recordedAt,
      sessionId,
    });
    continueCutTurn(database, { text, turnId }, recordedAt);
  },
  rewriteNote: (input) => rewriteResumeText(database, input),
  send: sendResumeAsNode(database, recordedAt),
});
