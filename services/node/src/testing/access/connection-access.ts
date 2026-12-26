import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import type { NodeDatabaseResource } from "../../storage/database/index.js";

export type TestGrantScope = {
  readonly id: string;
  readonly kind: "project" | "workspace";
};

type ProjectGrant = {
  readonly actorId: string;
  readonly connectionId: string;
  /** `false` revokes the grant; the default offers the account. */
  readonly granted?: boolean;
  readonly projectId: string;
};

type ProjectPool = {
  readonly actorId: string;
  readonly members: readonly string[];
  readonly mode: "off" | "rotate" | "single";
  readonly projectId: string;
};

const FIXTURE_TIME = "2026-10-01T00:00:00.000Z";

const hashId = (prefix: string, ...parts: readonly string[]): string =>
  `${prefix}_${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32)}`;

/** Offers or revokes an account for a Project through the preview and confirmation an operator uses. */
export const grantConnectionToProject = (
  database: Pick<NodeDatabaseResource, "executeConnectionRequest">,
  input: ProjectGrant,
) =>
  Effect.gen(function* () {
    const { actorId, connectionId, granted = true, projectId } = input;
    const parameters = {
      commandId: `command_${String(granted)}_${connectionId}_${projectId}`,
      connectionId,
      granted,
      scope: { id: projectId, kind: "project" as const },
    };
    const preview = yield* database.executeConnectionRequest(actorId, {
      method: "connection.grant.set.preview",
      parameters,
    });
    if (preview.method !== "connection.grant.set.preview")
      return yield* Effect.die("A grant preview was expected.");
    yield* database.executeConnectionRequest(actorId, {
      method: "connection.grant.set.confirm",
      parameters: {
        ...parameters,
        expectedRevision: preview.expectedRevision,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
  });

/** Sets a Project's pool through the preview and confirmation an operator uses. */
export const setProjectPool = (
  database: Pick<NodeDatabaseResource, "executeConnectionRequest">,
  input: ProjectPool,
) =>
  Effect.gen(function* () {
    const { actorId, members, mode, projectId } = input;
    const parameters = {
      commandId: `command_${hashId("pool", projectId, mode, ...members)}`,
      members,
      mode,
      scope: { id: projectId, kind: "project" as const },
    };
    const preview = yield* database.executeConnectionRequest(actorId, {
      method: "connection.pool.set.preview",
      parameters,
    });
    if (preview.method !== "connection.pool.set.preview")
      return yield* Effect.die("A pool preview was expected.");
    yield* database.executeConnectionRequest(actorId, {
      method: "connection.pool.set.confirm",
      parameters: {
        ...parameters,
        expectedRevision: preview.expectedRevision,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
  });

/** Inserts an enabled account with a Maia-managed root and returns its ID. */
/** The config root kind and path a seeded account stores; a system-default root has no path. */
const accountRoot = (
  name: string,
  systemDefault: boolean,
): readonly [string, string] =>
  systemDefault
    ? ["system-default", ""]
    : ["maia-managed", `/private/accounts/${name}`];

type TestConnectionOptions = {
  readonly createdAt?: string;
  readonly executor?: "claude-code" | "codex-cli";
  readonly maxConcurrentSessions?: number;
  /** The account runs on the user's own vendor configuration. */
  readonly systemDefault?: boolean;
};

export const seedTestConnection = (
  database: DatabaseSync,
  name: string,
  {
    createdAt = FIXTURE_TIME,
    executor = "codex-cli",
    maxConcurrentSessions = 2,
    systemDefault = false,
  }: TestConnectionOptions = {},
): string => {
  const connectionId = `connection_${name.replaceAll("-", "_")}`;
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
         config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULLIF(?, ''), 'enabled', ?, 1, ?, ?)`,
    )
    .run(
      connectionId,
      name,
      executor,
      ...accountRoot(name, systemDefault),
      maxConcurrentSessions,
      createdAt,
      createdAt,
    );
  return connectionId;
};

/** Offers an account to a scope the way a confirmed grant does, without the preview. */
export const grantTestConnection = (
  database: DatabaseSync,
  connectionId: string,
  scope: TestGrantScope,
): void => {
  const grantId = hashId("grant", connectionId, scope.kind, scope.id);
  database
    .prepare(
      `INSERT INTO connection_grants(grant_id, connection_id, scope_kind, scope_id,
         state, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`,
    )
    .run(
      grantId,
      connectionId,
      scope.kind,
      scope.id,
      FIXTURE_TIME,
      FIXTURE_TIME,
    );
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('connection_grant', ?, 1)`,
    )
    .run(grantId);
};

/** Offers each listed account to one scope. */
export const grantTestConnections = (
  database: DatabaseSync,
  connectionIds: readonly string[],
  scope: TestGrantScope,
): void => {
  connectionIds.forEach((connectionId) => {
    grantTestConnection(database, connectionId, scope);
  });
};

/** Sets a scope's pool the way a confirmed pool change does, without the preview. */
export const poolTestConnections = (
  database: DatabaseSync,
  scope: TestGrantScope,
  pool: {
    readonly members: readonly string[];
    readonly mode: "off" | "rotate" | "single";
  },
): void => {
  const poolId = hashId("pool", scope.kind, scope.id);
  database
    .prepare(
      `INSERT INTO connection_pools(pool_id, scope_kind, scope_id, mode,
         revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(poolId, scope.kind, scope.id, pool.mode, FIXTURE_TIME, FIXTURE_TIME);
  const insert = database.prepare(
    "INSERT INTO connection_pool_members(pool_id, connection_id) VALUES (?, ?)",
  );
  pool.members.forEach((connectionId) => {
    insert.run(poolId, connectionId);
  });
};
