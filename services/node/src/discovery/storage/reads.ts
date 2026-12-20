import type { DatabaseSync } from "node:sqlite";

import { EXECUTOR_IDS, type VendorExecutorId } from "@maiaos/protocol";
import { Schema } from "effect";

import { HANDOFF_FROM_SQL } from "../../session/handoff/index.js";

import {
  type AdoptionTargetRow,
  type MaiaKnowledge,
  nativeKey,
  type SessionAccount,
  type SessionNativeIdentity,
  type SessionTurnKey,
  type SystemDefaultConnection,
} from "./model.js";

const decodeRows = <TValue, TEncoded>(
  schema: Schema.Codec<TValue, TEncoded>,
  rows: readonly unknown[],
): readonly TValue[] =>
  rows.map((row) => Schema.decodeUnknownSync(schema)(row));

const executorSchema = Schema.Literals([
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
]);

const ownedSchema = Schema.Struct({
  executor: executorSchema,
  nativeId: Schema.String,
});

/**
 * Native IDs of the executor Sessions Maia runs, adopted ones included. A
 * detached Session gave its native session up, so it holds none.
 */
const readOwned = (database: DatabaseSync) =>
  decodeRows(
    ownedSchema,
    database
      .prepare(
        `SELECT binding.executor AS executor,
           activation.runtime_thread_id AS nativeId
         FROM session_runtime_activations AS activation
         JOIN session_current_binding AS binding
           ON binding.session_id = activation.session_id
         WHERE activation.runtime_thread_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM session_detachments
             WHERE session_detachments.session_id = activation.session_id
           )`,
      )
      .all(),
  );

const readAdoptions = (database: DatabaseSync) =>
  decodeRows(
    Schema.Struct({
      executor: executorSchema,
      nativeId: Schema.String,
      sessionId: Schema.String,
    }),
    database
      .prepare(
        `SELECT executor, native_id AS nativeId, session_id AS sessionId
         FROM session_adoptions`,
      )
      .all(),
  );

const readRepositories = (database: DatabaseSync) =>
  decodeRows(
    Schema.Struct({ common: Schema.String, projectId: Schema.String }),
    database
      .prepare(
        `SELECT git_common_directory AS common, project_id AS projectId
         FROM repositories ORDER BY sequence`,
      )
      .all(),
  );

export const readKnowledge = (database: DatabaseSync): MaiaKnowledge => {
  const owned = readOwned(database);
  const adoptions = readAdoptions(database);
  const repositories = readRepositories(database);
  return {
    adoptions: new Map(
      adoptions.map((row) => [
        nativeKey(row.executor, row.nativeId),
        row.sessionId,
      ]),
    ),
    maiaNativeKeys: new Set(
      owned.map((row) => nativeKey(row.executor, row.nativeId)),
    ),
    projectsByCommonDirectory: new Map(
      repositories.map((row) => [row.common, row.projectId]),
    ),
  };
};

const targetSchema = Schema.Struct({
  checkoutPath: Schema.String,
  gitCommonDirectory: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  workspaceId: Schema.String,
});

