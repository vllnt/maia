import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { ResolvedProfilePaths } from "../../../../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../database/index.js";
import {
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
} from "../../../schema/index.js";

const roots: string[] = [];

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-migration-v13-test-"));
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

const acquire = (paths: ResolvedProfilePaths, version = 13) =>
  Effect.runPromise(nodeDatabaseInternals.acquireAtVersion(paths, version));

const release = (resource: NodeDatabaseResource) =>
  Effect.runPromise(resource.release);

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("schema-v13 Pi RPC authorization migration", () => {
  it("atomically rolls back and recovers while preserving schema v12", async () => {
    const paths = await makePaths();
    const versionTwelve = await acquire(paths, 12);
    await release(versionTwelve);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 13) throw new Error("Pi RPC migration interrupted");
        },
        appliedAt: "2026-08-17T00:00:00.000Z",
        database: interrupted,
        targetVersion: 13,
      });
    }).toThrow(/Pi RPC migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(12);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'pi_rpc_artifact_manifests'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      preserved
        .prepare(
          `SELECT trust_class AS trust FROM execution_provider_descriptors
           WHERE provider_id = 'provider_local_host'`,
        )
        .get(),
    ).toEqual({ trust: "trusted_host" });
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(13);
    await release(recovered);

    const upgraded = new DatabaseSync(paths.databasePath);
    configureDatabase(upgraded);
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'pi_rpc_authorization_permits'",
        )
        .get(),
    ).toEqual({ name: "pi_rpc_authorization_permits" });
    expect(() =>
      upgraded
        .prepare(
          `INSERT INTO pi_rpc_artifact_manifests(
            closure_sha256, package_root_path, package_root_device,
            package_root_inode, package_name, package_version,
            package_manifest_sha256, excluded_bin_entry_count, file_count,
            total_bytes, manifest_bytes, created_at
          ) VALUES (?, '../escape', 1, 1, 'pi', '1.0.0', ?, 0, 1, 1, 1, ?)`,
        )
        .run("a".repeat(64), "b".repeat(64), "2026-08-17T00:00:00.000Z"),
    ).toThrow();
    upgraded.close();
  });

  it("fails closed when the migration checksum is altered", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const database = new DatabaseSync(paths.databasePath);
    configureDatabase(database);
    database
      .prepare(
        "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 13",
      )
      .run();
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
  });
});
