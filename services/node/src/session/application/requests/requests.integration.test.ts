import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConnectionCreateParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { ExecutorSessionActivationInput } from "../../../harness/conversation/index.js";
import { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../../../testing/fake-runtimes/index.js";
import { setProjectInstructions } from "../../../testing/project-instructions.js";
import {
  denyHostTurn,
  requirePermissionForExecutor,
} from "../../host-authority/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../storage/record/index.js";
import {
  selectSessionTurnRuntime,
  sendTurnRequest,
} from "../../turn/application/index.js";
import { turnSendRequestDigest } from "../../turn/storage/index.js";
import { reconcileSessionActivations } from "../activation/index.js";

import {
  createSessionRequest,
  executeSessionRequest,
  journalCapacityRefusal,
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

/** A host-authority Session runs on the user's own configuration: a system-default account. */
const systemDefaultRoot = { configRootKind: "system-default" } as const;

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

const services = (
  database: NodeDatabaseResource,
  hostAuthority?: "disabled" | "enabled",
) => ({
  adoptionGuard: () => Effect.void,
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

const hostCreate = (
  workspaceId: string,
  connectionId: string,
  permission?: "bypassPermissions",
) => ({
  method: "session.create" as const,
  parameters: {
    commandId: "command_host",
    connectionId,
    expectedRevision: "0" as const,
    hostAuthority: true as const,
    ...(permission === undefined ? {} : { permission }),
    workspaceId,
  },
});

const storeCreate = async (
  database: NodeDatabaseResource,
  { parameters }: ReturnType<typeof hostCreate>,
) => {
  const stored = await run(
    database.createSession({
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    }),
  );
  return stored.session.id;
};

const storeHostSession = (
  database: NodeDatabaseResource,
  workspaceId: string,
  connectionId: string,
) => storeCreate(database, hostCreate(workspaceId, connectionId));

const sessionCount = (database: NodeDatabaseResource) =>
  run(database.listSessions({})).then((listed) => listed.items.length);

describe("host-authority admission", () => {
  it.each([undefined, "disabled" as const])(
    "refuses creation with host_authority_disabled when the setting is %s and writes nothing",
    async (setting) => {
      await withDatabase(async (database) => {
        const workspaceId = await registerWorkspace(database);
        const connection = await createConnection(database, systemDefaultRoot);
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

  it("refuses a Session's host-authority child as wider than its sandbox (D-479) and denies a non-operator actor", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, systemDefaultRoot);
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
        "session_spawn_wider",
        "role_denied",
      ]);
      expect(await sessionCount(database)).toBe(0);
    });
  });

  it("refuses a Session's child that names a permission mode without host authority (D-479)", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, systemDefaultRoot);
      const { hostAuthority: _host, ...sandboxed } = hostCreate(
        workspaceId,
        connection.connectionId,
        "bypassPermissions",
      ).parameters;
      const refused = await run(
        createSessionRequest(
          services(database, "enabled"),
          { method: "session.create", parameters: sandboxed },
          { actorId: "actor_session", parentSessionId: "session_parent" },
        ).pipe(Effect.flip),
      );
      expect(refused.code).toBe("session_spawn_wider");
      expect(await sessionCount(database)).toBe(0);
    });
  });

  it("denies a bypassPermissions create from a Session or a non-operator actor", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, systemDefaultRoot);
      const request = hostCreate(
        workspaceId,
        connection.connectionId,
        "bypassPermissions",
      );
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
        "session_spawn_wider",
        "role_denied",
      ]);
      expect(await sessionCount(database)).toBe(0);
    });
  });

  it("stores the permission mode with the Session and shows it, and leaves the vendor default unnamed", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, systemDefaultRoot);
      const bypass = await storeCreate(
        database,
        hostCreate(workspaceId, connection.connectionId, "bypassPermissions"),
      );
      const shown = await run(database.showSession(bypass));
      expect(shown.session).toMatchObject({
        containment: "none",
        permission: "bypassPermissions",
      });
    });
  });

  it.each([undefined, "bypassPermissions" as const])(
    "refuses start and resume of a stored host-authority Session (permission %s) while the mode is off",
    async (permission) => {
      await withDatabase(async (database) => {
        const workspaceId = await registerWorkspace(database);
        const connection = await createConnection(database, systemDefaultRoot);
        const sessionId = await storeCreate(
          database,
          hostCreate(workspaceId, connection.connectionId, permission),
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
    },
  );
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
      const connection = await createConnection(database, systemDefaultRoot);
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

/** Starts a stored Session and binds it to a runtime thread, so the Session is ready. */
const activateStored = async (
  database: NodeDatabaseResource,
  sessionId: string,
) => {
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
};

const queueTurn = async (database: NodeDatabaseResource, sessionId: string) => {
  await activateStored(database, sessionId);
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

const quietRuntime = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("unexpected interrupt"),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

describe("the operator driving a host-authority Session", () => {
  it("prompts a ready host Session and queues the turn", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, systemDefaultRoot);
      const sessionId = await storeHostSession(
        database,
        workspaceId,
        connection.connectionId,
      );
      await activateStored(database, sessionId);
      const { session } = await run(database.showSession(sessionId));
      const sent = await run(
        sendTurnRequest(
          {
            database,
            executors: testExecutorRegistry({ ["codex-cli"]: quietRuntime }),
          },
          {
            method: "turn.send" as const,
            parameters: {
              commandId: "command_prompt_operator",
              expectedRevision: session.revision,
              input: { text: "Go.", type: "text" as const },
              sessionId,
            },
          },
          actorId,
        ),
      );
      expect(sent.turn.sessionId).toBe(sessionId);
    });
  });
});