export const readTarget = (
  database: DatabaseSync,
  workspaceId: string,
): AdoptionTargetRow | undefined => {
  const row = database
    .prepare(
      `SELECT workspaces.workspace_id AS workspaceId,
         workspaces.project_id AS projectId,
         projects.name AS projectName,
         workspace_checkouts.path AS checkoutPath,
         repositories.git_common_directory AS gitCommonDirectory
       FROM workspaces
       JOIN projects ON projects.project_id = workspaces.project_id
       JOIN workspace_checkouts
         ON workspace_checkouts.workspace_id = workspaces.workspace_id
         AND workspace_checkouts.role = 'primary'
         AND workspace_checkouts.state = 'ready'
       JOIN repositories
         ON repositories.repository_id = workspace_checkouts.repository_id
       WHERE workspaces.workspace_id = ? AND workspaces.state = 'ready'`,
    )
    .get(workspaceId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(targetSchema)(row);
};

/**
 * The ready Workspaces whose primary checkout is this directory, at most two:
 * an attach that names no Workspace needs one and no second.
 */
export const readWorkspacesAt = (
  database: DatabaseSync,
  checkoutPath: string,
): readonly string[] =>
  decodeRows(
    Schema.Struct({ workspaceId: Schema.String }),
    database
      .prepare(
        `SELECT workspaces.workspace_id AS workspaceId
         FROM workspaces
         JOIN workspace_checkouts
           ON workspace_checkouts.workspace_id = workspaces.workspace_id
           AND workspace_checkouts.role = 'primary'
           AND workspace_checkouts.state = 'ready'
         WHERE workspace_checkouts.path = ? AND workspaces.state = 'ready'
         ORDER BY workspaces.workspace_id LIMIT 2`,
      )
      .all(checkoutPath),
  ).map(({ workspaceId }) => workspaceId);

export const readConnection = (
  database: DatabaseSync,
  executor: VendorExecutorId,
): SystemDefaultConnection | undefined => {
  const row = database
    .prepare(
      `SELECT connection_id AS connectionId, state FROM connections
       WHERE executor = ? AND config_root_kind = 'system-default'`,
    )
    .get(executor);
  if (row === undefined) return undefined;
  const decoded = Schema.decodeUnknownSync(
    Schema.Struct({ connectionId: Schema.String, state: Schema.String }),
  )(row);
  return {
    connectionId: decoded.connectionId,
    enabled: decoded.state === "enabled",
  };
};

/** Any harness a Session runs: a gateway account serves the vendor CLIs and every other harness. */
const identitySchema = Schema.Struct({
  executor: Schema.String,
  gateway: Schema.Literals([0, 1]),
  nativeId: Schema.NullOr(Schema.String),
  rootKind: Schema.Literals(["maia-managed", "system-default"]),
  rootPath: Schema.NullOr(Schema.String),
});

/** The account a Session runs on; a Maia-managed account always names its folder. */
const accountOf = (decoded: typeof identitySchema.Type): SessionAccount => {
  if (decoded.gateway === 1) return { kind: "gateway" };
  if (decoded.rootKind === "system-default") return { kind: "system-default" };
  if (decoded.rootPath === null)
    throw new Error("A Maia-managed account has no folder.");
  return { kind: "maia-managed", path: decoded.rootPath };
};

export const readNativeIdentity = (
  database: DatabaseSync,
  sessionId: string,
): SessionNativeIdentity | undefined => {
  const row = database
    .prepare(
      `SELECT binding.executor AS executor,
         activation.runtime_thread_id AS nativeId,
         connections.config_root_kind AS rootKind,
         connections.config_root_path AS rootPath,
         gateway.connection_id IS NOT NULL AS gateway
       FROM session_current_binding AS binding
       JOIN connections ON connections.connection_id = binding.connection_id
       LEFT JOIN connection_gateways AS gateway
         ON gateway.connection_id = connections.connection_id
       LEFT JOIN session_runtime_activations AS activation
         ON activation.session_id = binding.session_id
       WHERE binding.session_id = ?`,
    )
    .get(sessionId);
  if (row === undefined) return undefined;
  const decoded = Schema.decodeUnknownSync(identitySchema)(row);
  return {
    account: accountOf(decoded),
    executor: decoded.executor,
    ...(decoded.nativeId === null ? {} : { nativeId: decoded.nativeId }),
  };
};

const turnKeySchema = Schema.Struct({
  dispatching: Schema.Number,
  handoffFrom: Schema.NullOr(Schema.String),
  nativeTurnId: Schema.NullOr(Schema.String),
  turnId: Schema.String,
});

/** Each turn of a Session, oldest first, with the executor's own ID of it when it named one, whether it waits on that ID, and the source of the handoff it may carry. */
export const readTurnKeys = (
  database: DatabaseSync,
  sessionId: string,
): readonly SessionTurnKey[] =>
  decodeRows(
    turnKeySchema,
    database
      .prepare(
        `SELECT t.turn_id AS turnId, t.native_turn_id AS nativeTurnId,
           (t.state = 'dispatching' AND t.native_turn_id IS NULL) AS dispatching,
           ${HANDOFF_FROM_SQL} AS handoffFrom
         FROM session_turns AS t LEFT JOIN sessions AS s USING (session_id)
         WHERE t.session_id = ? ORDER BY t.sequence`,
      )
      .all(sessionId),
  ).map(({ dispatching, handoffFrom, nativeTurnId, turnId }) => ({
    turnId,
    ...(nativeTurnId === null ? {} : { nativeTurnId }),
    ...(dispatching === 1 ? { dispatching: true as const } : {}),
    ...(handoffFrom === null ? {} : { handoffFrom }),
  }));

const adoptionSchema = Schema.Struct({
  executor: executorSchema,
  hostAuthority: Schema.Number,
  nativeId: Schema.String,
});

const adoptionOf = (row: typeof adoptionSchema.Type) => ({
  executor: row.executor,
  hostAuthority: row.hostAuthority === 1,
  nativeId: row.nativeId,
});

/** The native session an adopted Session resumes; undefined for any other. */
export const readAdoption = (database: DatabaseSync, sessionId: string) => {
  const row = database
    .prepare(
      `SELECT adoption.executor AS executor, adoption.native_id AS nativeId,
              COALESCE(created.host_authority, 0) AS hostAuthority
       FROM session_adoptions AS adoption
       LEFT JOIN sessions AS created ON created.session_id = adoption.session_id
       WHERE adoption.session_id = ?`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : adoptionOf(Schema.decodeUnknownSync(adoptionSchema)(row));
};
