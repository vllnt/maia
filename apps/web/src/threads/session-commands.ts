import { Effect } from "effect";

import { readNode, type WriteFailure, writeNode } from "../connection";

/** What a command on one Session names: the Session and the revision the page read. */
export type SessionTarget = {
  readonly revision: string;
  readonly sessionId: string;
};

/** Renames a Session: `session.rename`, compare-and-set on the Session revision. */
export const renameSession = (
  { revision, sessionId }: SessionTarget,
  title: string,
) =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "session.rename",
      { commandId, expectedRevision: revision, sessionId, title },
      options,
    ),
  );

/** Stops a Session's runtime: `session.stop`. The Session keeps its record and worktree. */
export const stopSession = ({ revision, sessionId }: SessionTarget) =>
  writeNode((client, { commandId, options }) =>
    client.stopSession(
      { commandId, expectedRevision: revision, sessionId },
      options,
    ),
  );

/**
 * Archives a Session: `session.archive` stops it, keeps its work on its branch
 * and has the Node remove the worktree after its own grace period.
 */
export const archiveSession = ({ revision, sessionId }: SessionTarget) =>
  writeNode((client, { commandId, options }) =>
    client.archiveSession(
      { commandId, expectedRevision: revision, sessionId },
      options,
    ),
  );

/**
 * Archives a Session at the revision the Node holds now (`session.show`,
 * then `session.archive`), so a turn that ran since the page's last read
 * does not turn the archive into a revision conflict.
 */
export const archiveCurrent = (sessionId: string) =>
  readNode((client, options) =>
    client.showSession({ sessionId }, options),
  ).pipe(
    Effect.mapError((): WriteFailure => ({
      text: "The Node did not say where the Session stands, so it was not archived.",
    })),
    Effect.flatMap(({ session }) =>
      archiveSession({ revision: session.revision, sessionId }),
    ),
  );
