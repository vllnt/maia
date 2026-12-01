import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type {
  ConnectionCreateParameters,
  SessionCreateParameters,
} from "@maiaos/protocol";
import { protocolErrorSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect } from "vitest";

import { projectWorkspaceRequestDigest } from "../../../project-workspace/storage/index.js";
import { toProtocolError } from "../../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../testing/connection-access.js";
import { sessionGrantFixture } from "../../../testing/session-grants.js";
import { turnSendRequestDigest } from "../../turn/storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../record/index.js";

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

const createSession = (
  database: NodeDatabaseResource,
  input: {
    readonly commandId: string;
    readonly connectionId?: string;
    readonly effort?: SessionCreateParameters["effort"];
    readonly executor?: "claude-code" | "codex-cli";
    readonly hostAuthority?: true;
    readonly model?: string;
    readonly workspaceId: string;
  },
) => {
  const {
    commandId,
    connectionId,
    effort,
    executor,
    hostAuthority,
    model,
    workspaceId,
  } = input;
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

const startSession = (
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

const withDatabase = async (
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

const autoCreate = (
  database: NodeDatabaseResource,
  workspaceId: string,
  commandId: string,
) => createSession(database, { commandId, executor: "codex-cli", workspaceId });

describe("vendor executor Session bindings", () => {
  it("binds an executor kind to the least used free account, once, and counts only live Sessions as full", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const busy = await createConnection(database, { name: "codex-busy" });
      const light = await createConnection(database, { name: "codex-light" });
      const signedOut = await createConnection(database, {
        name: "codex-out",
      });
      const at = new Date().toISOString();
      await run(
        database.recordConnectionUsage(busy.connectionId, {
          checkedAt: at,
          windows: [{ id: "secondary", kind: "weekly", usedPercent: 80 }],
        }),
      );
      await run(
        database.recordConnectionUsage(light.connectionId, {
          checkedAt: at,
          windows: [{ id: "secondary", kind: "weekly", usedPercent: 10 }],
        }),
      );
      await run(
        database.recordConnectionUsage(signedOut.connectionId, {
          checkedAt: at,
          unavailable: { reason: "signed_out" },
          windows: [],
        }),
      );
      const first = await autoCreate(database, workspaceId, "command_auto_1");
      expect(first.session.executor?.connectionId).toBe(light.connectionId);
      const replay = await autoCreate(database, workspaceId, "command_auto_1");
      expect(replay.delivery).toBe("duplicate");
      expect(replay.session).toEqual(first.session);
      const second = await autoCreate(database, workspaceId, "command_auto_2");
      expect(second.session.executor?.connectionId).toBe(busy.connectionId);
      const unstarted = await autoCreate(
        database,
        workspaceId,
        "command_auto_3",
      );
      expect(unstarted.session.executor?.connectionId).toBe(light.connectionId);
      await startSession(database, first.session.id, "command_auto_1_start");
      await startSession(database, second.session.id, "command_auto_2_start");
      await expect(
        startSession(database, unstarted.session.id, "command_auto_3_start"),
      ).rejects.toMatchObject({
        code: "saturated",
        retryable: true,
        saturation: "account",
      });
      await expect(
        autoCreate(database, workspaceId, "command_auto_4"),
      ).rejects.toMatchObject({
        code: "saturated",
        message: expect.stringContaining(
          "(codex-busy: full 1/1, codex-light: full 1/1, codex-out: signed out). Stop a finished Session, add an account with 'maia login codex --name <name>', or raise a cap with 'maia connection capacity set'.",
        ),
        retryable: true,
        saturation: "account",
      });
      await expect(
        createSession(database, {
          commandId: "command_auto_claude",
          executor: "claude-code",
          workspaceId,
        }),
      ).rejects.toMatchObject({
        code: "resource_not_found",
        message: expect.stringContaining("maia login claude"),
      });
    });
  });

  it("counts started Sessions and refuses accounts that need a person", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const first = await createConnection(database, { name: "codex-a" });
      const second = await createConnection(database, { name: "codex-b" });
      const created = await autoCreate(database, workspaceId, "command_run_1");
      expect(created.session.executor?.connectionId).toBe(first.connectionId);
      await startSession(database, created.session.id, "command_run_start");
      const next = await autoCreate(database, workspaceId, "command_run_2");
      expect(next.session.executor?.connectionId).toBe(second.connectionId);
      const events = await run(
        database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 2,
          sessionId: next.session.id,
        }),
      );
      expect(events.items[0]?.payload).toMatchObject({
        executor: { connectionId: second.connectionId, kind: "codex-cli" },
      });
    });
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const account = await createConnection(database, { name: "codex-off" });
      await run(
        database.recordConnectionUsage(account.connectionId, {
          checkedAt: new Date().toISOString(),
          unavailable: { reason: "signed_out" },
          windows: [],
        }),
      );
      await expect(
        autoCreate(database, workspaceId, "command_off"),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("--refresh"),
        retryable: false,
      });
    });
  });

  it("names the first limit window when every account is limited", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const limited = await createConnection(database, { name: "codex-lim" });
      await run(
        database.recordConnectionLimit({
          connectionId: limited.connectionId,
          limitedUntil: "2099-01-01T00:00:00.000Z",
        }),
      );
      await expect(
        autoCreate(database, workspaceId, "command_auto_limited"),
      ).rejects.toMatchObject({
        code: "saturated",
        message: expect.stringContaining("2099-01-01T00:00:00.000Z"),
      });
    });
  });

  it("binds a Session to an enabled account and projects the executor", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_executor_session",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      expect(created.session.executor).toEqual({
        connectionId: connection.connectionId,
        kind: "codex-cli",
      });
      const shown = await run(database.showSession(created.session.id));
      expect(shown.session.executor).toEqual(created.session.executor);
      expect(
        await run(database.readSessionIdentity(created.session.id)),
      ).toEqual({ profile: "codex", runtime: "codex" });
      const replay = await createSession(database, {
        commandId: "command_executor_session",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      expect(replay.delivery).toBe("duplicate");
      expect(replay.session).toEqual(created.session);
    });
  });

  it("fails closed for unknown or disabled accounts and plain Pi stays unbound", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      await expect(
        createSession(database, {
          commandId: "command_unknown",
          connectionId: "connection_x",
          workspaceId: workspaceId,
        }),
      ).rejects.toMatchObject({ code: "resource_not_found" });
      const connection = await createConnection(database);
      await run(
        database.executeConnectionRequest(actorId, {
          method: "connection.state.set",
          parameters: {
            commandId: "command_disable",
            connectionId: connection.connectionId,
            expectedRevision: "1",
            state: "disabled",
          },
        }),
      );
      await expect(
        createSession(database, {
          commandId: "command_disabled",
          connectionId: connection.connectionId,
          workspaceId: workspaceId,
        }),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
      const pi = await createSession(database, {
        commandId: "command_pi",
        workspaceId: workspaceId,
      });
      expect(pi.session.executor).toBeUndefined();
    });
  });

  it("starts without a provider pool and enforces the account slot cap", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const first = await createSession(database, {
        commandId: "command_first",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const second = await createSession(database, {
        commandId: "command_second",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const started = await startSession(
        database,
        first.session.id,
        "command_start_first",
      );
      expect(started.session.state).toBe("starting");
      expect(started.session.executor).toEqual(first.session.executor);
      await expect(
        startSession(database, second.session.id, "command_start_second"),
      ).rejects.toMatchObject({ code: "saturated", retryable: true });
      const activation = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activation).toEqual([
        expect.objectContaining({
          executor: first.session.executor,
          runtime: "codex",
          sessionId: first.session.id,
        }),
      ]);
      expect(activation[0]?.provider).toBeUndefined();
    });
  });

  it("admits a refused Session once the account's cap is raised", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const [first, second] = await Promise.all(
        ["command_cap_first", "command_cap_second"].map((commandId) =>
          createSession(database, {
            commandId,
            connectionId: connection.connectionId,
            workspaceId,
          }),
        ),
      );
      if (first === undefined || second === undefined)
        throw new Error("Sessions missing.");
      await startSession(database, first.session.id, "command_cap_start_1");
      await expect(
        startSession(database, second.session.id, "command_cap_start_2"),
      ).rejects.toMatchObject({ code: "saturated", retryable: true });
      const widened = await run(
        database.executeConnectionRequest(actorId, {
          method: "connection.capacity.set",
          parameters: {
            commandId: "command_cap_widen",
            connectionId: connection.connectionId,
            expectedRevision: connection.revision,
            maxConcurrentSessions: 2,
          },
        }),
      );
      expect(widened).toMatchObject({
        connection: { maxConcurrentSessions: 2, revision: "2" },
      });
      const started = await startSession(
        database,
        second.session.id,
        "command_cap_start_2_again",
      );
      expect(started.session.state).toBe("starting");
    });
  });

  it("refuses to start while the account is inside a vendor limit window", async () => {
    await withDatabase(async (database, paths) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_limited",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const raw = new DatabaseSync(paths.databasePath);
      try {
        raw
          .prepare(
            "UPDATE connections SET limited_until = '2999-01-01T00:00:00.000Z', revision = revision + 1",
          )
          .run();
      } finally {
        raw.close();
      }
      await expect(
        startSession(database, created.session.id, "command_start_limited"),
      ).rejects.toMatchObject({ code: "saturated" });
    });
  });

  it("refuses a turn while the Session's account is inside a vendor limit window", async () => {
    await withDatabase(async (database, paths) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_turn_limited",
        connectionId: connection.connectionId,
        workspaceId,
      });
      const sessionId = created.session.id;
      await startSession(database, sessionId, "command_start_turn_limited");
      await run(database.claimQueuedSessionActivation(sessionId));
      await run(
        database.completeSessionActivation({
          executableVersion: "0.153.4",
          runtimeSessionId: "thread_limited",
          runtimeThreadId: "thread_limited",
          sessionId,
        }),
      );
      const raw = new DatabaseSync(paths.databasePath);
      try {
        raw
          .prepare(
            "UPDATE connections SET limited_until = '2999-01-01T00:00:00.000Z', revision = revision + 1",
          )
          .run();
      } finally {
        raw.close();
      }
      const { session } = await run(database.showSession(sessionId));
      const parameters = {
        commandId: "command_turn_while_limited",
        expectedRevision: session.revision,
        input: { text: "summarize", type: "text" },
        sessionId,
      } as const;
      await expect(
        run(
          database.sendTurn({
            actorId,
            parameters,
            requestDigest: turnSendRequestDigest(parameters),
          }),
        ),
      ).rejects.toMatchObject({
        code: "saturated",
        message: expect.stringContaining("2999-01-01T00:00:00.000Z"),
      });
    });
  });

  it("storage rejects unbound codex Sessions and binding edits", async () => {
    await withDatabase(async (database, paths) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_bound",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const raw = new DatabaseSync(paths.databasePath);
      try {
        expect(() => {
          raw.exec(`INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
            VALUES ('session_unbound', '${workspaceId}', 1, 'codex', 'codex', 'idle', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
        }).toThrow(/executor binding/u);
        expect(() => {
          raw.exec("DELETE FROM session_executor_bindings");
        }).toThrow(/immutable/u);
        expect(() => {
          raw.exec(
            `UPDATE session_executor_bindings SET connection_id = 'other' WHERE session_id = '${created.session.id}'`,
          );
        }).toThrow(/immutable/u);
      } finally {
        raw.close();
      }
    });
  });
});

const createGateway = async (database: NodeDatabaseResource) => {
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

describe("gateway Connection Session bindings", () => {
  it("refuses a host-authority Session on a named gateway at create", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const gateway = await createGateway(database);
      await expect(
        createSession(database, {
          commandId: "command_gw_host",
          connectionId: gateway.connectionId,
          executor: "claude-code",
          hostAuthority: true,
          model: "anthropic/claude-sonnet-4.5",
          workspaceId,
        }),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("system-default account"),
      });
    });
  });

  it("binds the named executor and model, never auto-selects a gateway, and keeps the cap", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const gateway = await createGateway(database);
      expect(gateway).toMatchObject({
        executor: "gateway",
        gateway: { baseUrl: "https://gateway.example.com" },
      });
      await expect(
        createSession(database, {
          commandId: "command_gw_no_kind",
          connectionId: gateway.connectionId,
          workspaceId,
        }),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("--harness"),
      });
      const input = {
        commandId: "command_gw_claude",
        connectionId: gateway.connectionId,
        executor: "claude-code",
        model: "anthropic/claude-sonnet-4.5",
        workspaceId,
      } as const;
      const created = await createSession(database, input);
      expect(created.session.executor).toEqual({
        connectionId: gateway.connectionId,
        kind: "claude-code",
        model: "anthropic/claude-sonnet-4.5",
      });
      const shown = await run(database.showSession(created.session.id));
      expect(shown.session.executor).toEqual(created.session.executor);
      const replay = await createSession(database, input);
      expect(replay.delivery).toBe("duplicate");
      await expect(
        createSession(database, { ...input, model: "openai/gpt-5" }),
      ).rejects.toMatchObject({ code: "storage_conflict" });
      const codex = await createSession(database, {
        commandId: "command_gw_codex",
        connectionId: gateway.connectionId,
        executor: "codex-cli",
        workspaceId,
      });
      expect(codex.session.executor).toEqual({
        connectionId: gateway.connectionId,
        kind: "codex-cli",
      });
      await expect(
        autoCreate(database, workspaceId, "command_gw_auto"),
      ).rejects.toMatchObject({ code: "resource_not_found" });
      await startSession(database, created.session.id, "command_gw_start");
      await expect(
        startSession(database, codex.session.id, "command_gw_start_2"),
      ).rejects.toMatchObject({ code: "saturated" });
      const activations = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activations[0]?.executor).toEqual(created.session.executor);
    });
  });

  it("refuses another executor on a vendor account and a disabled gateway", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const vendor = await createConnection(database);
      await expect(
        createSession(database, {
          commandId: "command_vendor_kind",
          connectionId: vendor.connectionId,
          executor: "claude-code",
          workspaceId,
        }),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
      const gateway = await createGateway(database);
      await run(
        database.executeConnectionRequest(actorId, {
          method: "connection.state.set",
          parameters: {
            commandId: "command_gw_disable",
            connectionId: gateway.connectionId,
            expectedRevision: "1",
            state: "disabled",
          },
        }),
      );
      await expect(
        createSession(database, {
          commandId: "command_gw_disabled",
          connectionId: gateway.connectionId,
          executor: "codex-cli",
          workspaceId,
        }),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
    });
  });
});

type GrantFixture = Effect.Success<typeof sessionGrantFixture>;

it.effect.each(["create", "start"] as const)(
  "refuses Session %s on a disabled account with a configuration fix, then recovers",
  (operation) =>
    Effect.gen(function* () {
      const fixture = yield* sessionGrantFixture;
      const connectionId = yield* fixture.connect("executor-work");
      const created = yield* fixture.create({ connectionId });
      const original = yield* fixture.database.showSession(created.session.id);
      const setState = (
        state: "disabled" | "enabled",
        expectedRevision: string,
      ) =>
        fixture.database.executeConnectionRequest(actorId, {
          method: "connection.state.set",
          parameters: {
            commandId: `command_${state}`,
            connectionId,
            expectedRevision,
            state,
          },
        });
      yield* setState("disabled", "1");
      const attempt =
        operation === "create"
          ? fixture.create({ connectionId }).pipe(Effect.asVoid)
          : fixture.start(created.session.id).pipe(Effect.asVoid);
      const refusal = yield* Effect.flip(attempt);
      expect(protocolErrorSchema.parse(toProtocolError(refusal))).toEqual({
        code: "configuration_invalid",
        message:
          "The executor connection is disabled. Enable the connection or choose another one.",
        retryable: false,
      });
      expect(
        (yield* fixture.database.showSession(created.session.id)).session,
      ).toEqual(original.session);
      expect(
        (yield* fixture.database.listSessions({ limit: 10 })).items,
      ).toHaveLength(1);
      expect(
        yield* fixture.database.listSessionActivations("queued", 10),
      ).toHaveLength(0);
      yield* setState("enabled", "2");
      yield* attempt;
      yield* attempt;
      expect(
        (yield* fixture.database.listSessions({ limit: 10 })).items,
      ).toHaveLength(operation === "create" ? 2 : 1);
      expect(
        yield* fixture.database.listSessionActivations("queued", 10),
      ).toHaveLength(operation === "start" ? 1 : 0);
    }).pipe(Effect.scoped),
);

/** Binds a Session to a codex account and starts it, so the next one sees the load. */
const bindAndStart = (fixture: GrantFixture) =>
  Effect.gen(function* () {
    const created = yield* fixture.create();
    yield* fixture.start(created.session.id);
    return created.session.executor?.connectionId ?? "";
  });

/** A rotate pool of two accounts of two Sessions each, and an unpooled spare. */
const pooledFixture = Effect.gen(function* () {
  const fixture = yield* sessionGrantFixture;
  const a = yield* fixture.connect("codex-a");
  const b = yield* fixture.connect("codex-b");
  yield* fixture.connect("codex-spare");
  yield* fixture.pool("rotate", [a, b]);
  return { ...fixture, a, b };
});

it.effect(
  "rotates a pool past two Sessions per provider and stops at its caps",
  () =>
    Effect.gen(function* () {
      const fixture = yield* pooledFixture;
      const bound = yield* Effect.forEach(Array.from({ length: 4 }), () =>
        bindAndStart(fixture),
      );
      expect(bound.toSorted()).toEqual(
        [fixture.a, fixture.a, fixture.b, fixture.b].toSorted(),
      );
      expect(yield* Effect.flip(fixture.create())).toMatchObject({
        code: "saturated",
        message: expect.not.stringContaining("codex-spare"),
        saturation: "account",
      });
    }).pipe(Effect.scoped),
);

it.effect("keeps a concurrent burst inside the pool and its caps", () =>
  Effect.gen(function* () {
    const fixture = yield* pooledFixture;
    const { a, b } = fixture;
    const outcomes = yield* Effect.forEach(
      Array.from({ length: 8 }),
      () =>
        bindAndStart(fixture).pipe(
          Effect.match({
            onFailure: (error) => ({ code: error.code }),
            onSuccess: (connectionId) => ({ connectionId }),
          }),
        ),
      { concurrency: "unbounded" },
    );
    const bound = outcomes.flatMap((outcome) =>
      "connectionId" in outcome ? [outcome.connectionId] : [],
    );
    const refusals = outcomes.flatMap((outcome) =>
      "code" in outcome ? [outcome.code] : [],
    );
    const onAccount = (connectionId: string) =>
      bound.filter((value) => value === connectionId).length;
    expect(bound).toHaveLength(4);
    expect(onAccount(a)).toBe(2);
    expect(onAccount(b)).toBe(2);
    expect(refusals).toEqual(Array.from({ length: 4 }, () => "saturated"));
  }).pipe(Effect.scoped),
);

it.effect("fails closed once an account's grant is revoked", () =>
  Effect.gen(function* () {
    const fixture = yield* sessionGrantFixture;
    const account = yield* fixture.connect("codex-work");
    const bound = yield* fixture.create({ connectionId: account });
    yield* fixture.grant(account, false);
    expect(
      yield* Effect.flip(fixture.create({ connectionId: account })),
    ).toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining("maia connection grant set"),
    });
    expect(yield* Effect.flip(fixture.create())).toMatchObject({
      code: "resource_not_found",
      message: expect.stringContaining("maia connection grant set"),
    });
    expect(yield* Effect.flip(fixture.start(bound.session.id))).toMatchObject({
      code: "configuration_invalid",
    });
  }).pipe(Effect.scoped),
);

it.effect("refuses an ungranted account, then admits it once granted", () =>
  Effect.gen(function* () {
    const fixture = yield* sessionGrantFixture;
    const account = yield* fixture.connect("codex-work", { granted: false });
    expect(
      yield* Effect.flip(fixture.create({ connectionId: account })),
    ).toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining(
        `maia connection grant set ${account} --project ${fixture.projectId}`,
      ),
    });
    yield* fixture.grant(account, true);
    const admitted = yield* fixture.create({ connectionId: account });
    expect(admitted.session.executor?.connectionId).toBe(account);
  }).pipe(Effect.scoped),
);

const claudeConnection = (database: NodeDatabaseResource) =>
  createConnection(database, {
    commandId: "command_connection_claude",
    executor: "claude-code",
    name: "claude-work",
  });

describe("Session effort bindings", () => {
  it("binds an effort its executor kind supports and projects it everywhere", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const input = {
        commandId: "command_effort_codex",
        connectionId: connection.connectionId,
        effort: "ultra",
        workspaceId,
      } as const;
      const created = await createSession(database, input);
      expect(created.session.executor).toEqual({
        connectionId: connection.connectionId,
        effort: "ultra",
        kind: "codex-cli",
      });
      const shown = await run(database.showSession(created.session.id));
      expect(shown.session.executor).toEqual(created.session.executor);
      const replayed = await createSession(database, input);
      expect(replayed.delivery).toBe("duplicate");
      await expect(
        createSession(database, { ...input, effort: "max" }),
      ).rejects.toMatchObject({ code: "storage_conflict" });
      await startSession(database, created.session.id, "command_effort_start");
      const activations = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activations[0]?.executor).toEqual(created.session.executor);
    });
  });

  it("rejects an effort the account's executor kind lacks and creates nothing", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const claude = await claudeConnection(database);
      const input = {
        commandId: "command_effort_ultra",
        connectionId: claude.connectionId,
        workspaceId,
      } as const;
      await expect(
        createSession(database, { ...input, effort: "ultra" }),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
        message: expect.stringContaining("low, medium, high, xhigh, max"),
      });
      const created = await createSession(database, {
        ...input,
        effort: "max",
      });
      expect(created.delivery).toBe("new");
      expect(created.session.executor?.effort).toBe("max");
    });
  });

  it("applies the effort to an auto-picked account and to a gateway's executor", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      await claudeConnection(database);
      const picked = await createSession(database, {
        commandId: "command_effort_auto",
        effort: "xhigh",
        executor: "claude-code",
        workspaceId,
      });
      expect(picked.session.executor).toMatchObject({
        effort: "xhigh",
        kind: "claude-code",
      });
      const gateway = await createGateway(database);
      const viaGateway = await createSession(database, {
        commandId: "command_effort_gateway",
        connectionId: gateway.connectionId,
        effort: "low",
        executor: "codex-cli",
        model: "openai/gpt-5",
        workspaceId,
      });
      expect(viaGateway.session.executor).toEqual({
        connectionId: gateway.connectionId,
        effort: "low",
        kind: "codex-cli",
        model: "openai/gpt-5",
      });
    });
  });
});

describe("Session model bindings on vendor accounts", () => {
  it("binds the model a named or auto-picked vendor account takes, and projects it on the record and activation", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const codex = await createConnection(database);
      const claude = await claudeConnection(database);
      const named = await createSession(database, {
        commandId: "command_model_named",
        connectionId: codex.connectionId,
        effort: "high",
        model: "vendor/model-1.5",
        workspaceId,
      });
      expect(named.session.executor).toEqual({
        connectionId: codex.connectionId,
        effort: "high",
        kind: "codex-cli",
        model: "vendor/model-1.5",
      });
      const picked = await createSession(database, {
        commandId: "command_model_picked",
        effort: "max",
        executor: "claude-code",
        model: "model-large-1",
        workspaceId,
      });
      expect(picked.session.executor).toEqual({
        connectionId: claude.connectionId,
        effort: "max",
        kind: "claude-code",
        model: "model-large-1",
      });
      const shown = await run(database.showSession(picked.session.id));
      expect(shown.session.executor).toEqual(picked.session.executor);
      await startSession(database, named.session.id, "command_model_start");
      const activations = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activations[0]?.executor).toEqual(named.session.executor);
    });
  });
});
