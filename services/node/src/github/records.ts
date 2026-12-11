import type { DatabaseSync } from "node:sqlite";

import {
  type GithubConnection,
  githubConnectionSchema,
  type PrLink,
  prLinkSchema,
  SESSION_PR_AGGREGATE_TYPE,
  TRIGGER_LIMIT_ERROR_CODE,
  TRIGGER_TARGET_ERROR_CODE,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  delegatedSessionSql,
  type FollowedPull,
  reconcileDelegatedTasks,
} from "../board/delegate/index.js";
import { archivedProjectForSessionSql } from "../hold/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { appendDerivedEvent } from "../storage/journal/index.js";

import type { PrEvent } from "./events.js";
import { MAX_HOST_WATCHED_LINKS, MAX_WATCHED_LINKS } from "./policy.js";

const connectionRowSchema = Schema.Struct({
  appId: Schema.Number,
  connectionId: Schema.String,
  createdAt: Schema.String,
  installationId: Schema.Number,
  name: Schema.String,
  revision: Schema.Number,
  state: Schema.Literals(["active", "revoked"]),
  updatedAt: Schema.String,
});
const linkRowSchema = Schema.Struct({
  allowedAuthorsJson: Schema.String,
  /** Null when the Node reads the pull request through the host's `gh` CLI. */
  connectionId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  linkId: Schema.String,
  number: Schema.Number,
  observationJson: Schema.NullOr(Schema.String),
  pollError: Schema.NullOr(Schema.String),
  repository: Schema.String,
  revision: Schema.Number,
  sessionId: Schema.String,
  /** Set once `pr.unlink` ended the link. */
  unlinkedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  watching: Schema.Number,
});
const decodeConnectionRow = Schema.decodeUnknownSync(connectionRowSchema, {
  onExcessProperty: "error",
});
const decodeLinkRow = Schema.decodeUnknownSync(linkRowSchema, {
  onExcessProperty: "error",
});

export const CONNECTION_COLUMNS = `connection_id AS connectionId, name, app_id AS appId,
  installation_id AS installationId, state, revision,
  created_at AS createdAt, updated_at AS updatedAt`;
export const LINK_COLUMNS = `link_id AS linkId, connection_id AS connectionId,
  session_id AS sessionId, repository, number,
  allowed_authors_json AS allowedAuthorsJson, watching, revision,
  created_at AS createdAt, updated_at AS updatedAt,
  observation_json AS observationJson, poll_error AS pollError,
  unlinked_at AS unlinkedAt`;

export type StoredLink = {
  readonly link: PrLink;
  readonly observationJson: null | string;
  readonly pollError: null | string;
};

export const toConnection = (stored: unknown): GithubConnection => {
  const row = decodeConnectionRow(stored);
  return githubConnectionSchema.parse({
    ...row,
    revision: String(row.revision),
  });
};

const allowedAuthorsFromJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeObservation = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/**
 * The last reading as `pr status` shows it, which the status result schema
 * validates: the Node's own note of when it first read the head stays out.
 */
export const observationFromJson = (json: string): unknown => {
  const stored = decodeObservation(json);
  if (typeof stored !== "object" || stored === null) return stored;
  const { headSeenAt: _kept, ...shown } = stored as Record<string, unknown>;
  return shown;
};

const decodeLastHead = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      headSeenAt: Schema.optional(Schema.String),
      headSha: Schema.String,
      observedAt: Schema.String,
    }),
  ),
);

/** The head the last reading saw and when the Node first read it; a reading stored before that note counts from its own time. */
const lastHeadOf = (json: null | string): Pick<WatchedLink, "lastHead"> => {
  if (json === null) return {};
  const stored = decodeLastHead(json);
  return stored._tag === "None"
    ? {}
    : {
        lastHead: {
          headSeenAt: stored.value.headSeenAt ?? stored.value.observedAt,
          headSha: stored.value.headSha,
        },
      };
};

const storedLinkOf = (row: typeof linkRowSchema.Type): StoredLink => ({
  link: prLinkSchema.parse({
    allowedAuthors: allowedAuthorsFromJson(row.allowedAuthorsJson),
    ...(row.connectionId === null ? {} : { connectionId: row.connectionId }),
    createdAt: row.createdAt,
    linkId: row.linkId,
    number: row.number,
    repository: row.repository,
    revision: String(row.revision),
    sessionId: row.sessionId,
    ...(row.unlinkedAt === null ? {} : { unlinkedAt: row.unlinkedAt }),
    updatedAt: row.updatedAt,
    watching: row.watching === 1,
  }),
  observationJson: row.observationJson,
  pollError: row.pollError,
});

