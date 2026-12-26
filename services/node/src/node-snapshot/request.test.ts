import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  countTableRows,
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import { seedSessionTestWorkspace } from "../testing/database/index.js";
import { scopedDirectory } from "../testing/storage/index.js";

import {
  executeNodeSnapshotRequest,
  type NodeSnapshotRequestServices,
} from "./request.js";

/** A value shaped like a secret, built from plain parts so no scanner mistakes it for one. */
const fakeSecret = `fake-${"x".repeat(20)}`;
const VERSION = "0.1.0-test";

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: join(root, "state"),
  transport: "unix",
});

const withRaw = <TValue>(
  path: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const database = new DatabaseSync(path);
  try {
    return use(database);
  } finally {
    database.close();
  }
};

/**
 * Seeds a Project and a Workspace through a second connection while the
 * Node's own stays open, and keeps the fake secret where the Node keeps
 * secrets: the profile's owner-private store folder and its operator
 * credential, both outside the database.
 */
const seed = (paths: ResolvedProfilePaths) => {
  withRaw(paths.databasePath, (database) => {
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
  });
  mkdirSync(join(paths.stateDirectory, "secret-store"), { recursive: true });
  writeFileSync(
    join(paths.stateDirectory, "secret-store", "named.cred"),
    fakeSecret,
    { mode: 0o600 },
  );
  writeFileSync(paths.credentialPath, fakeSecret, { mode: 0o600 });
};

type Fixture = {
  readonly backups: string;
  readonly database: NodeDatabaseResource;
  readonly paths: ResolvedProfilePaths;
  readonly services: NodeSnapshotRequestServices;
};

const snapshotTest = (
  name: string,
  body: (fixture: Fixture) => Effect.Effect<void, unknown>,
) => {
  effectIt.effect(
    name,
    () =>
      Effect.gen(function* () {
        const root = yield* scopedDirectory;
        const paths = pathsIn(root);
        mkdirSync(paths.stateDirectory, { recursive: true });
        const database = yield* Effect.acquireRelease(
          nodeDatabaseInternals.acquireAtVersion(
            paths,
            nodeDatabaseInternals.latestSchemaVersion,
          ),
          (resource) => Effect.ignore(resource.release),
        );
        seed(paths);
        const backups = join(root, "backups");
        mkdirSync(backups);
        yield* body({
          backups,
          database,
          paths,
          services: { database, maiaVersion: VERSION, profile: "test" },
        });
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    60_000,
  );
};

const create = (services: NodeSnapshotRequestServices, path: string) =>
  executeNodeSnapshotRequest(services, {
    method: "node.snapshot.create",
    parameters: { path },
  });

const preview = (services: NodeSnapshotRequestServices, path: string) =>
  executeNodeSnapshotRequest(services, {
    method: "node.snapshot.restore.preview",
    parameters: { commandId: "command_preview_unit", path },
  });

/**
 * Every file under `root` with its size and modification time, to show a read
 * wrote nothing: the database, its write-ahead log, the state directory and
 * the snapshots. The listing skips SQLite's shared-memory index: every reader of
 * the live database marks it, and it holds no data.
 */
const listing = (root: string): readonly string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith("-shm"))
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const info = statSync(path);
      return `${path} ${String(info.size)} ${String(info.mtimeMs)}`;
    })
    .toSorted();

