import type { DatabaseSync } from "node:sqlite";

import {
  type GithubConnection,
  githubConnectionSchema,
  type PrLink,
  prLinkSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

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
  connectionId: Schema.String,
  createdAt: Schema.String,
  linkId: Schema.String,
  number: Schema.Number,
  observationJson: Schema.NullOr(Schema.String),
  pollError: Schema.NullOr(Schema.String),
  repository: Schema.String,
  revision: Schema.Number,
  sessionId: Schema.String,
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
  observation_json AS observationJson, poll_error AS pollError`;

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
/** The last reading as stored; the status result schema validates its shape. */
export const observationFromJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const storedLinkOf = (row: typeof linkRowSchema.Type): StoredLink => ({
  link: prLinkSchema.parse({
    allowedAuthors: allowedAuthorsFromJson(row.allowedAuthorsJson),
    connectionId: row.connectionId,
    createdAt: row.createdAt,
    linkId: row.linkId,
    number: row.number,
    repository: row.repository,
    revision: String(row.revision),
    sessionId: row.sessionId,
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

/** A watched link with what the Node needs to read it: its installation, never a key. */
export type WatchedLink = {
  readonly appId: number;
  readonly installationId: number;
  readonly link: PrLink;
};

const watchedRowSchema = Schema.Struct({
  ...linkRowSchema.fields,
  appId: Schema.Number,
  installationId: Schema.Number,
});
const decodeWatchedRow = Schema.decodeUnknownSync(watchedRowSchema, {
  onExcessProperty: "error",
});

/** The links a poll reads: watching, on an active Connection, oldest first. */
export const listWatchedLinks = (
  database: DatabaseSync,
  limit: number,
): readonly WatchedLink[] =>
  database
    .prepare(
      `SELECT ${LINK_COLUMNS},
         (SELECT app_id FROM github_connections AS owner
           WHERE owner.connection_id = pr_links.connection_id) AS appId,
         (SELECT installation_id FROM github_connections AS owner
           WHERE owner.connection_id = pr_links.connection_id) AS installationId
       FROM pr_links
       WHERE watching = 1 AND connection_id IN (
         SELECT connection_id FROM github_connections WHERE state = 'active'
       )
       ORDER BY created_at, link_id LIMIT ?`,
    )
    .all(limit)
    .map((stored) => {
      const row = decodeWatchedRow(stored);
      return {
        appId: row.appId,
        installationId: row.installationId,
        link: storedLinkOf(row).link,
      };
    });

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
  readonly kind: "check_failed" | "comment" | "conflict";
  readonly wake: "delivered" | "skipped";
};

/** Remembers each event once; one the link already holds keeps its first outcome. */
export const insertEvents = (
  database: DatabaseSync,
  input: {
    readonly events: readonly RecordedEvent[];
    readonly linkId: string;
    readonly now: string;
  },
): void => {
  const insert = database.prepare(
    `INSERT OR IGNORE INTO pr_events(link_id, event_key, kind, wake, recorded_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  input.events.forEach((event) => {
    insert.run(input.linkId, event.key, event.kind, event.wake, input.now);
  });
};

/** What the last poll read, or why it could not; a reading clears an earlier failure. */
export const writeObservation = (
  database: DatabaseSync,
  linkId: string,
  outcome: { readonly observation: unknown } | { readonly pollError: string },
): void => {
  if ("observation" in outcome)
    database
      .prepare(
        "UPDATE pr_links SET observation_json = ?, poll_error = NULL WHERE link_id = ?",
      )
      .run(JSON.stringify(outcome.observation), linkId);
  else
    database
      .prepare("UPDATE pr_links SET poll_error = ? WHERE link_id = ?")
      .run(outcome.pollError, linkId);
};
