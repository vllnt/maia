import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ConnectionCreateParameters,
  SessionCreateParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach } from "vitest";

import { projectWorkspaceRequestDigest } from "../../../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../../testing/connection-access.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../record/index.js";

export const actorId = "actor_local_user";
const roots: string[] = [];

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-executor-binding-"));
  roots.push(root);
  return {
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
  };
};

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

export const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

const registeredProjects = new WeakMap<NodeDatabaseResource, string>();

export const registerWorkspace = async (database: NodeDatabaseResource) => {
  const parameters = {
    commandId: "command_executor_project",
    expectedRevision: "0" as const,
    name: "Executor",
    rootPath: "/repositories/executor",
  };
  const request = { method: "project.register", parameters } as const;
  const registered = await run(
    database.registerProject({
      actorId,
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/executor/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
        headRevision: "b".repeat(40),
        rootIdentity: { device: 1n, inode: 1n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest(request),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  registeredProjects.set(database, registered.project.id);
  return registered.workspace.id;
};

/** Offers an account to the Project registered on the database, if any. */
const grantRegistered = async (
  database: NodeDatabaseResource,
  connectionId: string,
) => {
  const projectId = registeredProjects.get(database);
  if (projectId !== undefined)
    await run(
      grantConnectionToProject(database, { actorId, connectionId, projectId }),
    );
};

export const createConnection = async (
  database: NodeDatabaseResource,
  parameters: Partial<ConnectionCreateParameters> = {},
) => {
  const result = await run(
    database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: `command_connection_${parameters.name ?? "codex-work"}`,
        configRootKind: "maia-managed",
        executor: "codex-cli",
        maxConcurrentSessions: 1,
        name: "codex-work",
        ...parameters,
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  await grantRegistered(database, result.connection.connectionId);
  return result.connection;
};

type SessionInput = {
  readonly commandId: string;
  readonly connectionId?: string;
  readonly effort?: SessionCreateParameters["effort"];
  readonly executor?: "claude-code" | "codex-cli";
  readonly hostAuthority?: true;
  readonly model?: string;
  readonly workspaceId: string;
};

export const createSession = (
  database: NodeDatabaseResource,
  {
    commandId,
    connectionId,
    effort,
    executor,
    hostAuthority,
    model,
    workspaceId,
  }: SessionInput,
) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    workspaceId,
    ...(hostAuthority === true ? { hostAuthority } : {}),
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(effort === undefined ? {} : { effort }),
    ...(executor === undefined ? {} : { executor }),
    ...(model === undefined ? {} : { model }),
  };
  return run(
    database.createSession({
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    }),
  );
};

export const startSession = (
  database: NodeDatabaseResource,
  sessionId: string,
  commandId: string,
) => {
  const parameters = {
    commandId,
    expectedRevision: "1",
    sessionId,
  };
  return run(
    database.startSession({
      actorId,
      parameters,
      requestDigest: sessionStartRequestDigest(parameters),
    }),
  );
};

export const withDatabase = async (
  use: (
    database: NodeDatabaseResource,
    paths: ResolvedProfilePaths,
  ) => Promise<void>,
) => {
  const paths = await makePaths();
  const database = await run(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
  try {
    await use(database, paths);
  } finally {
    await run(database.release);
  }
};

export const autoCreate = (
  database: NodeDatabaseResource,
  workspaceId: string,
  commandId: string,
) => createSession(database, { commandId, executor: "codex-cli", workspaceId });

export const createGateway = async (database: NodeDatabaseResource) => {
  const result = await run(
    database.executeConnectionRequest(actorId, {
      method: "connection.gateway.create",
      parameters: {
        apiKey: "gw_binding_key_0123456789",
        baseUrl: "https://gateway.example.com",
        commandId: "command_gateway",
        maxConcurrentSessions: 1,
        name: "gateway",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  await grantRegistered(database, result.connection.connectionId);
  return result.connection;
};