export const toStoredLink = (stored: unknown): StoredLink =>
  storedLinkOf(decodeLinkRow(stored));

export const requireConnection = (
  database: DatabaseSync,
  connectionId: string,
): GithubConnection => {
  const stored = database
    .prepare(
      `SELECT ${CONNECTION_COLUMNS} FROM github_connections WHERE connection_id = ?`,
    )
    .get(connectionId);
  if (stored === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The GitHub Connection was not found.",
    );
  return toConnection(stored);
};

export const requireLink = (database: DatabaseSync, linkId: string): PrLink => {
  const stored = database
    .prepare(`SELECT ${LINK_COLUMNS} FROM pr_links WHERE link_id = ?`)
    .get(linkId);
  if (stored === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The pull request link was not found.",
    );
  return toStoredLink(stored).link;
};

export const requireSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const found = database
    .prepare("SELECT 1 AS found FROM sessions WHERE session_id = ?")
    .get(sessionId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session was not found.",
    );
};

/**
 * A watched link with what the Node needs to read it: its App installation,
 * never a key, or none when it reads through the host's `gh` CLI.
 */
export type WatchedLink = {
  readonly app?: {
    readonly appId: number;
    readonly connectionId: string;
    readonly installationId: number;
  };
  /** The head the last reading saw, and when the Node first read it. */
  readonly lastHead?: { readonly headSeenAt: string; readonly headSha: string };
  readonly link: PrLink;
};

const watchedRowSchema = Schema.Struct({
  ...linkRowSchema.fields,
  appId: Schema.NullOr(Schema.Number),
  installationId: Schema.NullOr(Schema.Number),
});
const decodeWatchedRow = Schema.decodeUnknownSync(watchedRowSchema, {
  onExcessProperty: "error",
});

/** A link with its App installation, if it names a Connection, and the head its last reading saw. */
const watchedLinkOf = (stored: unknown): WatchedLink => {
  const row = decodeWatchedRow(stored);
  const { appId, connectionId, installationId, observationJson } = row;
  return {
    ...(connectionId === null || appId === null || installationId === null
      ? {}
      : { app: { appId, connectionId, installationId } }),
    ...lastHeadOf(observationJson),
    link: storedLinkOf(row).link,
  };
};

const INSTALLATION_COLUMNS = `(SELECT app_id FROM github_connections AS owner
    WHERE owner.connection_id = l.connection_id) AS appId,
  (SELECT installation_id FROM github_connections AS owner
    WHERE owner.connection_id = l.connection_id) AS installationId`;

/**
 * A live link the Node may read now, watched or not, with what reads it: the
 * host's `gh`, or an active Connection's installation. An unknown link, one
 * unlinked and one under a revoked Connection are not found alike.
 */
export const requireReadableLink = (
  database: DatabaseSync,
  linkId: string,
): WatchedLink => {
  const stored = database
    .prepare(
      `SELECT ${LINK_COLUMNS}, ${INSTALLATION_COLUMNS}
       FROM pr_links l
       WHERE link_id = ? AND unlinked_at IS NULL AND (connection_id IS NULL
         OR connection_id IN (
           SELECT connection_id FROM github_connections WHERE state = 'active'
         ))`,
    )
    .get(linkId);
  if (stored === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The pull request link was not found.",
    );
  return watchedLinkOf(stored);
};

/**
 * A link a person admitted to the poll: watched, or waited on by an armed
 * `pull_request` trigger. Admission counts these alone. The query uses l
 * for `pr_links`.
 */
const ADMITTED_SQL = `(l.watching = 1
  OR EXISTS (SELECT 1 FROM triggers t WHERE t.source = 'pull_request'
    AND t.target_key = l.link_id AND t.state = 'armed'
    AND t.origin <> 'default'))`;

/**
 * A link a poll reads: live, and admitted, or an unsettled pull request of
 * a Session that holds a delegated board task, which the poll follows
 * without waking the Session, in the room admitted links leave.
 */
