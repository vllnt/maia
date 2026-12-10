import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  connectionGithubCreateResultSchema,
  connectionGithubRevokeResultSchema,
  type GithubConnection,
  githubConnectionSchema,
  MAX_PR_LINKS_PER_SESSION,
  type PrLink,
  prLinkResultSchema,
  prLinkSchema,
  prUnlinkResultSchema,
  prWatchResultSchema,
  pullRequestOfUrl,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  GITHUB_CONNECTION_AGGREGATE,
  type GithubMutationRequest,
  type GithubStoreContext,
  PR_LINK_AGGREGATE,
} from "./contract.js";
import { MAX_HOST_WATCHED_LINKS, MAX_WATCHED_LINKS } from "./policy.js";
import {
  pollRoomOf,
  type PrStatusChange,
  reconcileBoardOf,
  requireConnection,
  requireLink,
  requireSession,
  signalPrStatus,
} from "./records.js";
import { endPullRequestTriggers } from "./wake/index.js";

type Prepared = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly apply: () => void;
  readonly eventPayload: Readonly<Record<string, unknown>>;
  readonly eventType: string;
  readonly expectedRevision: bigint;
  /** What the command's result and receipt keep: the record, never a key. */
  readonly record:
    { readonly connection: GithubConnection } | { readonly link: PrLink };
};

/** The parameters that name each change, never the App's private key. */
const IDENTITY_FIELDS = {
  ["connection.github.create"]: ["name", "appId", "installationId"],
  ["connection.github.revoke"]: ["connectionId", "expectedRevision"],
  ["pr.link"]: ["connectionId", "sessionId", "repository", "number", "url"],
  ["pr.unlink"]: ["linkId", "expectedRevision"],
  ["pr.watch"]: ["linkId", "expectedRevision", "watching", "allowedAuthors"],
} as const satisfies Record<GithubMutationRequest["method"], readonly string[]>;

/** GitHub names are case-insensitive, so a retry that differs in case is the same request. */
const CASE_INSENSITIVE: ReadonlySet<string> = new Set([
  "allowedAuthors",
  "repository",
]);

const lowered = (value: unknown): unknown => {
  if (typeof value === "string") return value.toLowerCase();
  return Array.isArray(value) ? value.map(lowered) : value;
};

/**
 * What a request names, without the App's private key: the journal keeps no
 * derivative of it, so a retried command id replays the first result.
 */
const canonicalInput = (request: GithubMutationRequest): readonly unknown[] => {
  const parameters: Readonly<Record<string, unknown>> = request.parameters;
  return [
    request.parameters.commandId,
    ...IDENTITY_FIELDS[request.method].map((field) =>
      CASE_INSENSITIVE.has(field)
        ? lowered(parameters[field])
        : parameters[field],
    ),
  ];
};

export const githubCommandIdentity = (
  actorId: string,
  request: GithubMutationRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.github/command/v1",
        actorId,
        request.method,
        canonicalInput(request),
      ]),
    )
    .digest("hex"),
});

const stale = (what: string) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The ${what} changed since the expected revision.`,
    true,
  );

const nextRevision = (revision: string): string =>
  (BigInt(revision) + 1n).toString();

type Input<TMethod extends GithubMutationRequest["method"]> = Extract<
  GithubMutationRequest,
  { readonly method: TMethod }
>["parameters"];

const preparedConnection = (
  connection: GithubConnection,
  change: Pick<Prepared, "apply" | "eventPayload" | "eventType"> & {
    readonly expectedRevision: bigint;
  },
): Prepared => ({
  ...change,
  aggregateId: connection.connectionId,
  aggregateType: GITHUB_CONNECTION_AGGREGATE,
  record: { connection },
});

const preparedLink = (
  link: PrLink,
  change: Pick<Prepared, "apply" | "eventPayload" | "eventType"> & {
    readonly expectedRevision: bigint;
  },
): Prepared => ({
  ...change,
  aggregateId: link.linkId,
  aggregateType: PR_LINK_AGGREGATE,
  record: { link },
});

const requireUniqueName = (context: GithubStoreContext, name: string): void => {
  const clash = context.database
    .prepare("SELECT 1 AS found FROM github_connections WHERE name = ?")
    .get(name);
  if (clash !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A GitHub Connection with this name exists already.",
    );
};

const insertConnection = (
  database: DatabaseSync,
  connection: GithubConnection,
): void => {
  database
    .prepare(
      `INSERT INTO github_connections(
         connection_id, name, app_id, installation_id, state, revision, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`,
    )
    .run(
      connection.connectionId,
      connection.name,
      connection.appId,
      connection.installationId,
      connection.createdAt,
      connection.updatedAt,
    );
};

const prepareCreation = (
  context: GithubStoreContext,
  input: Input<"connection.github.create">,
): Prepared => {
  requireUniqueName(context, input.name);
  const connection = githubConnectionSchema.parse({
    appId: input.appId,
    connectionId: context.newId("githubconn"),
    createdAt: context.now,
    installationId: input.installationId,
    name: input.name,
    revision: "1",
    state: "active",
    updatedAt: context.now,
  });
  return preparedConnection(connection, {
    apply: () => {
      insertConnection(context.database, connection);
    },
    eventPayload: {
      appId: connection.appId,
      connectionId: connection.connectionId,
      installationId: connection.installationId,
      name: connection.name,
    },
    eventType: "connection.github.created",
    expectedRevision: 0n,
  });
};

const requireRevocable = (
  current: GithubConnection,
  expectedRevision: string,
): void => {
  if (current.revision !== expectedRevision) throw stale("GitHub Connection");
  if (current.state === "revoked")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The GitHub Connection is revoked already.",
    );
};

const markRevoked = (
  database: DatabaseSync,
  connection: GithubConnection,
  expectedRevision: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE github_connections SET state = 'revoked', revision = revision + 1, updated_at = ?
       WHERE connection_id = ? AND revision = ?`,
    )
    .run(
      connection.updatedAt,
      connection.connectionId,
      Number(expectedRevision),
    );
  if (changed.changes !== 1) throw stale("GitHub Connection");
};

