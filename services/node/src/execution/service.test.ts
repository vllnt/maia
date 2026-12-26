import { Buffer } from "node:buffer";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { RepositoryInspector } from "../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import { seedSessionTestProject } from "../testing/database/index.js";

import {
  executionCommandRunRequestDigest,
  executionFileReadRequestDigest,
  workspaceExecutionRequestDigest,
} from "./request-digest/index.js";
import { ExecutionSelection } from "./service.js";
import { executionStoreInternals } from "./storage/index.js";

const roots: string[] = [];
const nullValue: null = JSON.parse("null");

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-execution-test-"));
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

const seedWorkspace = (paths: ResolvedProfilePaths): void => {
  const database = new DatabaseSync(paths.databasePath);
  try {
    database.exec("PRAGMA foreign_keys = ON");
    seedSessionTestProject(database, "project_execution", {
      name: "Execution",
      recordedAt: "2026-08-17T00:00:00.000Z",
    });
    database
      .prepare(
        `INSERT INTO repositories(
          repository_id, project_id, name, location_id, root_path,
          root_path_key, root_device, root_inode, git_common_directory,
          git_common_directory_key, git_common_device, git_common_inode,
          vcs, revision, created_at, updated_at
        ) VALUES (
          'repository_execution', 'project_execution', 'Execution',
          'location_execution', '/code/execution', '/code/execution',
          '1', '2', '/code/execution/.git', '/code/execution/.git',
          '1', '3', 'git', 1, ?, ?
        )`,
      )
      .run("2026-08-17T00:00:00.000Z", "2026-08-17T00:00:00.000Z");
    database
      .prepare(
        `INSERT INTO workspaces(
          workspace_id, project_id, name, kind, state, revision,
          created_at, updated_at
        ) VALUES (
          'workspace_execution', 'project_execution', 'main', 'local-main',
          'ready', 1, ?, ?
        )`,
      )
      .run("2026-08-17T00:00:00.000Z", "2026-08-17T00:00:00.000Z");
    database
      .prepare(
        `INSERT INTO workspace_checkouts(
          checkout_id, workspace_id, repository_id, role, location_id, path,
          path_key, checkout_mode, branch, base_revision, head_revision,
          dirty, ownership_kind, cleanup_policy, creation_receipt_id, state,
          revision, created_at, updated_at
        ) VALUES (
          'checkout_execution', 'workspace_execution', 'repository_execution',
          'primary', 'location_execution', '/code/execution',
          '/code/execution', 'canonical', 'main', ?, ?, 0, 'canonical',
          'never', NULL, 'ready', 1, ?, ?
        )`,
      )
      .run(
        "0000000000000000000000000000000000000000",
        "0000000000000000000000000000000000000000",
        "2026-08-17T00:00:00.000Z",
        "2026-08-17T00:00:00.000Z",
      );
    database
      .prepare(
        `INSERT INTO aggregate_revisions(
          aggregate_type, aggregate_id, revision
        ) VALUES ('workspace', 'workspace_execution', 1)`,
      )
      .run();
  } finally {
    database.close();
  }
};

const acquire = (paths: ResolvedProfilePaths) =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

const release = (database: NodeDatabaseResource) =>
  Effect.runPromise(database.release);

const testInspector: RepositoryInspector["Service"] = {
  inspect: () => Effect.die("Repository inspection is not used."),
  revalidate: () => Effect.void,
};

const bindExecutionInstance = async (
  database: NodeDatabaseResource,
): Promise<string> => {
  const parameters = {
    commandId: "command_execution_bind",
    expectedRevision: "1",
    operation: "set" as const,
    selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" as const },
    workspaceId: "workspace_execution",
  };
  await Effect.runPromise(
    database.configureWorkspaceExecution({
      actorId: "actor_local_user",
      parameters,
      requestDigest: workspaceExecutionRequestDigest(parameters),
      verifyAuthority: Effect.void,
    }),
  );
  const shown = await Effect.runPromise(
    database.showWorkspaceExecution("workspace_execution"),
  );
  if (shown.instance === undefined) throw new Error("Instance bind failed.");
  return shown.instance.id;
};