const POLLED_LINK_SQL = `l.unlinked_at IS NULL AND (${ADMITTED_SQL}
  OR (coalesce(json_extract(l.observation_json, '$.state'), 'open') = 'open'
    AND ${delegatedSessionSql("l.session_id")}))`;

/**
 * Whether a person may admit a link to the poll: `ok` when it already is
 * or there is room, `full` past the Node's cap and `host_full` past the
 * host `gh`'s. A link polls once a minute whatever the count of triggers
 * that wait on it; the links a delegated task follows never take the room.
 */
export const pollRoomOf = (
  database: DatabaseSync,
  linkId: string,
): "full" | "host_full" | "ok" => {
  const polled = (where: string, ...values: readonly string[]) =>
    Number(
      database
        .prepare(
          `SELECT count(*) AS n FROM pr_links l
           WHERE l.unlinked_at IS NULL AND ${ADMITTED_SQL}${where}`,
        )
        .get(...values)?.n ?? 0,
    );
  if (polled(" AND link_id = ?", linkId) > 0) return "ok";
  if (polled("") >= MAX_WATCHED_LINKS) return "full";
  const host = database
    .prepare(
      "SELECT count(*) AS n FROM pr_links WHERE link_id = ? AND connection_id IS NULL",
    )
    .get(linkId)?.n;
  return Number(host ?? 0) > 0 &&
    polled(" AND l.connection_id IS NULL") >= MAX_HOST_WATCHED_LINKS
    ? "host_full"
    : "ok";
};

const targetRowSchema = Schema.Struct({
  projectId: Schema.NullOr(Schema.String),
  sessionId: Schema.String,
  unlinkedAt: Schema.NullOr(Schema.String),
});
const decodeTargetRow = Schema.decodeUnknownSync(targetRowSchema);

const pollsFull = (message: string) =>
  makeNodeRuntimeError(TRIGGER_LIMIT_ERROR_CODE, message);

/** Whether a live link belongs to the owner's Session or its Project. */
const isOwnLiveLink = (
  database: DatabaseSync,
  input: {
    readonly linkId: string;
    readonly ownerProjectId: null | string;
    readonly ownerSessionId: string;
  },
): boolean => {
  const row = database
    .prepare(
      `SELECT l.session_id AS sessionId, l.unlinked_at AS unlinkedAt,
        w.project_id AS projectId
      FROM pr_links l JOIN sessions s ON s.session_id = l.session_id
        JOIN workspaces w ON w.workspace_id = s.workspace_id
      WHERE l.link_id = ?`,
    )
    .get(input.linkId);
  if (row === undefined) return false;
  const link = decodeTargetRow(row);
  return (
    link.unlinkedAt === null &&
    (link.sessionId === input.ownerSessionId ||
      (input.ownerProjectId !== null &&
        link.projectId === input.ownerProjectId))
  );
};

/**
 * A Session may arm a `pull_request` trigger on a live link of its own or
 * of another Session of its Project on this Node; the Node refuses an
 * unknown link, an unlinked one and another Project's alike, so a refusal
 * reveals no link outside the Project. A link no one polls yet needs room
 * among the links the Node polls.
 */
export const requirePullRequestTarget = (
  database: DatabaseSync,
  input: {
    readonly linkId: string;
    readonly ownerProjectId: null | string;
    readonly ownerSessionId: string;
  },
): void => {
  if (!isOwnLiveLink(database, input))
    throw makeNodeRuntimeError(
      TRIGGER_TARGET_ERROR_CODE,
      "A pull_request trigger watches a live pull request link of its own Session's Project on this Node.",
    );
  const room = pollRoomOf(database, input.linkId);
  if (room === "full")
    throw pollsFull(
      `The Node polls at most ${String(MAX_WATCHED_LINKS)} pull requests; cancel a trigger on one or stop watching one first.`,
    );
  if (room === "host_full")
    throw pollsFull(
      `The Node polls at most ${String(MAX_HOST_WATCHED_LINKS)} pull requests through the host's gh; cancel a trigger on one or stop watching one first, or link through a GitHub App Connection.`,
    );
};

export const isPrLinkProjectArchived = (
  database: DatabaseSync,
  linkId: string,
): boolean =>
  database
    .prepare(
      `SELECT 1 FROM pr_links l WHERE link_id = ?
      AND ${archivedProjectForSessionSql("l.session_id")}`,
    )
    .get(linkId) !== undefined;

