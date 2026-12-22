/**
 * What changed in the Sessions since a person last looked for the
 * "While you were away" recap. A mark
 * keeps the two fields a change shows in, the status and the time of the
 * Session's last change; a person's last look is the marks as they stood.
 */

import { Option, Schema } from "effect";

import type { PreviewData, SessionRow, SessionStatus } from "../..";
import { withWaitingCounts } from "../..";
import type { Route } from "../../frame";

/** One Session as a last look saw it. */
export type SessionMark = {
  /** A `SessionStatus`; a stored look may hold any text. */
  readonly status: string;
  readonly updatedAt?: string;
};

/** The marks of a last look, by Session id. */
export type Seen = Readonly<Record<string, SessionMark>>;

/** One Session the person follows, with where it sits. */
export type Watched = {
  readonly projectId?: string;
  readonly session: SessionRow;
  readonly workspaceId: string;
};

/**
 * What changed: it waits on you now, it stopped on an error, it finished,
 * or it answered and waits for your next message.
 */
export type ChangeKind = "failed" | "finished" | "replied" | "waiting";

export type Change = {
  readonly kind: ChangeKind;
  readonly watched: Watched;
};

/** Every Session of one Workspace's data: each Project's, then those in no Project. */
export const watchedOf = (
  data: Pick<PreviewData, "looseSessions" | "projects">,
  workspaceId: string,
): readonly Watched[] => [
  ...data.projects.flatMap(({ id, sessions }) =>
    sessions.map((session) => ({ projectId: id, session, workspaceId })),
  ),
  ...(data.looseSessions ?? []).map((session) => ({ session, workspaceId })),
];

/** The page that opens a followed Session: in its Project, or in no Project. */
export const routeOfWatched = ({
  projectId,
  session,
  workspaceId,
}: Watched): Route =>
  projectId === undefined
    ? { kind: "loose-session", sessionId: session.id, workspaceId }
    : { kind: "session", projectId, sessionId: session.id, workspaceId };

/** The marks of the Sessions as they stand now: what a look leaves behind. */
export const marksOf = (watched: readonly Watched[]): Seen =>
  Object.fromEntries(
    watched.map(({ session: { id, status, updatedAt } }) => [
      id,
      updatedAt === undefined ? { status } : { status, updatedAt },
    ]),
  );

const STATUS_CHANGES: ReadonlyMap<string, ChangeKind> = new Map<
  SessionStatus,
  ChangeKind
>([
  ["done", "finished"],
  ["failed", "failed"],
  ["needs-you", "waiting"],
]);

/**
 * What one Session's change is since its mark. A move into NEEDS YOU, a
 * failure or the end counts once, when the status changes; a Session ready
 * for the next message counts as a reply whenever it changed since. A
 * Session with no mark (new since the look) counts by where it stands; a
 * running one shows nothing until it stops.
 */
export const changeOf = (
  before: SessionMark | undefined,
  { status, updatedAt }: Pick<SessionRow, "status" | "updatedAt">,
): ChangeKind | undefined => {
  const moved = before?.status !== status;
  const touched = moved || before?.updatedAt !== updatedAt;
  const kind = STATUS_CHANGES.get(status);
  if (kind !== undefined) return moved ? kind : undefined;
  return (status === "idle" || status === "unread") && touched
    ? "replied"
    : undefined;
};

const ORDER: readonly ChangeKind[] = [
  "waiting",
  "failed",
  "finished",
  "replied",
];

const newestFirst = (left: Change, right: Change) =>
  (right.watched.session.updatedAt ?? "").localeCompare(
    left.watched.session.updatedAt ?? "",
  );

/** Every change since a look, what waits on you first, then failures, ends and replies; newest first in each. */
export const changesSince = (
  seen: Seen,
  watched: readonly Watched[],
): readonly Change[] =>
  watched
    .flatMap((each): readonly Change[] => {
      const snoozed =
        each.session.usageLimit?.snoozed === true ||
        each.session.snoozedUntil !== undefined;
      const kind = snoozed
        ? undefined
        : changeOf(seen[each.session.id], each.session);
      return kind === undefined ? [] : [{ kind, watched: each }];
    })
    .toSorted(
      (left, right) =>
        ORDER.indexOf(left.kind) - ORDER.indexOf(right.kind) ||
        newestFirst(left, right),
    );

const seenSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    status: Schema.String,
    updatedAt: Schema.optional(Schema.String),
  }),
);

const decodeSeen = Schema.decodeUnknownOption(
  Schema.fromJsonString(seenSchema),
);

/** The stored text of a look. */
export const encodeSeen = (seen: Seen): string => JSON.stringify(seen);

/** A stored look; none for an absent or unreadable value. */
export const decodeStoredSeen = (text?: string): Seen | undefined =>
  text === undefined ? undefined : Option.getOrUndefined(decodeSeen(text));

/** The Inbox items left once the held ones and those of held Sessions go, as a spread; none for no list. */
const inboxWithout = (
  inbox: PreviewData["inbox"],
  hidden: ReadonlySet<string>,
): Pick<PreviewData, "inbox"> =>
  inbox === undefined
    ? {}
    : {
        inbox: inbox.filter(
          ({ id, sessionId }) =>
            !hidden.has(id) &&
            (sessionId === undefined || !hidden.has(sessionId)),
        ),
      };

/** The parts of the data an action can hide, and the counts they change. */
type Hideable = Pick<
  PreviewData,
  | "inbox"
  | "inboxUnread"
  | "looseSessions"
  | "projects"
  | "workspaceId"
  | "workspaces"
>;

/** A Session row stays unless an action hides it and the Node does not list it archived yet. */
const kept =
  (hidden: ReadonlySet<string>) =>
  ({ archived, id }: SessionRow): boolean =>
    archived === true || !hidden.has(id);

/**
 * The data without the Sessions and Inbox items an action holds or archived
 * on this page (an archived Session's items with it): the rail, the panel,
 * the Inbox and the counts leave them out at once. A Session the Node lists
 * archived comes back, in the panel's ARCHIVED group.
 */
export const withoutSessions = <TData extends Hideable>(
  data: TData,
  hidden: ReadonlySet<string>,
): TData =>
  hidden.size === 0
    ? data
    : withWaitingCounts({
        ...data,
        ...inboxWithout(data.inbox, hidden),
        ...(data.looseSessions === undefined
          ? {}
          : {
              looseSessions: data.looseSessions.filter(kept(hidden)),
            }),
        projects: data.projects.map((project) => ({
          ...project,
          sessions: project.sessions.filter(kept(hidden)),
        })),
      });
