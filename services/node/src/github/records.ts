import type { DatabaseSync } from "node:sqlite";

import {
  type GithubConnection,
  githubConnectionSchema,
  type PrLink,
  prLinkSchema,
  SESSION_PR_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { appendDerivedEvent } from "../storage/journal/index.js";

import type { PrEvent } from "./events.js";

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
    WHERE owner.connection_id = pr_links.connection_id) AS appId,
  (SELECT installation_id FROM github_connections AS owner
    WHERE owner.connection_id = pr_links.connection_id) AS installationId`;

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
       FROM pr_links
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

/** The links a poll reads: watching, through the host or an active Connection, oldest first. */
export const listWatchedLinks = (
  database: DatabaseSync,
  limit: number,
): readonly WatchedLink[] =>
  database
    .prepare(
      `SELECT ${LINK_COLUMNS}, ${INSTALLATION_COLUMNS}
       FROM pr_links
       WHERE watching = 1 AND (connection_id IS NULL OR connection_id IN (
         SELECT connection_id FROM github_connections WHERE state = 'active'
       ))
       ORDER BY created_at, link_id LIMIT ?`,
    )
    .all(limit)
    .map(watchedLinkOf);

/** The links in order, with no host link past the first `cap`; a link watched before the cap existed waits. */
export const withinHostCap = (
  links: readonly WatchedLink[],
  cap: number,
): readonly WatchedLink[] => {
  const beyond = new Set(
    links.filter(({ app }) => app === undefined).slice(cap),
  );
  return links.filter((link) => !beyond.has(link));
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
  if (sessionId !== undefined)
    signalPrStatus(database, { linkId, recordedAt, sessionId });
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