describe("Node snapshot (REC-1a)", () => {
  snapshotTest(
    "creates a snapshot whose restore preview passes with the matching digest",
    ({ backups, services }) =>
      Effect.gen(function* () {
        const path = join(backups, "node.maia-snapshot");
        const created = yield* create(services, path);
        if (created.method !== "node.snapshot.create")
          throw new TypeError("expected a create result");
        expect(created.manifest.payload.digest).toMatch(
          /^sha256:[a-f0-9]{64}$/u,
        );
        expect(created.bytes).toBe(statSync(path).size);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(readdirSync(backups)).toEqual(["node.maia-snapshot"]);
        const previewed = yield* preview(services, path);
        expect(previewed).toMatchObject({
          manifest: created.manifest,
          method: "node.snapshot.restore.preview",
          migrates: false,
          path,
        });
        if (previewed.method !== "node.snapshot.restore.preview")
          throw new TypeError("expected a preview result");
        expect(previewed.current.schemaVersion).toBe(
          created.manifest.schemaVersion,
        );
        expect(created.manifest.nodeVersion).toBe(VERSION);
        expect(created.manifest.excluded).toEqual(["secret-values"]);
      }),
  );

  snapshotTest(
    "counts every table of the seeded state",
    ({ backups, paths, services }) =>
      Effect.gen(function* () {
        const path = join(backups, "node.maia-snapshot");
        const created = yield* create(services, path);
        if (created.method !== "node.snapshot.create")
          throw new TypeError("expected a create result");
        expect(created.manifest.counts).toEqual(
          withRaw(paths.databasePath, countTableRows),
        );
        expect(created.manifest.counts).toMatchObject({
          projects: 1,
          workspaces: 1,
        });
      }),
  );

  snapshotTest(
    "keeps no clear secret value in the snapshot",
    ({ backups, services }) =>
      Effect.gen(function* () {
        const path = join(backups, "node.maia-snapshot");
        yield* create(services, path);
        const bytes = readFileSync(path);
        expect(bytes.includes(Buffer.from("workspace_01"))).toBe(true);
        expect(bytes.includes(Buffer.from(fakeSecret))).toBe(false);
      }),
  );

  snapshotTest(
    "writes 0 bytes when it previews a restore",
    ({ backups, paths, services }) =>
      Effect.gen(function* () {
        const path = join(backups, "node.maia-snapshot");
        yield* create(services, path);
        const root = join(paths.stateDirectory, "..");
        const before = listing(root);
        yield* preview(services, path);
        expect(listing(root)).toEqual(before);
      }),
  );

  snapshotTest(
    "fails the preview of a truncated snapshot and names the digest",
    ({ backups, paths, services }) =>
      Effect.gen(function* () {
        const path = join(backups, "node.maia-snapshot");
        const created = yield* create(services, path);
        if (created.method !== "node.snapshot.create")
          throw new TypeError("expected a create result");
        const truncated = join(backups, "truncated.maia-snapshot");
        copyFileSync(path, truncated);
        truncateSync(truncated, statSync(path).size - 4096);
        const root = join(paths.stateDirectory, "..");
        const before = listing(root);
        const failure = yield* Effect.flip(preview(services, truncated));
        expect(failure.code).toBe("storage_corrupt");
        expect(failure.message).toContain(created.manifest.payload.digest);
        expect(listing(root)).toEqual(before);
      }),
  );

  snapshotTest(
    "refuses a newer schema, an existing path, a file that is not a snapshot and an attached principal",
    ({ backups, services }) =>
      Effect.gen(function* () {
        const path = join(backups, "node.maia-snapshot");
        const created = yield* create(services, path);
        if (created.method !== "node.snapshot.create")
          throw new TypeError("expected a create result");
        const existing = yield* Effect.flip(create(services, path));
        expect(existing.code).toBe("path_invalid");
        const bytes = readFileSync(path);
        const offset = bytes.indexOf("\n") + 1;
        const payload = join(backups, "payload.sqlite");
        writeFileSync(payload, bytes.subarray(offset));
        const newer = created.manifest.schemaVersion + 1;
        withRaw(payload, (database) => {
          database.exec(`PRAGMA user_version = ${String(newer)}`);
        });
        const rewritten = readFileSync(payload);
        const manifest = {
          ...created.manifest,
          payload: {
            bytes: rewritten.byteLength,
            digest: `sha256:${createHash("sha256").update(rewritten).digest("hex")}`,
          },
          schemaVersion: newer,
        };
        const future = join(backups, "future.maia-snapshot");
        writeFileSync(
          future,
          Buffer.concat([
            Buffer.from(`${JSON.stringify(manifest)}\n`),
            rewritten,
          ]),
        );
        const incompatible = yield* Effect.flip(preview(services, future));
        expect(incompatible.code).toBe("storage_incompatible");
        expect(incompatible.message).toContain(manifest.payload.digest);
        const plain = join(backups, "plain.txt");
        writeFileSync(plain, "not a snapshot\n");
        expect((yield* Effect.flip(preview(services, plain))).code).toBe(
          "storage_corrupt",
        );
        const attached = yield* Effect.flip(
          executeNodeSnapshotRequest(
            services,
            {
              method: "node.snapshot.restore.preview",
              parameters: { commandId: "command_preview_unit", path },
            },
            new Uint8Array([1]),
          ),
        );
        expect(attached.code).toBe("authentication_failed");
      }),
  );
});
