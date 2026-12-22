import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HoldPlacePreviewResult, HoldTarget } from "@maiaos/protocol";
import { Effect } from "effect";

import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../session/storage/record/index.js";
import { turnSendRequestDigest } from "../../session/turn/storage/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  executeHoldRequest,
  type HoldRequestServices,
} from "../request/index.js";

export const actorId = "actor_local_user";
let sequence = 0;
/** A process-unique suffix keeps command and runtime identifiers distinct. */
export const unique = (label: string): string => {
  sequence += 1;
  return `${label}_${String(sequence)}`;
};

export const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-hold-"));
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

export const acquireDatabase = (
  paths: ResolvedProfilePaths,
): Promise<NodeDatabaseResource> =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

export const removePaths = (paths: ResolvedProfilePaths): Promise<void> =>
  rm(paths.stateDirectory, { force: true, recursive: true });

const inspectedRepository = (rootPath: string) => ({
  branch: "main",
  dirty: false,
  gitCommonDirectory: `${rootPath}/.git`,
  gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
  headRevision: "c".repeat(40),
  rootIdentity: { device: 1n, inode: 1n },
  rootPath,
});

export const registerWorkspace = async (
  database: NodeDatabaseResource,
  name: string,
): Promise<{ readonly projectId: string; readonly workspaceId: string }> => {
  const parameters = {
    commandId: unique(`command_register_${name}`),
    expectedRevision: "0" as const,
    name,
    rootPath: `/repositories/${name}`,
  };
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId,
      inspected: inspectedRepository(parameters.rootPath),
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  return {
    projectId: registered.project.id,
    workspaceId: registered.workspace.id,
  };
};

/** Creates an account and grants it to the Project, so its Sessions may use it. */
export const createConnection = async (
  database: NodeDatabaseResource,
  name: string,
  projectId: string,
): Promise<string> => {
  const result = await Effect.runPromise(
    database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: unique(`command_connection_${name}`),
        configRootKind: "maia-managed",
        executor: "codex-cli",
        maxConcurrentSessions: 16,
        name,
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  await Effect.runPromise(
    grantConnectionToProject(database, { actorId, connectionId, projectId }),
  );
  return connectionId;
};

/** Creates an idle Session: a Maia agent, bound to an account, or Node-picked. */
export const createSession = (
  database: NodeDatabaseResource,
  input: {
    readonly connectionId?: string;
    readonly executor?: "codex-cli";
    readonly workspaceId: string;
  },
) => {
  const parameters = {
    commandId: unique("command_create"),
    expectedRevision: "0" as const,
    workspaceId: input.workspaceId,
    ...(input.connectionId === undefined
      ? {}
      : { connectionId: input.connectionId }),
    ...(input.executor === undefined ? {} : { executor: input.executor }),
  };
  return database.createSession({
    actorId,
    parameters,
    requestDigest: sessionCreateRequestDigest(parameters),
  });
};

export const startPiSession = (
  database: NodeDatabaseResource,
  sessionId: string,
) => {
  const parameters = {
    commandId: unique("command_start"),
    expectedRevision: "1" as const,
    sessionId,
  };
  return database.startSession({
    actorId,
    parameters,
    provider: {
      model: "openai-codex/gpt-5.5",
      poolId: "pool_default",
      providerId: "openai-codex",
    },
    requestDigest: sessionStartRequestDigest(parameters),
  });
};

/** A running Maia agent Session with a ready activation and no live runtime. */
export const createReadyPiSession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
): Promise<string> => {
  const created = await Effect.runPromise(
    createSession(database, { workspaceId }),
  );
  const sessionId = created.session.id;
  await Effect.runPromise(startPiSession(database, sessionId));
  await Effect.runPromise(database.claimQueuedSessionActivation(sessionId));
  await Effect.runPromise(
    database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: unique("runtime_session"),
      runtimeThreadId: unique("runtime_thread"),
      sessionId,
    }),
  );
  return sessionId;
};

export const sendTurn = (
  database: NodeDatabaseResource,
  input: { readonly expectedRevision: string; readonly sessionId: string },
) => {
  const parameters = {
    commandId: unique("command_turn"),
    expectedRevision: input.expectedRevision,
    input: { text: "Continue the task.", type: "text" as const },
    sessionId: input.sessionId,
  };
  return database.sendTurn({
    actorId,
    parameters,
    requestDigest: turnSendRequestDigest(parameters),
  });
};

const confirmPlace = (
  services: HoldRequestServices,
  preview: HoldPlacePreviewResult,
) =>
  Effect.gen(function* () {
    const confirmed = yield* executeHoldRequest(services, {
      method: "hold.place.confirm",
      parameters: {
        commandId: preview.commandId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
        reason: preview.reason,
        running: preview.running,
        targets: preview.targets,
      },
    });
    if (confirmed.method !== "hold.place.confirm")
      return yield* Effect.die("Expected a hold confirmation.");
    return confirmed;
  });

/** Previews and confirms one hold; the result carries the receipt. */
export const placeHold = (
  services: HoldRequestServices,
  input: {
    readonly running: "keep" | "stop";
    readonly targets: readonly HoldTarget[];
  },
) =>
  Effect.gen(function* () {
    const preview = yield* executeHoldRequest(services, {
      method: "hold.place.preview",
      parameters: {
        commandId: unique("command_hold"),
        reason: "Incident drill",
        ...input,
      },
    });
    if (preview.method !== "hold.place.preview")
      return yield* Effect.die("Expected a hold preview.");
    return { confirmed: yield* confirmPlace(services, preview), preview };
  });

export const releaseHold = (services: HoldRequestServices, holdId: string) =>
  Effect.gen(function* () {
    const commandId = unique("command_release");
    const preview = yield* executeHoldRequest(services, {
      method: "hold.release.preview",
      parameters: { commandId, expectedRevision: "1", holdId },
    });
    if (preview.method !== "hold.release.preview")
      return yield* Effect.die("Expected a release preview.");
    const released = yield* executeHoldRequest(services, {
      method: "hold.release.confirm",
      parameters: {
        commandId,
        expectedRevision: "1",
        holdId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    });
    if (released.method !== "hold.release.confirm")
      return yield* Effect.die("Expected a release confirmation.");
    return released;
  });

export const percentile95 = (samples: readonly number[]): number => {
  const ordered = samples.toSorted((left, right) => left - right);
  return (
    ordered[Math.ceil(ordered.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY
  );
};
