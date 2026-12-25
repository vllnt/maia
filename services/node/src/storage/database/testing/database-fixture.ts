import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, type FileSystem, type Scope } from "effect";
import { afterEach } from "vitest";

import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  configuredConnection,
  leavingUntouched,
  scopedConnection,
  scopedDirectory,
} from "../../../testing/database-files.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
  type PersistedCommand,
} from "../node-database.js";

const roots: string[] = [];

export const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
export const PROCESS_TIMEOUT_MS = 8000;
export const MIGRATIONS_MODULE_URL = new URL(
  "../../../../dist/storage/schema/migrations.js",
  import.meta.url,
).href;

export const pathsIn = (root: string): ResolvedProfilePaths => ({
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

export const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-storage-test-"));
  roots.push(root);
  return pathsIn(root);
};

/** Profile paths in a directory the test's scope removes. */
export const scopedPaths = scopedDirectory.pipe(Effect.map(pathsIn));

export const storageTest = (
  name: string,
  body: Effect.Effect<void, unknown, FileSystem.FileSystem | Scope.Scope>,
) => {
  effectIt.effect(name, () => body.pipe(Effect.provide(NodeFileSystem.layer)));
};

/** Opens the profile at `targetVersion`, expects the refusal, and proves the open touched nothing. */
export const refusedUntouched = (
  paths: ResolvedProfilePaths,
  targetVersion = nodeDatabaseInternals.latestSchemaVersion,
) =>
  leavingUntouched(
    paths.stateDirectory,
    Effect.flip(nodeDatabaseInternals.acquireAtVersion(paths, targetVersion)),
  );

/**
 * A writer on a WAL database whose main file holds marker `a`, with `b` and `c`
 * committed to the log. With `readerHoldsSnapshot`, a second connection starts
 * a read transaction between the two commits, so a checkpoint cannot pass `b`.
 */
export const databaseWithLoggedCommits = (
  paths: ResolvedProfilePaths,
  readerHoldsSnapshot: boolean,
) =>
  Effect.gen(function* () {
    const writer = yield* configuredConnection(
      paths.databasePath,
      (database) => {
        database.exec(
          `PRAGMA wal_autocheckpoint = 0;
         PRAGMA busy_timeout = 0;
         CREATE TABLE marker(value);
         INSERT INTO marker VALUES ('a');
         PRAGMA wal_checkpoint(TRUNCATE);
         INSERT INTO marker VALUES ('b')`,
        );
      },
    );
    if (readerHoldsSnapshot) {
      const reader = yield* scopedConnection(paths.databasePath, {
        readOnly: true,
      });
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM marker").get();
    }
    writer.exec("INSERT INTO marker VALUES ('c')");
    return writer;
  });

export const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const makeCommand = (
  input: Partial<PersistedCommand> = {},
): PersistedCommand => ({
  actorId: "actor_local_user",
  aggregateId: "project_01",
  aggregateType: "project",
  commandId: "command_01",
  eventPayloadJson: '{"name":"Maia"}',
  eventType: "project.created",
  expectedRevision: 0n,
  method: "project.create",
  requestDigest: digest("project.create:Maia"),
  resultJson: '{"id":"project_01"}',
  targetId: "project_01",
  targetType: "project",
  ...input,
});

export const acquire = (
  paths: ResolvedProfilePaths,
  version = nodeDatabaseInternals.latestSchemaVersion,
) => Effect.runPromise(nodeDatabaseInternals.acquireAtVersion(paths, version));

export const release = (resource: NodeDatabaseResource) =>
  Effect.runPromise(resource.release);

export const commit = (
  resource: NodeDatabaseResource,
  command: PersistedCommand,
) => Effect.runPromise(resource.commit(command));

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});
