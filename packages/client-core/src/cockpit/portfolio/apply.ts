import type { Session } from "@maiaos/sdk";

import type { AttentionReason } from "./attention.js";
import type { PortfolioIndex } from "./model.js";

const isNewer = (next: Session, known: Session | undefined): boolean =>
  known === undefined || BigInt(next.revision) > BigInt(known.revision);

/**
 * Replaces the attention value of the Sessions an observation covered: a
 * covered Session without a value needs nothing now.
 */
export const applyAttention = (
  index: PortfolioIndex,
  observed: readonly {
    readonly attention?: AttentionReason;
    readonly sessionId: string;
  }[],
): PortfolioIndex => {
  const attention = new Map(index.attention);
  observed.forEach((item) => {
    if (!index.sessions.has(item.sessionId)) return;
    if (item.attention === undefined) attention.delete(item.sessionId);
    else attention.set(item.sessionId, item.attention);
  });
  return { ...index, attention };
};

/**
 * Applies Sessions the Node returned. An older or equal revision never
 * replaces a newer one, so a late read cannot roll a row back; a Session of
 * a Project outside the index stays out instead of gaining an invented parent.
 */
export const applySessions = (
  index: PortfolioIndex,
  sessions: readonly Session[],
): PortfolioIndex => {
  const accepted = sessions.filter(
    (session) =>
      index.projects.has(session.projectId) &&
      isNewer(session, index.sessions.get(session.id)),
  );
  if (accepted.length === 0) return index;
  return {
    ...index,
    sessions: new Map([
      ...index.sessions,
      ...accepted.map((session) => [session.id, session] as const),
    ]),
  };
};

/**
 * A fresh load merged under the same no-rollback rule: a Session the
 * cockpit already holds at a newer revision keeps that revision.
 */
export const mergeFresher = (
  previous: PortfolioIndex,
  fresh: PortfolioIndex,
): PortfolioIndex => ({
  ...fresh,
  sessions: new Map(
    [...fresh.sessions].map(([id, session]) => {
      const known = previous.sessions.get(id);
      return [
        id,
        known !== undefined && isNewer(known, session) ? known : session,
      ];
    }),
  ),
});

/** Whether the index already holds `revision` (or newer) of a Session. */
export const holdsRevision = (
  index: PortfolioIndex,
  sessionId: string,
  revision: string,
): boolean => {
  const known = index.sessions.get(sessionId);
  return known !== undefined && BigInt(known.revision) >= BigInt(revision);
};
