import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { nodeDatabaseInternals } from "../../../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../../../storage/schema/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../../testing/database/index.js";

export const actorId = "actor_local_user";
export const projectId = "project_01";
export const startedAt = Date.parse("2026-11-19T10:00:00.000Z");

/** A temporary directory that its scope removes when the test ends. */
export const temporaryRoot = (prefix: string) =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), prefix))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );

const nodePaths = (root: string) => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix" as const,
});

const seedWorkspace = (root: string, databasePath: string) => {
  const seeded = makeMigratedTestDatabaseFile(
    databasePath,
    sessionTestRecordedAt,
  );
  try {
    seedSessionTestWorkspace(seeded, {
      projectId,
      revision: 2n,
      workspaceId: "workspace_01",
    });
    seedSessionTestPrimaryCheckout(seeded, {
      path: root,
      workspaceId: "workspace_01",
    });
  } finally {
    seeded.close();
  }
};

/** A migrated Node database seeded with one Workspace and Project, released with its scope. */
export const openDatabase = (root: string) =>
  Effect.gen(function* () {
    const paths = nodePaths(root);
    yield* Effect.sync(() => {
      seedWorkspace(root, paths.databasePath);
    });
    return yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
      (database) => database.release.pipe(Effect.orDie),
    );
  });

export type TestDatabase = Effect.Success<ReturnType<typeof openDatabase>>;
