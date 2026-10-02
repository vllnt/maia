import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/request-digest.js";
import type { ResolvedProfilePaths } from "../../runtime/profile-paths.js";
import { nodeDatabaseInternals } from "../../storage/database/node-database.js";

import { executeTerminalRequest } from "./requests.js";

const actorId = "actor_local_user";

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

const openDatabase = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-terminal-requests-"))),
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );
  return yield* Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      pathsIn(root),
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (database) => Effect.orDie(database.release),
  );
});

const registerWorkspace = Effect.fn(function* (
  database: Effect.Success<typeof openDatabase>,
) {
  const parameters = {
    commandId: "command_terminal_project",
    expectedRevision: "0" as const,
    name: "Terminal",
    rootPath: "/repositories/terminal",
  };
  const registered = yield* database.registerProject({
    actorId,
    inspected: {
      branch: "main",
      dirty: false,
      gitCommonDirectory: "/repositories/terminal/.git",
      gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
      headRevision: "a".repeat(40),
      rootIdentity: { device: 1n, inode: 1n },
      rootPath: parameters.rootPath,
    },
    parameters,
    requestDigest: projectWorkspaceRequestDigest({
      method: "project.register",
      parameters,
    }),
    verifyRepositoryIdentity: Effect.void,
  });
  return registered.workspace.id;
});

it.effect(
  "creates one durable terminal and replays the persisted result for the same command",
  () =>
    Effect.gen(function* () {
      const database = yield* openDatabase;
      const workspaceId = yield* registerWorkspace(database);
      const create = {
        method: "terminal.create",
        parameters: {
          commandId: "command_terminal",
          expectedRevision: "0",
          workspaceId,
        },
      } as const;
      const first = yield* executeTerminalRequest(database, create);
      if (first.method !== "terminal.create" || !("accepted" in first))
        throw new Error("Unexpected terminal result.");
      expect(first).toMatchObject({ accepted: false, delivery: "new" });
      const replay = yield* executeTerminalRequest(database, create);
      expect(replay).toEqual({ ...first, delivery: "duplicate" });
      expect(
        yield* executeTerminalRequest(database, {
          method: "terminal.list",
          parameters: { afterCursor: "0", limit: 10, workspaceId },
        }),
      ).toMatchObject({ items: [{ id: first.terminal.id }] });
      expect(
        yield* executeTerminalRequest(database, {
          method: "terminal.show",
          parameters: { terminalId: first.terminal.id },
        }),
      ).toMatchObject({ terminal: { id: first.terminal.id } });
    }).pipe(Effect.scoped),
);

it.effect(
  "rejects a reused command identity with different terminal input",
  () =>
    Effect.gen(function* () {
      const database = yield* openDatabase;
      const workspaceId = yield* registerWorkspace(database);
      yield* executeTerminalRequest(database, {
        method: "terminal.create",
        parameters: {
          commandId: "command_terminal",
          expectedRevision: "0",
          workspaceId,
        },
      });
      const failure = yield* Effect.flip(
        executeTerminalRequest(database, {
          method: "terminal.create",
          parameters: {
            commandId: "command_terminal",
            expectedRevision: "0",
            workspaceId: "workspace_other",
          },
        }),
      );
      expect(failure.code).toBe("storage_conflict");
    }).pipe(Effect.scoped),
);

it.effect("reports an unknown terminal as a typed not-found failure", () =>
  Effect.gen(function* () {
    const database = yield* openDatabase;
    const failure = yield* Effect.flip(
      executeTerminalRequest(database, {
        method: "terminal.show",
        parameters: { terminalId: "terminal_missing" },
      }),
    );
    expect(failure.code).toBe("resource_not_found");
  }).pipe(Effect.scoped),
);
