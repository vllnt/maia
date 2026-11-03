import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConnectionCreateParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { ExecutorRuntimes } from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  denyHostTurn,
  requirePermissionForExecutor,
} from "../host-authority/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../storage/record/index.js";
import {
  selectSessionTurnRuntime,
  sendTurnRequest,
} from "../turn/application/index.js";
import { turnSendRequestDigest } from "../turn/storage/index.js";

import { reconcileSessionActivations } from "./activation.js";
import {
  createSessionRequest,
  executeSessionRequest,
  startSessionRequest,
} from "./requests.js";

const actorId = "actor_local_user";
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

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

const registeredProjects = new WeakMap<NodeDatabaseResource, string>();

const registerWorkspace = async (database: NodeDatabaseResource) => {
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

const createConnection = async (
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

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

const services = (
  database: NodeDatabaseResource,
  hostAuthority?: "disabled" | "enabled",
) => ({
  database,
  ...(hostAuthority === undefined ? {} : { hostAuthority }),
  inspector,
  runtime: { maiaVersion: "0.0.0", runtimeDirectory: "/unused" },
});

const withDatabase = async (
  use: (database: NodeDatabaseResource) => Promise<void>,
) => {
  const paths = await makePaths();
  const database = await run(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );
  try {
    await use(database);
  } finally {
    await run(database.release);
  }
};

const hostCreate = (workspaceId: string, connectionId: string) => ({
  method: "session.create" as const,
  parameters: {
    commandId: "command_host",
    connectionId,
    expectedRevision: "0" as const,
    hostAuthority: true as const,
    workspaceId,
  },
});

const storeHostSession = async (
  database: NodeDatabaseResource,
  workspaceId: string,
  connectionId: string,
) => {
  const { parameters } = hostCreate(workspaceId, connectionId);
  const stored = await run(
    database.createSession({
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    }),
  );
  return stored.session.id;
};

const sessionCount = (database: NodeDatabaseResource) =>
  run(database.listSessions({})).then((listed) => listed.items.length);

describe("host-authority admission", () => {
  it.each([undefined, "disabled" as const])(
    "refuses creation with host_authority_disabled when the setting is %s and writes nothing",
    async (setting) => {
      await withDatabase(async (database) => {
        const workspaceId = await registerWorkspace(database);
        const connection = await createConnection(database);
        const error = await run(
          executeSessionRequest(
            services(database, setting),
            hostCreate(workspaceId, connection.connectionId),
          ).pipe(Effect.flip),
        );
        expect(error.code).toBe("host_authority_disabled");
        expect(await sessionCount(database)).toBe(0);
      });
    },
  );

  it("refuses an executor whose launch does not honor host authority yet instead of running it sandboxed", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const error = await run(
        executeSessionRequest(
          services(database, "enabled"),
          hostCreate(workspaceId, connection.connectionId),
        ).pipe(Effect.flip),
      );
      expect(error.code).toBe("command_not_implemented");
      expect(await sessionCount(database)).toBe(0);
    });
  });

  it("denies a Session or a non-operator actor, enabled or not", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const request = hostCreate(workspaceId, connection.connectionId);
      const denied = await Promise.all(
        [
          { actorId: "actor_session", parentSessionId: "session_parent" },
          { actorId: "actor_other" },
        ].map((creator) =>
          run(
            createSessionRequest(
              services(database, "enabled"),
              request,
              creator,
            ).pipe(Effect.flip),
          ),
        ),
      );
      expect(denied.map((error) => error.code)).toEqual([
        "role_denied",
        "role_denied",
      ]);
      expect(await sessionCount(database)).toBe(0);
    });
  });

  it("refuses start and resume of a stored host-authority Session while the mode is off", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const sessionId = await storeHostSession(
        database,
        workspaceId,
        connection.connectionId,
      );
      const requests = [
        {
          method: "session.start" as const,
          parameters: {
            commandId: "command_start",
            expectedRevision: "1",
            sessionId,
          },
        },
        {
          method: "session.resume" as const,
          parameters: {
            commandId: "command_resume",
            expectedRevision: "1",
            sessionId,
          },
        },
      ];
      const codes = await Promise.all(
        requests.map((request) =>
          run(
            executeSessionRequest(services(database), request).pipe(
              Effect.flip,
            ),
          ).then((error) => error.code),
        ),
      );
      expect(codes).toEqual([
        "host_authority_disabled",
        "host_authority_disabled",
      ]);
    });
  });
});

const startStored = (
  database: NodeDatabaseResource,
  sessionId: string,
  commandId: string,
) => {
  const parameters = { commandId, expectedRevision: "1", sessionId };
  return run(
    database.startSession({
      actorId,
      parameters,
      requestDigest: sessionStartRequestDigest(parameters),
    }),
  );
};