const prepareRevocation = (
  context: GithubStoreContext,
  input: Input<"connection.github.revoke">,
): Prepared => {
  const current = requireConnection(context.database, input.connectionId);
  requireRevocable(current, input.expectedRevision);
  const connection = githubConnectionSchema.parse({
    ...current,
    revision: nextRevision(current.revision),
    state: "revoked",
    updatedAt: context.now,
  });
  return preparedConnection(connection, {
    apply: () => {
      markRevoked(context.database, connection, current.revision);
    },
    eventPayload: {
      connectionId: connection.connectionId,
      name: connection.name,
    },
    eventType: "connection.github.revoked",
    expectedRevision: BigInt(current.revision),
  });
};

/**
 * A link through a Connection needs one that can still read, so a refusal
 * names it. A link without one reads through the host's `gh` CLI, which the
 * application checks before the store.
 */
const requireActive = (
  database: DatabaseSync,
  connectionId: string | undefined,
  action: string,
): void => {
  if (connectionId === undefined) return;
  const connection = requireConnection(database, connectionId);
  if (connection.state !== "active")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `The GitHub Connection ${connection.name} (${connection.connectionId}) is revoked; create a new one before you ${action}.`,
    );
};

const countOf = (
  context: GithubStoreContext,
  sql: string,
  ...values: readonly (number | string)[]
): number => Number(context.database.prepare(sql).get(...values)?.n ?? 0);

type LinkTarget = { readonly number: number; readonly repository: string };

/** The pull request a link names: by its address on github.com, or by its repository and number. */
const targetOfLink = (input: Input<"pr.link">): LinkTarget => {
  const { number, repository, url } = input;
  const named =
    repository === undefined || number === undefined
      ? undefined
      : { number, repository };
  const target = url === undefined ? named : pullRequestOfUrl(url);
  if (target === undefined)
    throw makeNodeRuntimeError(
      "frame_invalid",
      "Name the pull request by its address, or by its repository and number.",
    );
  return target;
};

/** A Session's live links stay within the cap; an unlinked one frees its place. */
const requireRoomForLink = (
  context: GithubStoreContext,
  sessionId: string,
  { number, repository }: LinkTarget,
): void => {
  const linked = countOf(
    context,
    "SELECT count(*) AS n FROM pr_links WHERE session_id = ? AND unlinked_at IS NULL",
    sessionId,
  );
  if (linked >= MAX_PR_LINKS_PER_SESSION)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `A Session links at most ${String(MAX_PR_LINKS_PER_SESSION)} pull requests.`,
    );
  const same = countOf(
    context,
    "SELECT count(*) AS n FROM pr_links WHERE session_id = ? AND repository = ? COLLATE NOCASE AND number = ? AND unlinked_at IS NULL",
    sessionId,
    repository,
    number,
  );
  if (same > 0)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "This pull request is linked to the Session already.",
    );
};

/** A link or a watch change moves what `pr.status` answers for the link's Session. */
const statusChangeOf = (
  context: GithubStoreContext,
  link: PrLink,
): PrStatusChange => ({
  linkId: link.linkId,
  recordedAt: context.now,
  sessionId: link.sessionId,
});