/**
 * The links one poll reads, through the host or an active Connection:
 * admitted ones first, then each oldest first. The host `gh`'s cap cuts
 * host links before the Node's cap cuts the rest, so a host link past its
 * cap never takes an App link's place; a link watched before a cap existed
 * waits.
 */
export const polledLinks = (database: DatabaseSync): readonly WatchedLink[] =>
  database
    .prepare(
      `WITH ranked AS (
         SELECT l.link_id AS ranked_id, ${ADMITTED_SQL} AS admitted,
           row_number() OVER (PARTITION BY l.connection_id IS NULL
             ORDER BY ${ADMITTED_SQL} DESC, l.created_at, l.link_id) AS place
         FROM pr_links l
         WHERE ${POLLED_LINK_SQL}
           AND NOT ${archivedProjectForSessionSql("l.session_id")}
           AND (l.connection_id IS NULL OR l.connection_id IN (
             SELECT connection_id FROM github_connections
             WHERE state = 'active')))
       SELECT ${LINK_COLUMNS}, ${INSTALLATION_COLUMNS}
       FROM ranked r JOIN pr_links l ON l.link_id = r.ranked_id
       WHERE l.connection_id IS NOT NULL OR r.place <= ?
       ORDER BY r.admitted DESC, l.created_at, l.link_id LIMIT ?`,
    )
    .all(MAX_HOST_WATCHED_LINKS, MAX_WATCHED_LINKS)
    .map(watchedLinkOf);

const decodePulls = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      linkId: Schema.String,
      number: Schema.Number,
      repository: Schema.String,
      state: Schema.String,
    }),
  ),
);

/** The Session's live pull requests a reading settled as merged, or that a poll reads now, each open until a reading says otherwise. */
const followedPullsOf = (
  database: DatabaseSync,
  sessionId: string,
): readonly FollowedPull[] => {
  const polled = new Set(polledLinks(database).map(({ link }) => link.linkId));
  return decodePulls(
    database
      .prepare(
        `SELECT link_id AS linkId, repository, number,
           coalesce(json_extract(observation_json, '$.state'), 'open') AS state
         FROM pr_links WHERE session_id = ? AND unlinked_at IS NULL
         ORDER BY created_at, link_id`,
      )
      .all(sessionId),
  ).filter(({ linkId, state }) => state === "merged" || polled.has(linkId));
};

/**
 * Settles the board tasks every Session holds by delegation against the
 * pull requests the Node polls for it and its goal, in the caller's
 * transaction: one Session's link, watch or trigger can push another's out
 * of the poll. `linked` names a Session's new pull request.
 */
export const reconcileBoardOf = (
  database: DatabaseSync,
  input: {
    readonly at: string;
    readonly linked?: {
      readonly number: number;
      readonly repository: string;
      readonly sessionId: string;
    };
  },
): void => {
  reconcileDelegatedTasks(database, {
    ...input,
    followed: (sessionId) => followedPullsOf(database, sessionId),
  });
};

export const listEventKeys = (
  database: DatabaseSync,
  linkId: string,
): ReadonlySet<string> =>
  new Set(
    database
      .prepare("SELECT event_key AS key FROM pr_events WHERE link_id = ?")
      .all(linkId)
      .map((row) => Schema.decodeUnknownSync(Schema.String)(row.key)),
  );

export type RecordedEvent = {
  readonly key: string;
  readonly kind: PrEvent["kind"];
  readonly wake: "delivered" | "skipped";
};

/** One change of what `pr.status` answers for a Session: the link it came from and when. */
export type PrStatusChange = {
  readonly linkId: string;
  readonly recordedAt: string;
  readonly sessionId: string;
};

/**
 * Signals the change in the caller's transaction, on the Session's own stream:
 * the link's stream keeps the revision `pr.watch` compares. The record names
 * the Session and holds no reading; a client reads `pr.status` again.
 */
export const signalPrStatus = (
  database: DatabaseSync,
  { linkId, recordedAt, sessionId }: PrStatusChange,
): void => {
  appendDerivedEvent(database, {
    aggregateId: sessionId,
    aggregateType: SESSION_PR_AGGREGATE_TYPE,
    kind: "pr.status.changed",
    payloadJson: JSON.stringify({ linkId }),
    recordedAt,
  });
};

