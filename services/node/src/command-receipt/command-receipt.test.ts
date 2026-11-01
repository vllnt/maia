import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { pruneOldest } from "../events/retention/index.js";
import { executeProjectWorkspaceRequest } from "../project-workspace/application/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
  type PersistedCommand,
} from "../storage/database/index.js";

const roots: string[] = [];

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-receipt-list-app-"));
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

const acquire = (paths: ResolvedProfilePaths) =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

const release = (resource: NodeDatabaseResource) =>
  Effect.runPromise(resource.release);

const inspector = RepositoryInspector.of({
  inspect: () => {
    throw new Error("Receipt list must not inspect a repository.");
  },
  revalidate: () => {
    throw new Error("Receipt list must not revalidate a repository.");
  },
});

const runRequest = (
  database: NodeDatabaseResource,
  request: Parameters<typeof executeProjectWorkspaceRequest>[1],
) =>
  Effect.runPromise(
    executeProjectWorkspaceRequest(database, request).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    ),
  );

const makeCommand = (
  input: Partial<PersistedCommand> & { readonly commandId: string },
): PersistedCommand => ({
  actorId: "actor_local_user",
  aggregateId: input.commandId,
  aggregateType: "project",
  eventPayloadJson: "{}",
  eventType: "project.created",
  expectedRevision: 0n,
  method: "project.register",
  requestDigest: digest(input.commandId),
  resultJson: `{"id":"${input.commandId}","secret":"hidden"}`,
  targetId: input.commandId,
  targetType: "project",
  ...input,
});

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

/** A cutoff after every event the test records. */
const everythingExpiredMs = Date.parse("2100-01-01T00:00:00.000Z");

describe("receipt.list application routing", () => {
  it("lists identities on the ordinary project-workspace path and keeps receipt.get unchanged", async () => {
    const paths = await makePaths();
    const database = await acquire(paths);
    await Effect.runPromise(
      database.commit(
        makeCommand({
          commandId: "command_app_older",
          method: "project.register",
        }),
      ),
    );
    await Effect.runPromise(
      database.commit(
        makeCommand({
          aggregateId: "run_app_newer",
          aggregateType: "orchestration-run",
          commandId: "command_app_newer",
          eventType: "run.created",
          method: "run.create",
          targetId: "run_app_newer",
          targetType: "orchestration-run",
        }),
      ),
    );

    const listed = await runRequest(database, {
      method: "receipt.list",
      parameters: { limit: 8, method: "run.create" },
    });
    expect(listed).toMatchObject({
      items: [{ commandId: "command_app_newer", method: "run.create" }],
      method: "receipt.list",
    });
    expect(JSON.stringify(listed)).not.toContain("hidden");

    const shown = await runRequest(database, {
      method: "receipt.get",
      parameters: { commandId: "command_app_newer" },
    });
    expect(shown).toMatchObject({
      method: "receipt.get",
      receipt: { commandId: "command_app_newer" },
      result: { id: "command_app_newer", secret: "hidden" },
    });

    await expect(
      runRequest(database, {
        method: "receipt.list",
        parameters: { afterCursor: "cursor_missing", limit: 8 },
      }),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    await release(database);
  });
});

describe("receipt.get after the journal is pruned", () => {
  it("marks the receipt only once its event is gone", async () => {
    const paths = await makePaths();
    const database = await acquire(paths);
    await Effect.runPromise(
      database.commit(makeCommand({ commandId: "command_pruned" })),
    );
    const show = () =>
      runRequest(database, {
        method: "receipt.get",
        parameters: { commandId: "command_pruned" },
      });
    expect(await show()).not.toHaveProperty("eventsPruned");

    const writer = new DatabaseSync(paths.databasePath);
    try {
      pruneOldest(writer, {
        cutoffMs: everythingExpiredMs,
        limit: 1000,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
    } finally {
      writer.close();
    }

    expect(await show()).toMatchObject({
      eventsPruned: true,
      receipt: { commandId: "command_pruned" },
    });
    await release(database);
  });
});
