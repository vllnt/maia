/**
 * The viewer's Inbox for a Workspace, its one counter and its route. The
 * items are the Sessions that wait on the person (`waitingOf`), so the rail's
 * Inbox row, the bell, the Inbox page, the Project badges and the Sessions
 * panel's NEEDS YOU group count the same Sessions.
 */

import { FAILED_VERB } from "../../words";

import type { InboxItem, InboxKind } from "./model";

import { type PreviewData, type SessionRow, type Waiting, waitingOf } from "..";

/** The Inbox route (owner decision 31): `/preview/w/[workspaceId]/inbox`. */
export const inboxPath = (workspaceId: string) =>
  `/preview/w/${encodeURIComponent(workspaceId)}/inbox`;

/** The time an item carries when its row names none: the epoch, so it sorts last. */
const NO_TIME = new Date(0).toISOString();

/** What a waiting Session asks of the person, in the Inbox's kinds and words. */
const askOf = (
  session: SessionRow,
): { readonly kind: InboxKind; readonly summary: string } => {
  if (session.status === "failed")
    return { kind: "failure", summary: FAILED_VERB };
  switch (session.waitsFor?.kind) {
    case "approval":
      return { kind: "approval", summary: "asks for your approval" };
    case "plan":
      return { kind: "approval", summary: "has a plan for you to approve" };
    case "question":
    case undefined:
      return { kind: "question", summary: "asked you a question" };
  }
};

/**
 * One waiting Session as an Inbox item. A Session is no roster principal,
 * so its title stands as the actor's name; the detail is the question the
 * data carries, else the status line.
 */
const itemOf = (
  { projectId, session }: Waiting,
  workspaceId: string,
): InboxItem => {
  const detail = session.question ?? session.statusLine;
  return {
    actorId: session.title,
    at: session.updatedAt ?? NO_TIME,
    ...(detail.trim() === "" ? {} : { detail }),
    id: `session:${session.id}`,
    ...askOf(session),
    // The Node's own words for a failure: the detail pane folds them under the plain line.
    ...(session.detail === undefined ? {} : { nodeWords: session.detail }),
    ...(session.options === undefined
      ? {}
      : { options: session.options.map(({ label }) => label) }),
    place: {
      ...(projectId === undefined ? {} : { projectId }),
      sessionId: session.id,
      workspaceId,
    },
    state: "open",
    unread: true,
    ...(session.waitsFor === undefined ? {} : { wait: session.waitsFor }),
  };
};

/** The items the viewer may see in a Workspace: each Session that waits on them. */
export const inboxItemsOf = (
  data: Pick<PreviewData, "looseSessions" | "projects">,
  workspaceId: string,
): readonly InboxItem[] =>
  waitingOf(data).map((waiting) => itemOf(waiting, workspaceId));
