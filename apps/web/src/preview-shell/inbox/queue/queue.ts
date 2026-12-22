/**
 * The viewer's Inbox for a Workspace, its one counter and its route. The
 * items are the Sessions that wait on the person (`waitingOf`), so the rail's
 * Inbox row, the bell, the Inbox page, the Project badges and the Sessions
 * panel's NEEDS YOU group count the same Sessions; then the Node's own items
 * no waiting Session stands for (`nodeOnlyOf`).
 */

import { FAILED_VERB } from "../../../words";
import {
  groupOf,
  type NodeInboxEntry,
  nodeOnlyOf,
  type PreviewData,
  type SessionRow,
  type Waiting,
  waitingOf,
} from "../..";
import type { InboxItem, InboxKind } from "../model";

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

/** What a Node item asks of the person, in the Inbox's kinds and words; a Page's Inbox block reads it too. */
export const nodeAskOf = (
  entry: Pick<NodeInboxEntry, "kind" | "secretName" | "title">,
): { readonly kind: InboxKind; readonly summary: string } => {
  switch (entry.kind) {
    case "approval":
      return { kind: "approval", summary: "asks for your approval" };
    case "confirmation":
      return { kind: "proposal", summary: "wants you to confirm a change" };
    case "failed_turn":
      return { kind: "failure", summary: FAILED_VERB };
    case "finished_session":
      return { kind: "finished", summary: "finished" };
    case "goal_drift":
      return { kind: "drift", summary: "drifted from its goal" };
    case "must_read":
      return {
        kind: "read",
        summary: `wants you to read: ${entry.title ?? "a text"}`,
      };
    case "question":
      return { kind: "question", summary: "asked you a question" };
    case "secret_request":
      return {
        kind: "secret",
        summary: `asks for the secret ${entry.secretName ?? ""}`.trim(),
      };
  }
};

/** Where each listed Session sits: its row and its Project. */
const placesOf = (data: Pick<PreviewData, "looseSessions" | "projects">) =>
  new Map<string, { readonly projectId?: string; readonly row: SessionRow }>([
    ...data.projects.flatMap(({ id, sessions }) =>
      sessions.map((row) => [row.id, { projectId: id, row }] as const),
    ),
    ...(data.looseSessions ?? []).map((row) => [row.id, { row }] as const),
  ]);

/** Who a Node item comes from: its Session's title, else the bot's name, else a plain stand-in. */
export const nodeActorOf = (
  entry: Pick<NodeInboxEntry, "botName" | "sessionId">,
  sessionTitle?: string,
): string =>
  sessionTitle ??
  entry.botName ??
  (entry.sessionId === undefined ? "A bot" : "A Session");

/** One Node item as an Inbox item: its Session's title stands as the actor; a bot's proposal names the bot when the Node knows its name. */
const nodeItemOf = (
  entry: NodeInboxEntry,
  place: ReturnType<typeof placesOf>,
  workspaceId: string,
): InboxItem => {
  const at =
    entry.sessionId === undefined ? undefined : place.get(entry.sessionId);
  return {
    actorId: nodeActorOf(entry, at?.row.title),
    at: entry.at,
    id: `inbox:${entry.id}`,
    ...nodeAskOf(entry),
    node: { id: entry.id, revision: entry.revision },
    place: {
      ...(at?.projectId === undefined ? {} : { projectId: at.projectId }),
      ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
      workspaceId,
    },
    ...(entry.kind === "secret_request" && entry.secretName !== undefined
      ? { secretName: entry.secretName }
      : {}),
    state: "open",
    unread: true,
  };
};

/** Whether a Session's turn runs: an archived Session runs no turn, and a snoozed one stays out of sight. */
const runs = ({ archived, snoozedUntil, status }: SessionRow) =>
  archived !== true &&
  snoozedUntil === undefined &&
  groupOf(status) === "working";

/**
 * The Sessions a turn runs in, for the Inbox's Working section: each Project's,
 * then those in no Project. They wait on no one, so no counter takes them.
 */
export const runningOf = (
  data: Pick<PreviewData, "looseSessions" | "projects">,
): readonly Waiting[] => [
  ...data.projects.flatMap(({ id, sessions }) =>
    sessions
      .filter(runs)
      .map((session): Waiting => ({ projectId: id, session })),
  ),
  ...(data.looseSessions ?? [])
    .filter(runs)
    .map((session): Waiting => ({ session })),
];

/** The items the viewer may see in a Workspace: each Session that waits on them, then the Node's own items. */
export const inboxItemsOf = (
  data: Pick<PreviewData, "inbox" | "looseSessions" | "projects">,
  workspaceId: string,
): readonly InboxItem[] => {
  const place = placesOf(data);
  return [
    ...waitingOf(data).map((waiting) => itemOf(waiting, workspaceId)),
    ...nodeOnlyOf(data).map((entry) => nodeItemOf(entry, place, workspaceId)),
  ];
};