const decodeSessionOfLink = Schema.decodeUnknownSync(
  Schema.Struct({ sessionId: Schema.String }),
);

/** The Session of the link that matches `condition`, or nothing when none does. */
const sessionWhere = (
  database: DatabaseSync,
  condition: string,
  ...values: readonly string[]
): string | undefined => {
  const row = database
    .prepare(`SELECT session_id AS sessionId FROM pr_links WHERE ${condition}`)
    .get(...values);
  return row === undefined ? undefined : decodeSessionOfLink(row).sessionId;
};

/**
 * Remembers each event once; one the link already holds keeps its first
 * outcome. A new event moves the wake counts `pr.status` shows, so it signals
 * the Session; events the link already held signal nothing.
 */
export const insertEvents = (
  database: DatabaseSync,
  input: {
    readonly events: readonly RecordedEvent[];
    readonly linkId: string;
    readonly now: string;
  },
): void => {
  const { events, linkId, now } = input;
  const insert = database.prepare(
    `INSERT OR IGNORE INTO pr_events(link_id, event_key, kind, wake, recorded_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const added = events.filter(
    (event) =>
      insert.run(linkId, event.key, event.kind, event.wake, now).changes > 0,
  );
  const sessionId =
    added.length === 0
      ? undefined
      : sessionWhere(database, "link_id = ?", linkId);
  if (sessionId !== undefined)
    signalPrStatus(database, { linkId, recordedAt: now, sessionId });
};

/** A reading differs when it follows a failure or holds another value in any field but its time. */
const READING_DIFFERS = `link_id = ? AND (poll_error IS NOT NULL
  OR json_remove(observation_json, '$.observedAt') IS NOT json_remove(?, '$.observedAt'))`;
const FAILURE_DIFFERS = "link_id = ? AND poll_error IS NOT ?";

/**
 * What the last poll read, or why it could not; a reading clears an earlier
 * failure. Every poll moves the reading's time, so that alone signals
 * nothing: the Session's stream moves when the state, the merge state, the
 * head, a check count, the address or the failure changes.
 */
export const writeObservation = (
  database: DatabaseSync,
  { linkId, recordedAt }: Omit<PrStatusChange, "sessionId">,
  outcome: { readonly observation: unknown } | { readonly pollError: string },
): void => {
  const reads = "observation" in outcome;
  const value = reads ? JSON.stringify(outcome.observation) : outcome.pollError;
  const sessionId = sessionWhere(
    database,
    reads ? READING_DIFFERS : FAILURE_DIFFERS,
    linkId,
    value,
  );
  database
    .prepare(
      reads
        ? "UPDATE pr_links SET observation_json = ?, poll_error = NULL WHERE link_id = ?"
        : "UPDATE pr_links SET poll_error = ? WHERE link_id = ?",
    )
    .run(value, linkId);
  if (sessionId === undefined) return;
  signalPrStatus(database, { linkId, recordedAt, sessionId });
  if (reads) reconcileBoardOf(database, { at: recordedAt });
};

/** Which pull requests of which repository, as the Sessions of which Workspace linked them. */
export type LinkedSessionsQuery = {
  readonly numbers: readonly number[];
  readonly repository: string;
  readonly workspaceId: string;
};

/**
 * The Session of the Workspace that linked each of a repository's pull
 * requests by number, the latest link when more than one Session did; an
 * unlinked one names none. The repository name matches without regard to
 * case, as GitHub's does.
 */
export const linkedSessionsOf = (
  database: DatabaseSync,
  { numbers, repository, workspaceId }: LinkedSessionsQuery,
): ReadonlyMap<number, string> => {
  if (numbers.length === 0) return new Map();
  const rows = database
    .prepare(
      `SELECT number, session_id AS sessionId FROM pr_links
       WHERE repository = ? COLLATE NOCASE AND unlinked_at IS NULL
         AND number IN (SELECT value FROM json_each(?))
         AND session_id IN (SELECT session_id FROM sessions WHERE workspace_id = ?)
       ORDER BY created_at, link_id`,
    )
    .all(repository, JSON.stringify(numbers), workspaceId);
  return new Map(
    rows.flatMap((row) =>
      typeof row.number === "number" && typeof row.sessionId === "string"
        ? [[row.number, row.sessionId] as const]
        : [],
    ),
  );
};