const insertLink = (database: DatabaseSync, link: PrLink): void => {
  database
    .prepare(
      `INSERT INTO pr_links(
         link_id, connection_id, session_id, repository, number,
         allowed_authors_json, watching, revision, created_at, updated_at
       ) VALUES (?, NULLIF(?, ''), ?, ?, ?, '[]', 0, 1, ?, ?)`,
    )
    .run(
      link.linkId,
      link.connectionId ?? "",
      link.sessionId,
      link.repository,
      link.number,
      link.createdAt,
      link.updatedAt,
    );
};

const newLink = (
  context: GithubStoreContext,
  input: Input<"pr.link">,
  target: LinkTarget,
) =>
  prLinkSchema.parse({
    allowedAuthors: [],
    ...(input.connectionId === undefined
      ? {}
      : { connectionId: input.connectionId }),
    createdAt: context.now,
    linkId: context.newId("prlink"),
    number: target.number,
    repository: target.repository,
    revision: "1",
    sessionId: input.sessionId,
    updatedAt: context.now,
    watching: false,
  });

/** A link, unlink or watch change moves what the board's delegated tasks follow; a new link adds its reply. */
const reconcileBoard = (
  context: GithubStoreContext,
  link: PrLink,
  isNew = false,
): void => {
  reconcileBoardOf(context.database, {
    at: context.now,
    ...(isNew ? { linked: link } : {}),
    sessionId: link.sessionId,
  });
};

const prepareLink = (
  context: GithubStoreContext,
  input: Input<"pr.link">,
): Prepared => {
  const target = targetOfLink(input);
  requireActive(context.database, input.connectionId, "link a pull request");
  requireSession(context.database, input.sessionId);
  requireRoomForLink(context, input.sessionId, target);
  const link = newLink(context, input, target);
  return preparedLink(link, {
    apply: () => {
      insertLink(context.database, link);
      signalPrStatus(context.database, statusChangeOf(context, link));
      reconcileBoard(context, link, true);
    },
    eventPayload: {
      connectionId: link.connectionId,
      linkId: link.linkId,
      number: link.number,
      repository: link.repository,
      sessionId: link.sessionId,
    },
    eventType: "pr.linked",
    expectedRevision: 0n,
  });
};

/**
 * Watching needs a Connection that can read and, for a link no one polls
 * yet, a free place among the links the Node polls: watched links and links
 * an armed `pull_request` trigger waits on count alike. The host's `gh`
 * shares the person's rate limit, so it polls fewer pull requests than an
 * App.
 */
const requireWatchable = (context: GithubStoreContext, current: PrLink) => {
  requireActive(
    context.database,
    current.connectionId,
    "watch this pull request",
  );
  const room = pollRoomOf(context.database, current.linkId);
  if (room === "full")
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The Node polls at most ${String(MAX_WATCHED_LINKS)} pull requests, watched, waited on by a trigger or followed for a delegated task; stop watching one or cancel its triggers first.`,
    );
  if (room === "host_full")
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The Node polls at most ${String(MAX_HOST_WATCHED_LINKS)} pull requests through the host's gh, whose sign-in shares one hourly rate limit; stop watching one or cancel its triggers first, or link through a GitHub App Connection.`,
    );
};

const updateWatch = (
  database: DatabaseSync,
  link: PrLink,
  expectedRevision: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE pr_links SET watching = ?, allowed_authors_json = ?,
         revision = revision + 1, updated_at = ?
       WHERE link_id = ? AND revision = ?`,
    )
    .run(
      link.watching ? 1 : 0,
      JSON.stringify(link.allowedAuthors),
      link.updatedAt,
      link.linkId,
      Number(expectedRevision),
    );
  if (changed.changes !== 1) throw stale("pull request link");
};

/** The link at the expected revision; an unlinked one takes no further change. */
const requireLiveLink = (
  context: GithubStoreContext,
  input: { readonly expectedRevision: string; readonly linkId: string },
): PrLink => {
  const current = requireLink(context.database, input.linkId);
  if (current.revision !== input.expectedRevision)
    throw stale("pull request link");
  if (current.unlinkedAt !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The pull request is unlinked already; link it again to follow it.",
    );
  return current;
};

const markUnlinked = (
  database: DatabaseSync,
  link: PrLink,
  expectedRevision: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE pr_links SET unlinked_at = ?, watching = 0,
         revision = revision + 1, updated_at = ?
       WHERE link_id = ? AND revision = ? AND unlinked_at IS NULL`,
    )
    .run(
      link.unlinkedAt ?? link.updatedAt,
      link.updatedAt,
      link.linkId,
      Number(expectedRevision),
    );
  if (changed.changes !== 1) throw stale("pull request link");
};

/**
 * Ends a link: the Node stops watching and showing it, keeps its row, events
 * and receipts, and lets the Session link the pull request again.
 */