describe("coordinator access to a turn", () => {
  it("resolves a turn to its Session: refused for a host-authority one, allowed for a sandboxed one", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const hostAccount = await createConnection(database, {
        ...systemDefaultRoot,
        name: "host",
      });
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
      const hostAccount = await createConnection(database, {
        ...systemDefaultRoot,
        name: "host",
      });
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
        steerRunningTurn: steerUnsupported,
        stopSession: () => Effect.succeed(true),
        wakeSession: () => Effect.void,
      };
      const executors = testExecutorRegistry({ ["codex-cli"]: runtime });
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

type RecoveredLaunch = {
  readonly hostAuthority?: { readonly permission?: string };
  readonly sessionId: string;
  readonly turnContext?: ExecutorSessionActivationInput["turnContext"];
};

/** Recovers every ready Session on a fake executor of `kind`, recording what each relaunch asked for. */
const recoverReady = async (
  database: NodeDatabaseResource,
  kind: "claude-code" | "codex-cli",
  hostAuthority: "disabled" | "enabled",
) => {
  const launched: RecoveredLaunch[] = [];
  const runtime = {
    activateSession: (input: RecoveredLaunch) =>
      Effect.sync(() => {
        launched.push(input);
      }),
    interruptRunningTurn: () => Effect.die("unexpected interrupt"),
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: () => Effect.succeed(true),
    wakeSession: () => Effect.void,
  };
  const executors = testExecutorRegistry({ [kind]: runtime });
  await run(
    reconcileSessionActivations({
      ...services(database, hostAuthority),
      executors,
      inspector: RepositoryInspector.of({
        ...inspector,
        revalidate: () => Effect.void,
      }),
    }),
  );
  return launched;
};

describe("recovery of ready host-authority Sessions", () => {
  it("refuses a ready host Session with the mode off and still recovers the sandboxed one", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const hostAccount = await createConnection(database, {
        ...systemDefaultRoot,
        name: "host",
      });
      const boxAccount = await createConnection(database, { name: "box" });
      const hostId = await storeHostSession(
        database,
        workspaceId,
        hostAccount.connectionId,
      );
      const boxParameters = {
        commandId: "command_box_ready",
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
      await activateStored(database, hostId);
      await activateStored(database, box.session.id);
      const launched = await recoverReady(database, "codex-cli", "disabled");
      expect(launched.map((launch) => launch.sessionId)).toEqual([
        box.session.id,
      ]);
      const { session } = await run(database.showSession(hostId));
      expect(session.state).toBe("failed");
      expect(session.failure?.code).toBe("host_authority_disabled");
    });
  });

  it("relaunches a ready host Session with the permission it stored, never one it was not given", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, {
        ...systemDefaultRoot,
        executor: "claude-code",
        name: "claude-host",
      });
      const bypassId = await storeCreate(
        database,
        hostCreate(workspaceId, connection.connectionId, "bypassPermissions"),
      );
      await activateStored(database, bypassId);
      const launched = await recoverReady(database, "claude-code", "enabled");
      expect(launched).toMatchObject([
        { hostAuthority: { permission: "bypassPermissions" } },
      ]);
    });
  });
});

