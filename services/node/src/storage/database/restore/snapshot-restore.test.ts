import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import { seedTestConnection } from "../../../testing/connection-access.js";
import { crashingFileSystem } from "../../../testing/crashing-file-system.js";
import { seedSessionTestWorkspace } from "../../../testing/database.js";
import { scopedDirectory } from "../../../testing/database-files.js";
import { nodeDatabaseInternals } from "../index.js";

import {
  applyPendingRestore,
  listSecretReferences,
  type PendingRestore,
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
const NONE: null = JSON.parse("null");

type FixtureOptions = {
  /** Overrides the digest the restore confirmed, so the staged copy no longer hashes to it. */
  readonly digest?: string;
  /** Makes the staged copy a database of a schema newer than this Node reads. */
  readonly newer?: boolean;
  /** What stands at Node B's database path: its database, an empty file or nothing. */
  readonly target?: "database" | "empty" | "none";
};

/** Node B's store as `target` says, before the restore. */
const makeTarget = (paths: ResolvedProfilePaths, target: string) =>
  target === "database"
    ? makeDatabase(paths)
    : Effect.sync(() => {
        if (target === "empty") writeFileSync(paths.databasePath, "");
      });

/**
 * Node B (no Project) with a pending restore of a copy of Node A's
 * database (one Project), shaped by `options`.
 */
const stagedFixture = ({
  digest,
  newer = false,
  target: shape = "database",
}: FixtureOptions = {}) =>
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
    if (newer)
      raw.exec(
        `PRAGMA user_version = ${String(nodeDatabaseInternals.latestSchemaVersion + 1)}`,
      );
    raw.close();
    yield* makeTarget(target, shape);
    const staged = stagedRestorePath(
      target.databasePath,
      "command_restore_fixture",
    );
    mkdirSync(restoreFolderOf(target.databasePath), { recursive: true });
    copyFileSync(source.databasePath, staged);
    yield* writePendingRestore(target.databasePath, {
      actorId: "actor_local_user",
      bytes: readFileSync(staged).byteLength,
      commandId: "command_restore_fixture",
      requestDigest: "b".repeat(64),
      result: {
        digest: digest ?? sha256(source.databasePath),
        method: "node.snapshot.restore.confirm",
        path: join(root, "node-a.maia-snapshot"),
        receiptId: `receipt_${"a".repeat(32)}`,
        replayed: false,
        secretsToReEnter: [],
        state: "staged",
      },
      stagedAt: NOW,
    });
    return {
      before: existsSync(target.databasePath)
        ? sha256(target.databasePath)
        : undefined,
      target,
    };
  });

