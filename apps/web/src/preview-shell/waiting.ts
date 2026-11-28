/**
 * What waits on the person: the one source the rail's Project badges, the
 * Inbox row, the switcher, the Sessions panel's NEEDS YOU group, the Inbox
 * and the bell all count, so they never disagree. A Session waits on you when its row falls in NEEDS
 * YOU: a question, an approval, a plan to approve, or a failure.
 */

import { groupOf } from "./groups";
import type { PreviewData, SessionRow } from "./model";

/** Whether a Session waits on the person: its row sits in NEEDS YOU. */
export const waitsOnYou = ({ status }: Pick<SessionRow, "status">): boolean =>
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

type Counted = Pick<
  PreviewData,
  "inboxUnread" | "looseSessions" | "projects" | "workspaceId" | "workspaces"
>;

/**
 * The data with the counts it carries taken from its own Sessions: the
 * rail's Inbox badge (every waiting Session, as the Inbox lists them) and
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
    inboxUnread: waitingOf(data).length,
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
