import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import { projectWorkspaceRequestDigest } from "../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../session/storage/record/index.js";
import { turnSendRequestDigest } from "../session/turn/storage/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";

import {
  grantConnectionToProject,
  setProjectPool,
} from "./connection-access.js";

const actorId = "actor_local_user";
let sequence = 0;
/** A process-unique suffix keeps command and runtime identifiers distinct. */
export const unique = (label: string): string => {
  sequence += 1;
  return `${label}_${String(sequence)}`;
};

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

/**
 * The schema, migrated once per test file while the file loads. Migrating
 * takes about 0.5 s, nearly a test's whole time, and on a loaded host
 * it pushed a test past its 5 s limit; each test opens a copy instead.
 */
const migrated = new DatabaseSync(":memory:");
configureDatabase(migrated);
applyMigrations(migrated, LATEST_SCHEMA_VERSION, "2026-12-05T00:00:00.000Z");

/** Writes a copy of the migrated schema to `path`, private to its owner. */
const copyMigrated = (path: string) =>
  Effect.promise(() => writeFile(path, "", { mode: 0o600 })).pipe(
    Effect.andThen(
      Effect.sync(() => migrated.prepare("VACUUM INTO ?").run(path)),
    ),
  );

/** A scoped Node database in a private directory that goes away with the scope. */
const openDatabase = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-grants-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  yield* copyMigrated(pathsIn(root).databasePath);
  const database = yield* Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      pathsIn(root),
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (value) => Effect.orDie(value.release),
  );
  return { database, root };
});

const inspectedRepository = (rootPath: string) => ({
  branch: "main",
  dirty: false,
  gitCommonDirectory: `${rootPath}/.git`,
  gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
  headRevision: "c".repeat(40),
  rootIdentity: { device: 1n, inode: 1n },
  rootPath,
});

const registerProject = (database: NodeDatabaseResource) => {
  const parameters = {
    commandId: unique("command_register"),
    expectedRevision: "0" as const,
    name: "Grants",
    rootPath: "/repositories/grants",
  };
  return database
    .registerProject({
      actorId,
      inspected: inspectedRepository(parameters.rootPath),
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    })
    .pipe(
      Effect.map((registered) => ({
        projectId: registered.project.id,
        workspaceId: registered.workspace.id,
      })),
    );
};

type Placement = {
  readonly connectionId?: string;
  /** The harness and model a gateway account needs named; a gateway serves any harness. */
  readonly executor?: "antigravity" | "claude-code" | "codex-cli" | "pi";
  readonly model?: string;
};

/** An account-bound Session, or one the Node binds to a codex account. */
const createOperation =
  (database: NodeDatabaseResource, workspaceId: string) =>
  ({ connectionId, executor, model }: Placement = {}) => {
    const parameters = {
      commandId: unique("command_create"),
      expectedRevision: "0" as const,
      workspaceId,
      ...(connectionId === undefined
        ? { executor: "codex-cli" as const }
        : { connectionId }),
      ...(executor === undefined ? {} : { executor }),
      ...(model === undefined ? {} : { model }),
    };
    return database.createSession({
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    });
  };

const sendOperation =
  (database: NodeDatabaseResource) =>
  (sessionId: string, expectedRevision: string) => {
    const parameters = {
      commandId: unique("command_turn"),
      expectedRevision,
      input: { text: "Continue the task.", type: "text" as const },
      sessionId,
    };
    return database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    });
  };

const startOperation =
  (database: NodeDatabaseResource) => (sessionId: string) => {
    const parameters = {
      commandId: unique("command_start"),
      expectedRevision: "1",
      sessionId,
    };
    return database.startSession({
      actorId,
      parameters,
      requestDigest: sessionStartRequestDigest(parameters),
    });
  };

type ConnectOptions = {
  /** The account's harness; a Codex account unless named. */
  readonly executor?: "claude-code" | "codex-cli";
  readonly granted?: boolean;
  readonly maxConcurrentSessions?: number;
};

const createAccount = (
  database: NodeDatabaseResource,
  name: string,
  options: ConnectOptions,
) =>
  database.executeConnectionRequest(actorId, {
    method: "connection.create",
    parameters: {
      commandId: unique(`command_connection_${name}`),
      configRootKind: "maia-managed",
      executor: options.executor ?? "codex-cli",
      maxConcurrentSessions: options.maxConcurrentSessions ?? 2,
      name,
    },
  });

const connectOperation =
  (database: NodeDatabaseResource, projectId: string) =>
  (name: string, options: ConnectOptions = {}) =>
    Effect.gen(function* () {
      const result = yield* createAccount(database, name, options);
      if (!("connection" in result))
        return yield* Effect.die("A Connection was expected.");
      const { connectionId } = result.connection;
      if (options.granted !== false)
        yield* grantConnectionToProject(database, {
          actorId,
          connectionId,
          projectId,
        });
      return connectionId;
    });

const connectionOperations = (
  database: NodeDatabaseResource,
  projectId: string,
) => ({
  /** Creates an account and, unless told otherwise, grants it to the Project. */
  connect: connectOperation(database, projectId),
  grant: (connectionId: string, granted: boolean) =>
    grantConnectionToProject(database, {
      actorId,
      connectionId,
      granted,
      projectId,
    }),
  pool: (mode: "off" | "rotate" | "single", members: readonly string[]) =>
    setProjectPool(database, { actorId, members, mode, projectId }),
});

const activationOperations = (database: NodeDatabaseResource) => ({
  /**
   * Takes a started executor Session to a ready activation without a live
   * runtime, on the native thread named, or a fresh one.
   */
  ready: (sessionId: string, runtimeThreadId = unique("runtime_thread")) =>
    Effect.gen(function* () {
      yield* database.claimQueuedSessionActivation(sessionId);
      yield* database.completeSessionActivation({
        executableVersion: "0.147.0",
        runtimeSessionId: unique("runtime_session"),
        runtimeThreadId,
        sessionId,
      });
    }),
});

/**
 * A Node database with one registered Project and the operations an operator
 * uses to connect, grant, pool and start Sessions, scoped to the test.
 */
export const sessionGrantFixture = Effect.gen(function* () {
  const { database, root } = yield* openDatabase;
  const { projectId, workspaceId } = yield* registerProject(database);
  return {
    ...activationOperations(database),
    ...connectionOperations(database, projectId),
    create: createOperation(database, workspaceId),
    database,
    projectId,
    root,
    send: sendOperation(database),
    start: startOperation(database),
    workspaceId,
  };
});