describe("the goal a recovered executor Session is launched with", () => {
  it.each(["claude-code", "codex-cli"] as const)(
    "reads the Session's goal from the Node database at each turn on %s",
    async (kind) => {
      await withDatabase(async (database) => {
        const workspaceId = await registerWorkspace(database);
        const connection = await createConnection(database, {
          executor: kind,
          name: `goal-${kind}`,
        });
        const parameters = {
          commandId: "command_goal_session",
          connectionId: connection.connectionId,
          expectedRevision: "0" as const,
          workspaceId,
        };
        const { session } = await run(
          database.createSession({
            actorId,
            parameters,
            requestDigest: sessionCreateRequestDigest(parameters),
          }),
        );
        await activateStored(database, session.id);
        const [launch] = await recoverReady(database, kind, "disabled");
        const goalDelivery = launch?.turnContext?.find(
          ({ name }) => name === "goal",
        )?.read;
        if (goalDelivery === undefined) throw new Error("No goal source.");
        expect(await run(goalDelivery())).toBeUndefined();

        await run(
          database.executeGoalRequest(actorId, {
            method: "goal.set",
            parameters: {
              commandId: "command_goal_set",
              sessionId: session.id,
              text: "Ship the slice.",
            },
          }),
        );
        expect(await run(goalDelivery())).toEqual({
          block:
            '<maia-goal revision="1" version="1">\nShip the slice.\n</maia-goal>',
          revision: "1",
        });
        expect(await run(goalDelivery("1"))).toBeUndefined();

        await run(
          database.executeGoalRequest(actorId, {
            method: "goal.clear",
            parameters: {
              commandId: "command_goal_clear",
              expectedRevision: "1",
              sessionId: session.id,
            },
          }),
        );
        expect(await run(goalDelivery("1"))).toEqual({
          block: '<maia-goal revision="2" cleared="true"></maia-goal>',
          revision: "2",
        });
      });
    },
  );
});

describe("the Project instructions a recovered executor Session is launched with", () => {
  it.each(["claude-code", "codex-cli"] as const)(
    "reads the Session's Project instructions from the Node database at each turn on %s, ahead of its knowledge and goal",
    async (kind) => {
      await withDatabase(async (database) => {
        const workspaceId = await registerWorkspace(database);
        const connection = await createConnection(database, {
          executor: kind,
          name: `instructions-${kind}`,
        });
        const parameters = {
          commandId: "command_instructions_session",
          connectionId: connection.connectionId,
          expectedRevision: "0" as const,
          workspaceId,
        };
        const { session } = await run(
          database.createSession({
            actorId,
            parameters,
            requestDigest: sessionCreateRequestDigest(parameters),
          }),
        );
        await activateStored(database, session.id);
        const [launch] = await recoverReady(database, kind, "disabled");
        expect(launch?.turnContext?.map(({ name }) => name)).toEqual([
          "project-instructions",
          "project-knowledge",
          "operator-profile",
          "goal",
        ]);
        const read = launch?.turnContext?.[0]?.read;
        if (read === undefined) throw new Error("No instructions source.");
        expect(await run(read())).toBeUndefined();

        await run(
          setProjectInstructions(database, actorId, {
            commandId: "command_instructions_set",
            expectedRevision: "0",
            projectId: session.projectId,
            text: "Run the tests.",
          }),
        );
        const block = `<maia-project-instructions project="${session.projectId}" revision="1">\nRun the tests.\n</maia-project-instructions>`;
        expect(await run(read())).toEqual({ block, revision: "1" });
        expect(await run(read("1"))).toBeUndefined();
      });
    },
  );
});

