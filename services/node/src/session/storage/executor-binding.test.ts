import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ConnectionCreateParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/request-digest.js";
import type { ResolvedProfilePaths } from "../../runtime/profile-paths.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/node-database.js";
import { turnSendRequestDigest } from "../turn/storage/request-digest.js";

import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "./request-digest.js";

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
  return registered.workspace.id;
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
  return result.connection;
};

const createSession = (
  database: NodeDatabaseResource,
  input: {
    readonly commandId: string;
    readonly connectionId?: string;
    readonly workspaceId: string;
  },
) => {
  const { commandId, connectionId, workspaceId } = input;
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    workspaceId,
    ...(connectionId === undefined ? {} : { connectionId }),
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

describe("vendor executor Session bindings", () => {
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
      ).rejects.toMatchObject({ code: "storage_conflict" });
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
