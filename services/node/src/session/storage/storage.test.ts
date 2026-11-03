import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { readPragmaNumber } from "../../storage/schema/index.js";
import {
  turnInterruptRequestDigest,
  turnSendRequestDigest,
} from "../turn/storage/index.js";

import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "./record/index.js";

const roots: string[] = [];

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-session-database-"));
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

const acquire = (
  paths: ResolvedProfilePaths,
  version = nodeDatabaseInternals.latestSchemaVersion,
): Promise<NodeDatabaseResource> =>
  Effect.runPromise(nodeDatabaseInternals.acquireAtVersion(paths, version));

const release = (database: NodeDatabaseResource): Promise<void> =>
  Effect.runPromise(database.release);

const registerWorkspace = async (
  database: NodeDatabaseResource,
): Promise<{ readonly projectId: string; readonly workspaceId: string }> => {
  const parameters = {
    commandId: "command_session_project",
    expectedRevision: "0" as const,
    name: "Maia",
    rootPath: "/repositories/maia",
  };
  const request = { method: "project.register", parameters } as const;
  const registered = await Effect.runPromise(
    database.registerProject({
      actorId: "actor_local_user",
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/maia/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 1n, inode: 1n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest(request),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
  return {
    projectId: registered.project.id,
    workspaceId: registered.workspace.id,
  };
};

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("session NodeDatabase operations", () => {
  it("serializes duplicate creation and survives a real database restart", async () => {
    const paths = await makePaths();
    const database = await acquire(paths);
    const workspace = await registerWorkspace(database);
    const parameters = {
      commandId: "command_session_create",
      expectedRevision: "0",
      workspaceId: workspace.workspaceId,
    } as const;
    const input = {
      actorId: "actor_local_user",
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    };
    const created = await Effect.runPromise(
      Effect.all(
        [database.createSession(input), database.createSession(input)],
        { concurrency: "unbounded" },
      ),
    );
    expect(created.map((result) => result.delivery).toSorted()).toEqual([
      "duplicate",
      "new",
    ]);
    const session = created[0]?.session;
    expect(session).toBeDefined();
    if (session === undefined) throw new Error("Session creation failed.");
    expect(
      await Effect.runPromise(
        database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 32,
          sessionId: session.id,
        }),
      ),
    ).toMatchObject({
      headSessionCursor: "1",
      items: [{ eventType: "session.created", sessionCursor: "1" }],
    });
    await release(database);

    const restarted = await acquire(paths);
    await expect(
      Effect.runPromise(restarted.showSession(session.id)),
    ).resolves.toMatchObject({ method: "session.show", session });
    await expect(
      Effect.runPromise(
        restarted.listSessions({
          afterCursor: "0",
          limit: 10,
          projectId: workspace.projectId,
        }),
      ),
    ).resolves.toMatchObject({ items: [session] });
    await expect(
      Effect.runPromise(
        Effect.all([
          restarted.listSessions({ limit: 10 }),
          restarted.listProjects({ limit: 10 }),
          restarted.listWorkspaces({
            limit: 10,
            projectId: workspace.projectId,
          }),
          restarted.listProjectContext({
            limit: 10,
            projectId: workspace.projectId,
          }),
        ]),
      ),
    ).resolves.toMatchObject([
      { items: [session] },
      { items: [{ id: workspace.projectId }] },
      { items: [{ id: workspace.workspaceId }] },
      { items: [] },
    ]);
    await release(restarted);
  });

  it("migrates a real version-three database through orchestration", async () => {
    const paths = await makePaths();
    const versionThree = await acquire(paths, 3);
    await release(versionThree);
    const before = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(before, "PRAGMA user_version")).toBe(3);
    expect(
      before
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'sessions'")
        .get(),
    ).toBeUndefined();
    before.close();

    const upgraded = await acquire(paths);
    expect(upgraded.health()).toMatchObject({
      schemaTag: nodeDatabaseInternals.schemaTagForVersion(
        nodeDatabaseInternals.latestSchemaVersion,
      ),
      schemaVersion: nodeDatabaseInternals.latestSchemaVersion,
    });
    await release(upgraded);
    const after = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(after, "PRAGMA user_version")).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    expect(
      after
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'sessions'")
        .get(),
    ).toEqual({ name: "sessions" });
    expect(
      after
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name = 'session_runtime_activations'",
        )
        .get(),
    ).toEqual({ name: "session_runtime_activations" });
    expect(
      after
        .prepare("SELECT name FROM sqlite_schema WHERE name = 'session_turns'")
        .get(),
    ).toEqual({ name: "session_turns" });
    expect(
      after
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name = 'orchestration_runs'",
        )
        .get(),
    ).toEqual({ name: "orchestration_runs" });
    after.close();
  });

  it("persists a turn interrupt command through the Effect port and replays it after restart", async () => {
    const paths = await makePaths();
    const database = await acquire(paths);
    const workspace = await registerWorkspace(database);
    const created = await Effect.runPromise(
      database.createSession({
        actorId: "actor_local_user",
        parameters: {
          commandId: "command_session_create_interrupt",
          expectedRevision: "0",
          workspaceId: workspace.workspaceId,
        },
        requestDigest: sessionCreateRequestDigest({
          commandId: "command_session_create_interrupt",
          expectedRevision: "0",
          workspaceId: workspace.workspaceId,
        }),
      }),
    );
    const startParameters = {
      commandId: "command_session_start_interrupt",
      expectedRevision: created.session.revision,
      sessionId: created.session.id,
    } as const;
    await Effect.runPromise(
      database.startSession({
        actorId: "actor_local_user",
        parameters: startParameters,
        provider: {
          model: "gpt-5.5",
          poolId: "pool_default",
          providerId: "provider_default",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      }),
    );
    const activation = await Effect.runPromise(
      database.claimQueuedSessionActivation(created.session.id),
    );
    expect(activation).toBeDefined();
    await Effect.runPromise(
      database.completeSessionActivation({
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_interrupt_port",
        runtimeThreadId: "runtime_thread_interrupt_port",
        sessionId: created.session.id,
      }),
    );
    const ready = await Effect.runPromise(
      database.showSession(created.session.id),
    );
    const sendParameters = {
      commandId: "command_turn_send_interrupt_port",
      expectedRevision: ready.session.revision,
      input: { text: "Interrupt through the database port.", type: "text" },
      sessionId: created.session.id,
    } as const;
    const sent = await Effect.runPromise(
      database.sendTurn({
        actorId: "actor_local_user",
        parameters: sendParameters,
        requestDigest: turnSendRequestDigest(sendParameters),
      }),
    );
    await Effect.runPromise(database.claimNextQueuedTurn(created.session.id));
    await Effect.runPromise(
      database.markTurnRunning({
        runtimeTurnId: "runtime_turn_interrupt_port",
        turnId: sent.turn.id,
      }),
    );
    const shown = await Effect.runPromise(
      database.showSession(created.session.id),
    );
    const interruptParameters = {
      commandId: "command_turn_interrupt_port",
      expectedRevision: shown.session.revision,
      turnId: sent.turn.id,
    };
    const prepared = await Effect.runPromise(
      database.prepareTurnInterrupt({
        actorId: "actor_local_user",
        parameters: interruptParameters,
        requestDigest: turnInterruptRequestDigest(interruptParameters),
      }),
    );
    expect(prepared).toMatchObject({
      delivery: "new",
      method: "turn.interrupt",
      nativeRequired: true,
      phase: "prepared",
    });
    await release(database);

    const restarted = await acquire(paths);
    const duplicate = await Effect.runPromise(
      restarted.prepareTurnInterrupt({
        actorId: "actor_local_user",
        parameters: interruptParameters,
        requestDigest: turnInterruptRequestDigest(interruptParameters),
      }),
    );
    expect(duplicate).toEqual({ ...prepared, delivery: "duplicate" });
    const claimed = await Effect.runPromise(
      restarted.claimPreparedTurnInterrupt(prepared.receipt.commandId),
    );
    expect(claimed).toMatchObject({
      kind: "claimed",
      runtimeTurnId: "runtime_turn_interrupt_port",
      turnId: sent.turn.id,
    });
    const secondClaim = await Effect.runPromise(
      restarted.claimPreparedTurnInterrupt(prepared.receipt.commandId),
    );
    expect(secondClaim).toMatchObject({
      kind: "not-dispatchable",
      phase: "dispatching",
    });
    await release(restarted);
  });
});