const saturated = Effect.fail(
  makeNodeRuntimeError("saturated", "The host has no headroom."),
);

describe("host-authority Sessions and the shared headroom gate", () => {
  it("makes create and start wait for headroom like any other Session, and recovery skip it", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, {
        ...systemDefaultRoot,
        executor: "claude-code",
        name: "claude-host",
      });
      const full = { ...services(database, "enabled"), headroom: saturated };
      const create = hostCreate(workspaceId, connection.connectionId);
      const refused = await run(
        executeSessionRequest(full, create).pipe(Effect.flip),
      );
      expect(refused.code).toBe("saturated");
      expect(await sessionCount(database)).toBe(0);

      const created = await run(
        executeSessionRequest(services(database, "enabled"), create),
      );
      if (!("session" in created)) throw new Error("Session missing.");
      const sessionId = created.session.id;
      const start = {
        method: "session.start" as const,
        parameters: {
          commandId: "command_start_host",
          expectedRevision: "1",
          sessionId,
        },
      };
      const startRefused = await run(
        executeSessionRequest(full, start).pipe(Effect.flip),
      );
      expect(startRefused.code).toBe("saturated");

      await startStored(database, sessionId, "command_start_stored");
      const activated: string[] = [];
      const runtime = {
        activateSession: (input: { readonly sessionId: string }) =>
          Effect.sync(() => {
            activated.push(input.sessionId);
          }),
        interruptRunningTurn: () => Effect.die("unexpected interrupt"),
        observeSessions: Effect.succeed([]),
        steerRunningTurn: steerUnsupported,
        stopSession: () => Effect.succeed(true),
        wakeSession: () => Effect.void,
      };
      await run(
        reconcileSessionActivations({
          ...full,
          executors: testExecutorRegistry({ ["claude-code"]: runtime }),
          inspector: RepositoryInspector.of({
            ...inspector,
            revalidate: () => Effect.void,
          }),
        }),
      );
      expect(activated).toEqual([sessionId]);
    });
  });
});

describe("a resume refused for capacity", () => {
  it("journals admission.refused for hooks and still refuses", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database, systemDefaultRoot);
      const sessionId = await storeCreate(
        database,
        hostCreate(workspaceId, connection.connectionId),
      );
      const refusals: unknown[] = [];
      const refusing = {
        ...database,
        recordAdmissionRefused: (input: unknown) =>
          Effect.sync(() => {
            refusals.push(input);
          }),
        resumeSession: () =>
          Effect.fail(makeNodeRuntimeError("saturated", "refused")),
      };
      const error = await run(
        executeSessionRequest(services(refusing, "enabled"), {
          method: "session.resume",
          parameters: {
            commandId: "command_resume",
            expectedRevision: "1",
            sessionId,
          },
        }).pipe(Effect.flip),
      );
      expect(error.code).toBe("saturated");
      expect(refusals).toEqual([
        { reasonClass: "saturated", scope: "session.capacity", sessionId },
      ]);
    });
  });
});

const journaled = async (code: "already_running" | "saturated") => {
  const refusals: unknown[] = [];
  const error = await run(
    journalCapacityRefusal(
      {
        recordAdmissionRefused: (input) =>
          Effect.sync(() => {
            refusals.push(input);
          }),
      },
      "session_1",
    )(Effect.fail(makeNodeRuntimeError(code, "refused"))).pipe(Effect.flip),
  );
  return { error, refusals };
};

describe("the active-Session cap refusal", () => {
  it("journals admission.refused with scope session.capacity and still refuses", async () => {
    const { error, refusals } = await journaled("saturated");
    expect(error.code).toBe("saturated");
    expect(refusals).toEqual([
      {
        reasonClass: "saturated",
        scope: "session.capacity",
        sessionId: "session_1",
      },
    ]);
  });

  it("journals nothing for another failure", async () => {
    const { refusals } = await journaled("already_running");
    expect(refusals).toEqual([]);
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