const prepareUnlink = (
  context: GithubStoreContext,
  input: Input<"pr.unlink">,
): Prepared => {
  const current = requireLiveLink(context, input);
  const link = prLinkSchema.parse({
    ...current,
    revision: nextRevision(current.revision),
    unlinkedAt: context.now,
    updatedAt: context.now,
    watching: false,
  });
  return preparedLink(link, {
    apply: () => {
      markUnlinked(context.database, link, current.revision);
      endPullRequestTriggers(context.database, {
        linkId: link.linkId,
        reason: "pr_unlinked",
        recordedAt: context.now,
      });
      signalPrStatus(context.database, statusChangeOf(context, link));
      reconcileBoard(context, link);
    },
    eventPayload: { linkId: link.linkId, sessionId: link.sessionId },
    eventType: "pr.unlinked",
    expectedRevision: BigInt(current.revision),
  });
};

const prepareWatch = (
  context: GithubStoreContext,
  input: Input<"pr.watch">,
): Prepared => {
  const current = requireLiveLink(context, input);
  if (input.watching) requireWatchable(context, current);
  const link = prLinkSchema.parse({
    ...current,
    allowedAuthors: input.allowedAuthors.map((author) => author.toLowerCase()),
    revision: nextRevision(current.revision),
    updatedAt: context.now,
    watching: input.watching,
  });
  return preparedLink(link, {
    apply: () => {
      updateWatch(context.database, link, current.revision);
      signalPrStatus(context.database, statusChangeOf(context, link));
      reconcileBoard(context, link);
    },
    eventPayload: {
      linkId: link.linkId,
      sessionId: link.sessionId,
      watching: link.watching,
    },
    eventType: "pr.watch.changed",
    expectedRevision: BigInt(current.revision),
  });
};

const prepare = (
  context: GithubStoreContext,
  request: GithubMutationRequest,
): Prepared => {
  switch (request.method) {
    case "connection.github.create":
      return prepareCreation(context, request.parameters);
    case "connection.github.revoke":
      return prepareRevocation(context, request.parameters);
    case "pr.link":
      return prepareLink(context, request.parameters);
    case "pr.unlink":
      return prepareUnlink(context, request.parameters);
    case "pr.watch":
      return prepareWatch(context, request.parameters);
  }
};

const journalInput = (
  identity: ReturnType<typeof githubCommandIdentity>,
  prepared: Prepared,
): PersistedCommand => ({
  ...identity,
  aggregateId: prepared.aggregateId,
  aggregateType: prepared.aggregateType,
  eventPayloadJson: JSON.stringify(prepared.eventPayload),
  eventType: prepared.eventType,
  expectedRevision: prepared.expectedRevision,
  resultJson: JSON.stringify(prepared.record),
  targetId: prepared.aggregateId,
  targetType: prepared.aggregateType,
});

const storedRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** What every result carries: the receipt and the stored record, which holds no key. */
const commonFields = (
  request: GithubMutationRequest,
  persisted: PersistedCommandResult,
) => {
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  return {
    commandId: request.parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: request.method,
    receipt: commandReceiptFromPersisted(
      request.parameters.commandId,
      persisted,
    ),
    ...storedRecord(persisted.resultJson),
  };
};

const resultFromCommand = (
  request: GithubMutationRequest,
  persisted: PersistedCommandResult,
) => {
  const common = commonFields(request, persisted);
  switch (request.method) {
    // The store never sees the key; the application replaces `keyCustody`
    // with what the secret store did before the result leaves the Node.
    case "connection.github.create":
      return connectionGithubCreateResultSchema.parse({
        ...common,
        keyCustody: "stored",
      });
    case "connection.github.revoke":
      return connectionGithubRevokeResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
      });
    case "pr.link":
      return prLinkResultSchema.parse(common);
    case "pr.unlink":
      return prUnlinkResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
      });
    case "pr.watch":
      return prWatchResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
      });
  }
};

/** The first result of a command id already used, or none; it checks and changes nothing else. */
export const replayGithubMutation = (
  context: Pick<GithubStoreContext, "actorId" | "database">,
  request: GithubMutationRequest,
) => {
  const identity = githubCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  return existing === undefined
    ? undefined
    : resultFromCommand(request, existing);
};

/** Journals one change with its receipt and event; a command id already used returns its first result. */
export const mutateGithub = (
  context: GithubStoreContext,
  request: GithubMutationRequest,
) => {
  const identity = githubCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined) return resultFromCommand(request, existing);
  const prepared = prepare(context, request);
  return resultFromCommand(
    request,
    commitCommandWithMutation({
      database: context.database,
      input: journalInput(identity, prepared),
      mutate: prepared.apply,
      recordedAt: context.now,
    }),
  );
};
