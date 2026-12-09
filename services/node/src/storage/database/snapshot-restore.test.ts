import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { crashingFileSystem } from "../../testing/crashing-file-system.js";
import { seedSessionTestWorkspace } from "../../testing/database.js";
import { scopedDirectory } from "../../testing/database-files.js";

import { nodeDatabaseInternals } from "./node-database.js";
import {
  applyPendingRestore,
  restoreFolderOf,
  stagedRestorePath,
  writePendingRestore,
} from "./snapshot-restore.js";

const pathsIn = (root: string): ResolvedProfilePaths => {
  mkdirSync(join(root, "state"), { recursive: true });
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "state", "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: join(root, "state"),
    transport: "unix",
  };
};

const sha256 = (path: string) =>
  `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;

const projects = (path: string): number => {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return Number(
      database.prepare("SELECT count(*) AS value FROM projects").get()?.value,
    );
  } finally {
    database.close();
  }
};

/** Opens and closes a Node database, so a checkpointed file stays behind. */
const makeDatabase = (paths: ResolvedProfilePaths) =>
  Effect.flatMap(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (resource) => resource.release,
  );

const NOW = "2026-12-09T02:00:00.000Z";

/**
 * Node B's database (no Project) with a pending restore of a copy of
 * Node A's (one Project). `digest` overrides the digest the restore
 * confirmed, so the staged copy no longer hashes to it.
 */
const stagedFixture = (digest?: string) =>
  Effect.gen(function* () {
    const root = yield* scopedDirectory;
    const source = pathsIn(join(root, "a"));
    const target = pathsIn(join(root, "b"));
    yield* makeDatabase(source);
    const raw = new DatabaseSync(source.databasePath);
    seedSessionTestWorkspace(raw, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    raw.close();
    yield* makeDatabase(target);
    const confirmed = digest ?? sha256(source.databasePath);
    const staged = stagedRestorePath(target.databasePath, confirmed);
    mkdirSync(restoreFolderOf(target.databasePath), { recursive: true });
    copyFileSync(source.databasePath, staged);
    yield* writePendingRestore(target.databasePath, {
      actorId: "actor_local_user",
      bytes: readFileSync(staged).byteLength,
      commandId: "command_restore_fixture",
      digest: confirmed,
      path: join(root, "node-a.maia-snapshot"),
      receiptId: `receipt_${"a".repeat(32)}`,
      requestDigest: "b".repeat(64),
      secretsToReEnter: [],
      stagedAt: NOW,
    });
    return { before: sha256(target.databasePath), target };
  });

const restoreEntries = (paths: ResolvedProfilePaths) =>
  readdirSync(restoreFolderOf(paths.databasePath)).toSorted();

/** Where the previous database is after a crash: in place, or in the replaced folder. */
const previousDatabase = (paths: ResolvedProfilePaths): string => {
  if (existsSync(paths.databasePath) && projects(paths.databasePath) === 0)
    return paths.databasePath;
  const folder = restoreEntries(paths).find((name) =>
    name.startsWith("replaced-"),
  );
  if (folder === undefined)
    throw new TypeError("the previous database is gone");
  return join(restoreFolderOf(paths.databasePath), folder, "maia.sqlite");
};

describe("snapshot restore apply at start (REC-1b)", () => {
  effectIt.effect(
    "refuses a staged copy whose digest differs, keeps the database byte-identical and opens it next",
    () =>
      Effect.gen(function* () {
        const { before, target } = yield* stagedFixture(
          `sha256:${"0".repeat(64)}`,
        );
        const failure = yield* Effect.flip(makeDatabase(target));
        expect(failure.code).toBe("storage_corrupt");
        expect(failure.message).toContain("verify");
        expect(failure.message).toContain(`sha256:${"0".repeat(64)}`);
        expect(sha256(target.databasePath)).toBe(before);
        expect(restoreEntries(target)).toEqual([
          expect.stringMatching(/^failed-\d+T\d+Z\.json$/u),
        ]);
        yield* makeDatabase(target);
        expect(projects(target.databasePath)).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );

  effectIt.effect(
    "leaves the previous database whole after a crash at each step, and the next start finishes the restore",
    () =>
      Effect.gen(function* () {
        const crashed = yield* Effect.forEach(
          Array.from({ length: 8 }, (_, allowed) => allowed),
          (allowed) =>
            Effect.gen(function* () {
              const { before, target } = yield* stagedFixture();
              const crashing = crashingFileSystem(allowed);
              const attempt = yield* Effect.exit(
                applyPendingRestore(target.databasePath, NOW).pipe(
                  Effect.provide(
                    crashing.layer.pipe(Layer.provide(NodeFileSystem.layer)),
                  ),
                ),
              );
              expect(sha256(previousDatabase(target))).toBe(before);
              yield* makeDatabase(target);
              expect(projects(target.databasePath)).toBe(1);
              expect(restoreEntries(target)).toEqual([
                expect.stringMatching(/^replaced-\d+T\d+Z$/u),
              ]);
              return attempt._tag === "Failure";
            }),
        );
        const crashes = crashed.filter(Boolean);
        expect(crashes.length).toBeGreaterThan(2);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    120_000,
  );
});