/** `count` named secret references whose IDs hold `length` padding characters. */
const named = (count: number, length: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${String(index).padStart(5, "0")}${"s".repeat(length)}`,
    name: "value",
    scope: "named" as const,
  }));

/** A staged marker for `command_restore_fixture`, with `result` changed as given. */
const pendingWith = (
  result: Partial<PendingRestore["result"]> = {},
): PendingRestore => ({
  actorId: "actor_local_user",
  bytes: 4096,
  commandId: "command_restore_fixture",
  requestDigest: "b".repeat(64),
  result: {
    digest: `sha256:${"c".repeat(64)}`,
    method: "node.snapshot.restore.confirm",
    path: "/backups/node-a.maia-snapshot",
    receiptId: `receipt_${"a".repeat(32)}`,
    replayed: false,
    secretsToReEnter: [],
    state: "staged",
    ...result,
  },
  stagedAt: NOW,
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
        const { before, target } = yield* stagedFixture({
          digest: `sha256:${"0".repeat(64)}`,
        });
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

  effectIt.effect(
    "applies a restore onto an empty database file a first start left",
    () =>
      Effect.gen(function* () {
        const { target } = yield* stagedFixture({ target: "empty" });
        yield* makeDatabase(target);
        expect(projects(target.databasePath)).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );

  effectIt.effect(
    "finishes a restore that swapped in before a crash, where no database stood",
    () =>
      Effect.gen(function* () {
        const { target } = yield* stagedFixture({ target: "none" });
        yield* applyPendingRestore(target.databasePath, NOW);
        const again = yield* applyPendingRestore(target.databasePath, NOW);
        expect(again?.pending.commandId).toBe("command_restore_fixture");
        yield* makeDatabase(target);
        expect(projects(target.databasePath)).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );

  effectIt.effect(
    "puts the previous database back when the restored one fails to open, and leaves only the failed marker",
    () =>
      Effect.gen(function* () {
        const { before, target } = yield* stagedFixture({ newer: true });
        const failure = yield* Effect.flip(makeDatabase(target));
        expect(failure.message).toContain("stopped at open");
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
    "lists a stored gateway key and not one an environment variable holds",
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        const paths = pathsIn(root);
        yield* makeDatabase(paths);
        const raw = new DatabaseSync(paths.databasePath);
        const gateways: readonly (readonly [string, null | string])[] = [
          ["stored", NONE],
          ["env", "MAIA_GATEWAY_API_KEY_ONE"],
        ];
        gateways.forEach(([name, keyEnvironment]) => {
          raw
            .prepare(
              `INSERT INTO connection_gateways(connection_id, base_url, key_env, created_at)
               VALUES (?, 'https://gateway.example.com', ?, ?)`,
            )
            .run(seedTestConnection(raw, name), keyEnvironment, NOW);
        });
        expect(listSecretReferences(raw)).toEqual([
          { id: "connection_stored", name: "gateway-key", scope: "connection" },
        ]);
        raw.close();
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );
  effectIt.effect(
    "takes the restored copy back off a fresh target when the swap's folder sync fails, so the next start opens no restored database",
    () =>
      Effect.gen(function* () {
        const { target } = yield* stagedFixture({ target: "none" });
        const state = dirname(target.databasePath);
        const syncFails = Layer.effect(
          FileSystem.FileSystem,
          FileSystem.FileSystem.use((real) =>
            Effect.succeed({
              ...real,
              open: (
                path: string,
                options?: Parameters<typeof real.open>[1],
              ) =>
                path === state
                  ? Effect.fail(
                      PlatformError.systemError({
                        _tag: "Unknown",
                        description: "The folder sync failed.",
                        method: "open",
                        module: "FileSystem",
                      }),
                    )
                  : real.open(path, options),
            }),
          ),
        );
        const failure = yield* Effect.flip(
          applyPendingRestore(target.databasePath, NOW).pipe(
            Effect.provide(syncFails.pipe(Layer.provide(NodeFileSystem.layer))),
          ),
        );
        expect(failure.message).toContain("stopped at swap");
        expect(existsSync(target.databasePath)).toBe(false);
        expect(restoreEntries(target)).toEqual([
          expect.stringMatching(/^failed-\d+T\d+Z\.json$/u),
        ]);
        yield* makeDatabase(target);
        expect(projects(target.databasePath)).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );

  effectIt.effect(
    "refuses to stage a marker whose secret list the next start could not read back or record",
    () =>
      Effect.gen(function* () {
        const paths = pathsIn(yield* scopedDirectory);
        mkdirSync(restoreFolderOf(paths.databasePath), { recursive: true });
        const failures = yield* Effect.forEach(
          [named(4097, 1), named(300, 250)],
          (secretsToReEnter) =>
            Effect.flip(
              writePendingRestore(
                paths.databasePath,
                pendingWith({ secretsToReEnter }),
              ),
            ),
        );
        expect(failures.map(({ code }) => code)).toEqual([
          "storage_incompatible",
          "storage_incompatible",
        ]);
        expect(restoreEntries(paths)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );

  effectIt.effect(
    "refuses a marker whose command could leave the restore folder, and a restore folder that is a link",
    () =>
      Effect.gen(function* () {
        const escaping = yield* stagedFixture();
        const marker = join(
          restoreFolderOf(escaping.target.databasePath),
          "pending.json",
        );
        writeFileSync(
          marker,
          JSON.stringify({
            ...JSON.parse(readFileSync(marker, "utf8")),
            commandId: "../../escape",
          }),
        );
        const refused = yield* Effect.flip(makeDatabase(escaping.target));
        expect(refused.code).toBe("storage_corrupt");
        expect(refused.message).toContain("is not a pending snapshot restore");
        expect(sha256(escaping.target.databasePath)).toBe(escaping.before);
        const linked = yield* stagedFixture();
        const folder = restoreFolderOf(linked.target.databasePath);
        const elsewhere = join(dirname(folder), "elsewhere");
        renameSync(folder, elsewhere);
        symlinkSync(elsewhere, folder);
        const unowned = yield* Effect.flip(makeDatabase(linked.target));
        expect(unowned.code).toBe("path_invalid");
        expect(sha256(linked.target.databasePath)).toBe(linked.before);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );
});