describe("driving a host-authority Session", () => {
  it("lets only the operator start or prompt it, and keeps Run dispatch and other actors out", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const sessionId = await storeHostSession(
        database,
        workspaceId,
        connection.connectionId,
      );
      const prompt = {
        method: "turn.send" as const,
        parameters: {
          commandId: "command_prompt",
          expectedRevision: "1",
          input: { text: "Go.", type: "text" as const },
          sessionId,
        },
      };
      const start = {
        method: "session.start" as const,
        parameters: {
          commandId: "command_start_actor",
          expectedRevision: "1",
          sessionId,
        },
      };
      const codes = await Promise.all([
        ...["actor_session", "actor_routine"].map((other) =>
          run(
            sendTurnRequest({ database }, prompt, other).pipe(Effect.flip),
          ).then((error) => error.code),
        ),
        run(
          selectSessionTurnRuntime({ database }, sessionId).pipe(Effect.flip),
        ).then((error) => error.code),
        run(
          startSessionRequest(
            services(database, "enabled"),
            start,
            "actor_session",
          ).pipe(Effect.flip),
        ).then((error) => error.code),
      ]);
      expect(codes).toEqual([
        "role_denied",
        "role_denied",
        "role_denied",
        "role_denied",
      ]);
      const operator = await run(
        sendTurnRequest({ database }, prompt, actorId).pipe(Effect.flip),
      );
      expect(operator.code).not.toBe("role_denied");
    });
  });
});

const queueTurn = async (database: NodeDatabaseResource, sessionId: string) => {
  await startStored(database, sessionId, `command_start_${sessionId}`);
  await run(database.claimQueuedSessionActivation(sessionId));
  await run(
    database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${sessionId}`,
      runtimeThreadId: `runtime_thread_${sessionId}`,
      sessionId,
    }),
  );
  const { session } = await run(database.showSession(sessionId));
  const parameters = {
    commandId: `command_turn_${sessionId}`,
    expectedRevision: session.revision,
    input: { text: "Go.", type: "text" as const },
    sessionId,
  };
  const sent = await run(
    database.sendTurn({
      actorId,
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    }),
  );
  return sent.turn.id;
};

describe("coordinator access to a turn", () => {
  it("resolves a turn to its Session: refused for a host-authority one, allowed for a sandboxed one", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const hostAccount = await createConnection(database, { name: "host" });
      const boxAccount = await createConnection(database, { name: "box" });
      const hostTurn = await queueTurn(
        database,
        await storeHostSession(database, workspaceId, hostAccount.connectionId),
      );
      const boxParameters = {
        commandId: "command_box",
        connectionId: boxAccount.connectionId,
        expectedRevision: "0" as const,
        workspaceId,
      };
      const box = await run(
        database.createSession({
          actorId,
          parameters: boxParameters,
          requestDigest: sessionCreateRequestDigest(boxParameters),
        }),
      );
      const boxTurn = await queueTurn(database, box.session.id);
      const refused = await run(
        denyHostTurn(database, hostTurn).pipe(Effect.flip),
      );
      expect(refused.code).toBe("role_denied");
      await run(denyHostTurn(database, boxTurn));
    });
  });
});

describe("startup recovery of host-authority Sessions", () => {
  it("refuses a host-authority Session with the mode off and still recovers the sandboxed ones", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const hostAccount = await createConnection(database, { name: "host" });
      const boxAccount = await createConnection(database, { name: "box" });
      const hostId = await storeHostSession(
        database,
        workspaceId,
        hostAccount.connectionId,
      );
      const boxParameters = {
        commandId: "command_box",
        connectionId: boxAccount.connectionId,
        expectedRevision: "0" as const,
        workspaceId,
      };
      const box = await run(
        database.createSession({
          actorId,
          parameters: boxParameters,
          requestDigest: sessionCreateRequestDigest(boxParameters),
        }),
      );
      await startStored(database, hostId, "command_start_host");
      await startStored(database, box.session.id, "command_start_box");
      const activated: string[] = [];
      const runtime = {
        activateSession: (input: { readonly sessionId: string }) =>
          Effect.sync(() => {
            activated.push(input.sessionId);
          }),
        interruptRunningTurn: () => Effect.die("unexpected interrupt"),
        observeSessions: Effect.succeed([]),
        stopSession: () => Effect.succeed(true),
        wakeSession: () => Effect.void,
      };
      const executors: ExecutorRuntimes = (kind) =>
        kind === "codex-cli" ? runtime : undefined;
      await run(
        reconcileSessionActivations({
          ...services(database),
          executors,
          inspector: RepositoryInspector.of({
            ...inspector,
            revalidate: () => Effect.void,
          }),
        }),
      );
      expect(activated).toEqual([box.session.id]);
      const { session: refused } = await run(database.showSession(hostId));
      expect(refused.state).toBe("failed");
      expect(refused.failure?.code).toBe("host_authority_disabled");
    });
  });
});

describe("permission modes", () => {
  it("accepts a mode its vendor defines and refuses another vendor's", async () => {
    await run(requirePermissionForExecutor("claude-code", "bypassPermissions"));
    await run(requirePermissionForExecutor("claude-code"));
    await run(requirePermissionForExecutor("codex-cli", "on-request"));
    const mismatches = await Promise.all([
      run(
        requirePermissionForExecutor("codex-cli", "bypassPermissions").pipe(
          Effect.flip,
        ),
      ),
      run(
        requirePermissionForExecutor("claude-code", "on-request").pipe(
          Effect.flip,
        ),
      ),
    ]);
    expect(mismatches.map((error) => error.code)).toEqual([
      "configuration_invalid",
      "configuration_invalid",
    ]);
  });
});