/**
 * The database every test starts from, migrated once per file. A fresh
 * migration is about 2 s of synchronous SQLite work; repeated in each test,
 * a runner loaded by another worker stretched one past the hang guard.
 */
const template: { root?: Promise<string> } = {};

const migratedDatabase = async (): Promise<string> => {
  template.root ??= mkdtemp(join(tmpdir(), "maia-execution-template-")).then(
    async (root) => {
      const paths = {
        ...(await makePaths()),
        databasePath: join(root, "maia.sqlite"),
      };
      await release(await acquire(paths));
      return root;
    },
  );
  return join(await template.root, "maia.sqlite");
};

/** Fresh paths holding a copy of the migrated database and the seeded Workspace. */
const seededPaths = async (): Promise<ResolvedProfilePaths> => {
  const paths = await makePaths();
  await copyFile(await migratedDatabase(), paths.databasePath);
  seedWorkspace(paths);
  return paths;
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

afterAll(async () => {
  if (template.root !== undefined)
    await rm(await template.root, { force: true, recursive: true });
});

describe("neutral execution selection storage", () => {
  it("seeds the unavailable catalog and persists revision-fenced configuration", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const program = Effect.gen(function* () {
      const execution = yield* ExecutionSelection;
      const catalog = yield* execution.catalog();
      expect(catalog).toMatchObject({
        defaultPolicyId: LOCAL_DEFAULT_POLICY_ID,
        policies: [
          { id: LOCAL_DEFAULT_POLICY_ID, profileIds: [LOCAL_HOST_PROFILE_ID] },
        ],
        profiles: [
          { id: LOCAL_HOST_PROFILE_ID, providerId: LOCAL_HOST_PROVIDER_ID },
        ],
        providers: [
          {
            binding: "unavailable",
            id: LOCAL_HOST_PROVIDER_ID,
            reason: "local_provider_unbound",
            releaseQualified: false,
            unsupportedCapabilities: ["isolation", "ports", "snapshots"],
          },
        ],
      });
      const initial = yield* execution.showWorkspace("workspace_execution");
      expect(initial).toMatchObject({
        resolution: {
          selectedProfileId: LOCAL_HOST_PROFILE_ID,
          source: "node-default",
          status: "unavailable",
        },
        workspace: { revision: "1" },
      });
      const setParameters = {
        commandId: "command_execution_set",
        expectedRevision: "1",
        operation: "set" as const,
        selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" as const },
        workspaceId: "workspace_execution",
      };
      const configured = yield* execution.configureWorkspace(setParameters);
      expect(configured).toMatchObject({
        binding: { selection: setParameters.selection },
        delivery: "new",
        resolution: { source: "workspace", status: "unavailable" },
        workspace: { revision: "2" },
      });
      const bound = yield* execution.showWorkspace("workspace_execution");
      expect(bound).toMatchObject({
        instance: { state: "folder-bound", workspaceId: "workspace_execution" },
      });
      const instanceId = bound.instance?.id;
      expect(instanceId).toEqual(expect.stringMatching(/^exec_/u));
      const duplicate = yield* execution.configureWorkspace(setParameters);
      expect(duplicate).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: configured.receipt.receiptId },
        workspace: { revision: "2" },
      });
      expect(
        (yield* execution.showWorkspace("workspace_execution")).instance?.id,
      ).toBe(instanceId);
      const stale = yield* Effect.flip(
        execution.configureWorkspace({
          commandId: "command_execution_stale",
          expectedRevision: "1",
          operation: "clear",
          workspaceId: "workspace_execution",
        }),
      );
      expect(stale).toMatchObject({
        code: "storage_conflict",
        retryable: true,
      });
      const cleared = yield* execution.configureWorkspace({
        commandId: "command_execution_clear",
        expectedRevision: "2",
        operation: "clear",
        workspaceId: "workspace_execution",
      });
      expect(cleared).toMatchObject({
        delivery: "new",
        resolution: { source: "node-default", status: "unavailable" },
        workspace: { revision: "3" },
      });
      expect(cleared.binding).toBeUndefined();
      expect(
        (yield* execution.showWorkspace("workspace_execution")).instance?.id,
      ).toBe(instanceId);
      return instanceId;
    }).pipe(
      Effect.provide(
        ExecutionSelection.layerFromDatabase(database, testInspector),
      ),
    );
    const instanceId = await Effect.runPromise(program);
    await release(database);

    const restarted = await acquire(paths);
    const afterRestart = await Effect.runPromise(
      restarted.showWorkspaceExecution("workspace_execution"),
    );
    expect(afterRestart).toMatchObject({
      instance: { id: instanceId, state: "folder-bound" },
      resolution: { source: "node-default", status: "unavailable" },
      workspace: { revision: "3" },
    });
    await release(restarted);
  });

  it("serializes concurrent duplicate configuration before workspace preparation", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const parameters = {
      commandId: "command_execution_contended",
      expectedRevision: "1",
      operation: "set" as const,
      selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" as const },
      workspaceId: "workspace_execution",
    };
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const execution = yield* ExecutionSelection;
        return yield* Effect.all(
          [
            execution.configureWorkspace(parameters),
            execution.configureWorkspace(parameters),
          ],
          { concurrency: "unbounded" },
        );
      }).pipe(
        Effect.provide(
          ExecutionSelection.layerFromDatabase(database, testInspector),
        ),
      ),
    );
    expect(results.map((result) => result.delivery).sort()).toEqual([
      "duplicate",
      "new",
    ]);
    expect(results[0]?.receipt.receiptId).toBe(results[1]?.receipt.receiptId);
    expect(results[0]?.workspace.revision).toBe("2");
    expect(results[1]?.workspace.revision).toBe("2");
    await expect(
      Effect.runPromise(database.showWorkspaceExecution("workspace_execution")),
    ).resolves.toMatchObject({
      instance: { state: "folder-bound", workspaceId: "workspace_execution" },
    });
    await release(database);
  });

  it("revalidates the registered folder identity before any bind mutation", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const observed: unknown[] = [];
    const rejectingInspector: RepositoryInspector["Service"] = {
      inspect: () => Effect.die("Repository inspection is not used."),
      revalidate: (identity) => {
        observed.push(identity);
        return Effect.fail(
          makeNodeRuntimeError(
            "repository_invalid",
            "The registered repository identity changed.",
          ),
        );
      },
    };
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const execution = yield* ExecutionSelection;
        return yield* Effect.flip(
          execution.configureWorkspace({
            commandId: "command_execution_replaced",
            expectedRevision: "1",
            operation: "set",
            selection: { id: LOCAL_HOST_PROFILE_ID, kind: "profile" },
            workspaceId: "workspace_execution",
          }),
        );
      }).pipe(
        Effect.provide(
          ExecutionSelection.layerFromDatabase(database, rejectingInspector),
        ),
      ),
    );
    expect(result).toMatchObject({ code: "repository_invalid" });
    expect(observed).toEqual([
      {
        gitCommonDirectory: "/code/execution/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 3n },
        rootIdentity: { device: 1n, inode: 2n },
        rootPath: "/code/execution",
      },
    ]);
    const unchanged = await Effect.runPromise(
      database.showWorkspaceExecution("workspace_execution"),
    );
    expect(unchanged).toMatchObject({ workspace: { revision: "1" } });
    expect(unchanged.instance).toBeUndefined();
    await release(database);
  });

  it("rejects catalog cardinality drift during workspace resolution", async () => {
    const paths = await seededPaths();
    const hostile = new DatabaseSync(paths.databasePath);
    hostile
      .prepare(
        `INSERT INTO execution_provider_descriptors(
          provider_id, provider_kind, deployment_mode, trust_class,
          binding_state, unavailable_reason, built_in, release_qualified,
          revision
        ) VALUES (?, 'local-host', 'agentless', 'trusted_host', 'unavailable',
          'local_provider_unbound', 1, 0, 1)`,
      )
      .run("provider_hostile_extra");
    hostile.close();

    const database = await acquire(paths);
    await expect(
      Effect.runPromise(database.showWorkspaceExecution("workspace_execution")),
    ).rejects.toMatchObject({ code: "storage_corrupt" });
    await release(database);
  });

  it("rejects a hostile built-in provider row during workspace resolution", async () => {
    const paths = await seededPaths();
    const hostile = new DatabaseSync(paths.databasePath);
    hostile.exec("PRAGMA ignore_check_constraints = ON");
    hostile
      .prepare(
        `UPDATE execution_provider_descriptors SET trust_class = 'hostile'
         WHERE provider_id = ?`,
      )
      .run(LOCAL_HOST_PROVIDER_ID);
    expect(() =>
      executionStoreInternals.showWorkspaceExecution(
        hostile,
        "workspace_execution",
      ),
    ).toThrow(expect.objectContaining({ code: "storage_corrupt" }));
    hostile.close();
  });

  it("persists, replays, claims, and settles one receipt-backed command", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const instanceId = await bindExecutionInstance(database);
    const parameters = {
      argv: ["fixture.mjs", "ok"],
      commandId: "command_execution_run",
      executable: process.execPath,
      expectedRevision: "1",
      instanceId,
    };
    const prepared = await Effect.runPromise(
      database.prepareExecutionCommand({
        parameters,
        requestDigest: executionCommandRunRequestDigest(parameters),
      }),
    );
    expect(prepared).toMatchObject({
      delivery: "new",
      operation: {
        cleanup: "pending",
        instanceRevision: "2",
        revision: "1",
        state: "prepared",
      },
      receipt: { aggregateRevision: "2", target: { id: instanceId } },
    });
    await expect(
      Effect.runPromise(
        database.prepareExecutionCommand({
          parameters,
          requestDigest: executionCommandRunRequestDigest(parameters),
        }),
      ),
    ).resolves.toMatchObject({
      delivery: "duplicate",
      operation: { id: prepared.operation.id, state: "prepared" },
      receipt: { receiptId: prepared.receipt.receiptId },
    });

    const claim = await Effect.runPromise(
      database.claimPreparedExecutionCommand(prepared.operation.id),
    );
    expect(claim).toMatchObject({
      arguments_: parameters.argv,
      executable: process.execPath,
      kind: "claimed",
      operation: { revision: "2", state: "running" },
    });
    const conflicting = {
      ...parameters,
      commandId: "command_execution_run_conflict",
      expectedRevision: "3",
    };
    await expect(
      Effect.runPromise(
        database.prepareExecutionCommand({
          parameters: conflicting,
          requestDigest: executionCommandRunRequestDigest(conflicting),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict", retryable: true });
    const settled = await Effect.runPromise(
      database.settleExecutionCommand(prepared.operation.id, {
        exit: { code: 0, signal: nullValue },
        state: "succeeded",
        stderr: new Uint8Array(),
        stdout: Buffer.from("ok\n", "utf8"),
      }),
    );
    expect(settled).toMatchObject({
      cleanup: "clean",
      exit: { code: 0, signal: nullValue },
      revision: "3",
      state: "succeeded",
      stdoutBase64: Buffer.from("ok\n", "utf8").toString("base64"),
    });
    await expect(
      Effect.runPromise(database.showWorkspaceExecution("workspace_execution")),
    ).resolves.toMatchObject({ instance: { revision: "4" } });
    await release(database);
  });

  it("persists and fences one receipt-backed file read across operation kinds", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const instanceId = await bindExecutionInstance(database);
    const parameters = {
      commandId: "command_execution_file_read",
      expectedRevision: "1",
      instanceId,
      relativePath: "src/index.ts",
    };
    const prepared = await Effect.runPromise(
      database.prepareExecutionFileRead({
        parameters,
        requestDigest: executionFileReadRequestDigest(parameters),
      }),
    );
    expect(prepared).toMatchObject({
      delivery: "new",
      operation: { instanceRevision: "2", revision: "1", state: "prepared" },
      receipt: { aggregateRevision: "2", target: { id: instanceId } },
    });
    const conflicting = {
      argv: [],
      commandId: "command_execution_cross_kind_conflict",
      executable: process.execPath,
      expectedRevision: "2",
      instanceId,
    };
    await expect(
      Effect.runPromise(
        database.prepareExecutionCommand({
          parameters: conflicting,
          requestDigest: executionCommandRunRequestDigest(conflicting),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict", retryable: true });
    const claim = await Effect.runPromise(
      database.claimPreparedExecutionFileRead(prepared.operation.id),
    );
    expect(claim).toMatchObject({
      kind: "claimed",
      operation: { revision: "2", state: "running" },
      relativePath: parameters.relativePath,
    });
    const bytes = Buffer.from("hello\n", "utf8");
    const settled = await Effect.runPromise(
      database.settleExecutionFileRead(prepared.operation.id, {
        bytes,
        contentDigest:
          "sha256:5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
        state: "succeeded",
      }),
    );
    expect(settled).toMatchObject({
      byteLength: bytes.byteLength,
      bytesBase64: bytes.toString("base64"),
      revision: "3",
      state: "succeeded",
    });
    await release(database);
  });

  it("recovers a running file read as outcome unknown after restart", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const instanceId = await bindExecutionInstance(database);
    const parameters = {
      commandId: "command_execution_file_recovery",
      expectedRevision: "1",
      instanceId,
      relativePath: "README.md",
    };
    const prepared = await Effect.runPromise(
      database.prepareExecutionFileRead({
        parameters,
        requestDigest: executionFileReadRequestDigest(parameters),
      }),
    );
    await Effect.runPromise(
      database.claimPreparedExecutionFileRead(prepared.operation.id),
    );
    await release(database);

    const restarted = await acquire(paths);
    await expect(
      Effect.runPromise(
        restarted.prepareExecutionFileRead({
          parameters,
          requestDigest: executionFileReadRequestDigest(parameters),
        }),
      ),
    ).resolves.toMatchObject({
      delivery: "duplicate",
      operation: { revision: "3", state: "outcome_unknown" },
    });
    await release(restarted);
  });

  it("recovers a running command as outcome unknown after restart", async () => {
    const paths = await seededPaths();
    const database = await acquire(paths);
    const instanceId = await bindExecutionInstance(database);
    const parameters = {
      argv: ["fixture.mjs"],
      commandId: "command_execution_recovery",
      executable: process.execPath,
      expectedRevision: "1",
      instanceId,
    };
    const prepared = await Effect.runPromise(
      database.prepareExecutionCommand({
        parameters,
        requestDigest: executionCommandRunRequestDigest(parameters),
      }),
    );
    await Effect.runPromise(
      database.claimPreparedExecutionCommand(prepared.operation.id),
    );
    await release(database);

    const restarted = await acquire(paths);
    await expect(
      Effect.runPromise(
        restarted.prepareExecutionCommand({
          parameters,
          requestDigest: executionCommandRunRequestDigest(parameters),
        }),
      ),
    ).resolves.toMatchObject({
      delivery: "duplicate",
      operation: {
        cleanup: "unknown",
        revision: "3",
        state: "outcome_unknown",
      },
    });
    await release(restarted);
  });
});
