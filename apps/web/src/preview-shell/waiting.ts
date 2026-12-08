/**
 * What waits on the person: the one source the rail's Project badges, the
 * Inbox row, the switcher, the Sessions panel's NEEDS YOU group, the Inbox
 * and the bell all count, so they never disagree. A Session waits on you when its row falls in NEEDS
 * YOU: a question, an approval, a plan to approve, or a failure.
 */

import { groupOf } from "./groups";
import type { NodeInboxEntry, PreviewData, SessionRow } from "./model";

/** Whether a Session waits on the person: its row sits in NEEDS YOU. An archived or snoozed Session waits on no one. */
export const waitsOnYou = ({
  archived,
  snoozedUntil,
  status,
  usageLimit,
}: Pick<
  SessionRow,
  "archived" | "snoozedUntil" | "status" | "usageLimit"
>): boolean =>
  archived !== true &&
  snoozedUntil === undefined &&
  usageLimit?.snoozed !== true &&
  groupOf(status) === "needs-you";

/** One Session that waits on the person, with the Project it sits in (none for a Session in no Project). */
export type Waiting = {
  readonly projectId?: string;
  readonly session: SessionRow;
};

/** Every Session of the data that waits on the person: each Project's, then those in no Project. */
export const waitingOf = (
  data: Pick<PreviewData, "looseSessions" | "projects">,
): readonly Waiting[] => [
  ...data.projects.flatMap(({ id, sessions }) =>
    sessions
      .filter(waitsOnYou)
      .map((session): Waiting => ({ projectId: id, session })),
  ),
  ...(data.looseSessions ?? [])
    .filter(waitsOnYou)
    .map((session): Waiting => ({ session })),
];

/**
 * The Node's open Inbox items a waiting Session does not already stand for:
 * a finished Session to look at, a failed turn, a goal that drifted, a
 * secret to set, a bot's proposal. A waiting Session's own item leaves with
 * the answer; an archived Session's items wait on no one. A must-read text
 * waits until the person reads it, whatever its Session does.
 */
export const nodeOnlyOf = (
  data: Pick<PreviewData, "inbox" | "looseSessions" | "projects">,
): readonly NodeInboxEntry[] => {
  const sessions = [
    ...data.projects.flatMap(({ sessions: own }) => own),
    ...(data.looseSessions ?? []),
  ];
  const covered = new Set(
    sessions
      .filter(
        (session) =>
          session.archived === true ||
          session.snoozedUntil !== undefined ||
          waitsOnYou(session),
      )
      .map(({ id }) => id),
  );
  return (data.inbox ?? []).filter(
    ({ kind, sessionId }) =>
      kind === "must_read" ||
      sessionId === undefined ||
      !covered.has(sessionId),
  );
};

type Counted = Pick<
  PreviewData,
  | "inbox"
  | "inboxUnread"
  | "looseSessions"
  | "projects"
  | "workspaceId"
  | "workspaces"
>;

/**
 * The data with the counts it carries taken from its own Sessions: the
 * rail's Inbox badge (every waiting Session, as the Inbox lists them) and
 * plus the Node's items no waiting Session stands for) and
 * the shown Workspace's NEEDS YOU (its Projects' waiting Sessions, the
 * rule every other Workspace's count follows). Apply it after any change to the Sessions,
 * so a Session that leaves a list leaves every count with it.
 */
export const withWaitingCounts = <TData extends Counted>(
  data: TData,
): TData => {
  const shownId = data.workspaceId ?? data.workspaces?.[0]?.id;
  const needsYou = waitingOf({ projects: data.projects }).length;
  return {
    ...data,
    inboxUnread: waitingOf(data).length + nodeOnlyOf(data).length,
    ...(data.workspaces === undefined
      ? {}
      : {
          workspaces: data.workspaces.map((workspace) => {
            if (workspace.id !== shownId) return workspace;
            const { needsYou: _stale, ...rest } = workspace;
            return needsYou === 0 ? rest : { ...rest, needsYou };
          }),
        }),
  };
};
