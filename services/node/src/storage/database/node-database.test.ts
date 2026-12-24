import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  link,
  lstat,
  mkdtemp,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Logger,
  type Scope,
} from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { appendEvent } from "../../events/index.js";
import { projectWorkspaceRequestDigest } from "../../project-workspace/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  failSessionActivation,
  startSession,
} from "../../session/storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../session/storage/record/index.js";
import {
  claimNextQueuedTurn,
  failTurn,
  markTurnRunning,
  sendTurn,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import {
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
} from "../../testing/database.js";
import {
  configuredConnection,
  databaseFileName,
  editedChecksum,
  futureMigration,
  holdHotWal,
  leavingUntouched,
  migratedTo,
  scopedConnection,
  scopedDirectory,
  snapshotTree,
  visitDatabase,
  writeDatabase,
  writeOrphanedWal,
} from "../../testing/database-files.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  sqlitePolicy,
} from "../schema/index.js";

import { createMigrationBackup } from "./file/index.js";
import {
  NodeDatabase,
  nodeDatabaseInternals,
  type NodeDatabaseResource,
  type PersistedCommand,
} from "./node-database.js";
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
const PROCESS_TIMEOUT_MS = 8000;
const MIGRATIONS_MODULE_URL = new URL(
  "../../../dist/storage/schema/migrations.js",
  import.meta.url,
).href;
const roots: string[] = [];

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

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-storage-test-"));
  roots.push(root);
  return pathsIn(root);
};

/** Profile paths in a directory the test's scope removes. */
const scopedPaths = scopedDirectory.pipe(Effect.map(pathsIn));

const storageTest = (
  name: string,
  body: Effect.Effect<void, unknown, FileSystem.FileSystem | Scope.Scope>,
) => {
  effectIt.effect(name, () => body.pipe(Effect.provide(NodeFileSystem.layer)));
};

/** Opens the profile at `targetVersion`, expects the refusal, and proves the open touched nothing. */
const refusedUntouched = (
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
const databaseWithLoggedCommits = (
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

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const seedRunningLiveTerminal = (
  paths: ResolvedProfilePaths,
  terminalId: string,
): void => {
  const database = new DatabaseSync(paths.databasePath);
  configureDatabase(database);
  const recordedAt = "2026-08-12T02:00:00.000Z";
  const createCommandId = `command_create_${terminalId}`;
  const requestDigest = digest(createCommandId);
  database.exec("BEGIN IMMEDIATE");
  try {
    database
      .prepare(
        `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
      VALUES (?, 'Live Terminal', 1, ?, ?)`,
      )
      .run(`container_${terminalId}`, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO projects(
          project_id, name, revision, created_at, updated_at, container_id
        ) VALUES (?, 'Live Terminal', 1, ?, ?, ?)`,
      )
      .run(
        `project_${terminalId}`,
        recordedAt,
        recordedAt,
        `container_${terminalId}`,
      );
    database
      .prepare(
        `INSERT INTO workspaces(
          workspace_id, project_id, name, kind, state, revision,
          created_at, updated_at
        ) VALUES (?, ?, 'main', 'local-main', 'ready', 1, ?, ?)`,
      )
      .run(
        `workspace_${terminalId}`,
        `project_${terminalId}`,
        recordedAt,
        recordedAt,
      );
    database
      .prepare(
        `INSERT INTO terminals(
          terminal_id, workspace_id, workspace_revision, platform,
          unavailability_code, state, revision, chunk_head, created_at,
          updated_at
        ) VALUES (?, ?, 1, 'darwin', 'terminal_containment_unsupported',
          'unavailable', 1, 0, ?, ?)`,
      )
      .run(terminalId, `workspace_${terminalId}`, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO terminal_live_generations(
          terminal_id, generation, cleanup_state, created_at, updated_at
        ) VALUES (?, 1, 'pending', ?, ?)`,
      )
      .run(terminalId, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO terminal_live_sessions(
          terminal_id, generation, state, cleanup_state, revision,
          columns, rows, created_at, updated_at
        ) VALUES (?, 1, 'creating', 'pending', 1, 80, 24, ?, ?)`,
      )
      .run(terminalId, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO terminal_live_mutations(
          command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
          request_digest, effect_phase, dispatch_state, created_at, updated_at
        ) VALUES (?, ?, 1, 1, 1, 'terminal.create', ?, 'native-effect',
          'prepared', ?, ?)`,
      )
      .run(createCommandId, terminalId, requestDigest, recordedAt, recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching'
         WHERE command_id = ?`,
      )
      .run(createCommandId);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'attempted'
         WHERE command_id = ?`,
      )
      .run(createCommandId);
    database
      .prepare(
        `INSERT INTO command_receipts(
          command_id, receipt_id, method, request_digest, result_json,
          event_cursor, created_at, actor_id, target_type, target_id
        ) VALUES (?, ?, 'terminal.create', ?, '{"accepted":true}', 0, ?,
          'actor_local_user', 'terminal', ?)`,
      )
      .run(
        createCommandId,
        `receipt_${createCommandId}`,
        requestDigest,
        recordedAt,
        terminalId,
      );
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'acknowledged',
           acknowledgement_command_id = command_id,
           acknowledgement_kind = 'process-started',
           acknowledgement_digest = ?
         WHERE command_id = ?`,
      )
      .run(requestDigest, createCommandId);
    database
      .prepare(
        `UPDATE terminal_live_sessions SET state = 'running', revision = 2
         WHERE terminal_id = ?`,
      )
      .run(terminalId);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  } finally {
    database.close();
  }
};

const readLiveMutationState = (
  paths: ResolvedProfilePaths,
  commandId: string,
): string | undefined => {
  const database = new DatabaseSync(paths.databasePath, { readOnly: true });
  try {
    return (
      database
        .prepare(
          `SELECT dispatch_state AS dispatchState
           FROM terminal_live_mutations WHERE command_id = ?`,
        )
        .get(commandId) as undefined | { readonly dispatchState: string }
    )?.dispatchState;
  } finally {
    database.close();
  }
};

const makeCommand = (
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

const acquire = (
  paths: ResolvedProfilePaths,
  version = nodeDatabaseInternals.latestSchemaVersion,
) => Effect.runPromise(nodeDatabaseInternals.acquireAtVersion(paths, version));

const release = (resource: NodeDatabaseResource) =>
  Effect.runPromise(resource.release);

const commit = (resource: NodeDatabaseResource, command: PersistedCommand) =>
  Effect.runPromise(resource.commit(command));

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("NodeDatabase", () => {
  it("preloads the built-in SQLite runtime without creating profile state", async () => {
    const paths = await makePaths();
    await Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* NodeDatabase;
        yield* Effect.all([database.preload, database.preload], {
          concurrency: 2,
          discard: true,
        });
      }).pipe(Effect.provide(NodeDatabase.layer)),
    );
    await expect(access(paths.databasePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reports event retention only while the connection is open and the caller gives a time", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    expect(resource.health().events).toBeUndefined();
    expect(resource.health(Date.now()).events).toEqual({ excessBytes: 0 });
    await Effect.runPromise(resource.recordEventCheckpoint(true));
    expect(resource.health(Date.now()).events).toMatchObject({
      checkpointBlocked: true,
    });
    await release(resource);
    const closed = resource.health(Date.now());
    expect(closed.integrity).toBe("unavailable");
    expect(closed.events).toBeUndefined();
  });

  it("reports storage as unavailable when the journal counters are missing", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    try {
      const other = new DatabaseSync(paths.databasePath);
      other.exec("DELETE FROM event_journal_meta");
      other.close();
      const health = resource.health(Date.now());
      expect(health.integrity).toBe("unavailable");
      expect(health.events).toBeUndefined();
      expect(resource.health().integrity).toBe("ok");
    } finally {
      await release(resource);
    }
  });

  it("readies every webhook in a prune batch's transaction before the batch deletes", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const webhookId = `hook_${"a".repeat(32)}`;
    try {
      const other = new DatabaseSync(paths.databasePath);
      other
        .prepare(
          `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
           VALUES (?, 'actor_local_user', '{}', 'active', 1, '', ?, ?)`,
        )
        .run(webhookId, old, old);
      const started = appendEvent(other, {
        aggregateId: "session_1",
        aggregateSequence: 1n,
        aggregateType: "session",
        kind: "session.runtime.started",
        payloadJson: "{}",
        recordedAt: old,
        version: 1,
      });
      other.close();
      const batch = await Effect.runPromise(
        resource.pruneEventJournalBatch({
          cutoffMs: Date.parse(old) + 1,
          limit: 1000,
          maxBytes: Number.MAX_SAFE_INTEGER,
        }),
      );
      expect(batch.deleted).toBeGreaterThan(0);
      const check = new DatabaseSync(paths.databasePath, { readOnly: true });
      try {
        expect(
          check
            .prepare(
              "SELECT running_through AS mark FROM webhooks WHERE webhook_id = ?",
            )
            .get(webhookId)?.mark,
        ).toBeGreaterThanOrEqual(Number(started.sequence));
        expect(
          check
            .prepare(
              "SELECT session_id AS id FROM webhook_session_running WHERE webhook_id = ?",
            )
            .all(webhookId)
            .map((row) => row.id),
        ).toEqual(["session_1"]);
      } finally {
        check.close();
      }
    } finally {
      await release(resource);
    }
  });

  it("signs event cursors with a key that survives a restart", async () => {
    const paths = await makePaths();
    const first = await acquire(paths);
    const opening = await Effect.runPromise(first.journalReader.read({}));
    await release(first);
    if (opening.status !== "ok")
      throw new Error("The first read must be a page.");
    const keyPath = join(paths.stateDirectory, "event-cursor.key");
    const keyStat = await lstat(keyPath);
    expect(keyStat.mode & 0o777).toBe(0o600);
    const second = await acquire(paths);
    try {
      const resumed = await Effect.runPromise(
        second.journalReader.read({ since: opening.next }),
      );
      expect(resumed.status).toBe("ok");
    } finally {
      await release(second);
    }
  });

  it("serves other operations when the event cursor key is unsafe", async () => {
    const paths = await makePaths();
    const first = await acquire(paths);
    await Effect.runPromise(first.journalReader.read({}));
    await release(first);
    await chmod(join(paths.stateDirectory, "event-cursor.key"), 0o644);
    const resource = await acquire(paths);
    try {
      await commit(resource, makeCommand());
      await expect(
        Effect.runPromise(resource.journalReader.read({})),
      ).rejects.toThrow(/cursor key/u);
      const rows = () => {
        const reader = new DatabaseSync(paths.databasePath, { readOnly: true });
        try {
          return reader.prepare("SELECT count(*) AS n FROM domain_events").get()
            ?.n;
        } finally {
          reader.close();
        }
      };
      const before = rows();
      // A prune cannot ready the webhooks without the key, so it deletes nothing.
      await expect(
        Effect.runPromise(
          resource.pruneEventJournalBatch({
            cutoffMs: Date.now() + 60_000,
            limit: 1000,
            maxBytes: 0,
          }),
        ),
      ).rejects.toThrow(/cursor key/u);
      expect(rows()).toBe(before);
    } finally {
      await release(resource);
    }
  });

  it("commits Codex authorization and its indexed receipt in one storage transaction", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    try {
      const policy = {
        adapterVersion: "codex-app-server-v1",
        sandboxPolicyRevision: "adr-009-codex-sandbox-v1",
        vouchPolicyRevision: "adr-009-codex-vouch-v1",
      } as const;
      const plan = await Effect.runPromise(
        resource.createCodexIntegrationPlan({
          commandId: "request_plan_codex_01",
          planId: "plan_codex_01",
          requestDigest: digest("integration.plan.codex"),
          target: {
            ...policy,
            executableIdentity: {
              device: "16777234",
              inode: "123456789",
              sizeBytes: "1048576",
            },
            executablePath: "/opt/maia/bin/codex",
            executableSha256: "a".repeat(64),
            ownerKinds: ["codex-probe", "codex-session"],
          },
        }),
      );
      expect(plan.planId).toBe("plan_codex_01");

      let verificationCount = 0;
      const applyInput = {
        commandId: "command_apply_codex_01",
        planId: plan.planId,
        policy,
        requestDigest: digest("integration.apply.codex:plan_codex_01"),
      } as const;
      const applied = await Effect.runPromise(
        resource.applyCodexIntegrationAuthorization({
          ...applyInput,
          verifyTargetIdentity: () => {
            verificationCount += 1;
          },
        }),
      );
      expect(applied.delivery).toBe("new");
      expect(applied.authorization.state).toBe("active");
      expect(verificationCount).toBe(1);
      const replay = await Effect.runPromise(
        resource.applyCodexIntegrationAuthorization({
          ...applyInput,
          verifyTargetIdentity: () => {
            throw new Error("Replay must not revalidate the filesystem.");
          },
        }),
      );
      expect(replay.delivery).toBe("duplicate");
      expect(replay.receipt).toEqual(applied.receipt);
      expect(verificationCount).toBe(1);
      expect(applied.receipt.target).toEqual({
        id: "codex",
        type: "integration-authorization",
      });

      const recovered = await Effect.runPromise(
        resource.getReceipt("command_apply_codex_01"),
      );
      expect(recovered.receipt).toEqual(applied.receipt);
      expect(JSON.stringify(recovered.result)).not.toContain(
        "/opt/maia/bin/codex",
      );
      const listed = await Effect.runPromise(
        resource.listReceipts({
          limit: 8,
          method: "integration.apply.codex",
        }),
      );
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]?.commandId).toBe("command_apply_codex_01");
      expect(
        await Effect.runPromise(
          resource.acpIntegrationOperations("codex").show(),
        ),
      ).toEqual(
        await Effect.runPromise(resource.showCodexIntegrationAuthorization()),
      );
      expect(
        await Effect.runPromise(
          resource.acpIntegrationOperations("antigravity").show(),
        ),
      ).toBeUndefined();
      expect(
        await Effect.runPromise(
          resource.acpIntegrationOperations("grok-cli").show(),
        ),
      ).toBeUndefined();
    } finally {
      await release(resource);
    }
  });

  it("rolls back the complete fresh migration batch after hard process interruption", async () => {
    const paths = await makePaths();
    const script = `
      import { DatabaseSync } from "node:sqlite";
      import { configureDatabase, migrationInternals } from ${JSON.stringify(MIGRATIONS_MODULE_URL)};
      const database = new DatabaseSync(process.argv[1]);
      configureDatabase(database);
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 1) process.exit(91);
        },
        appliedAt: "2026-08-09T00:00:00.000Z",
        database,
        targetVersion: 2,
      });
    `;
    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", script, paths.databasePath],
      {
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status, child.stderr).toBe(91);

    const database = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(readPragmaNumber(database, "PRAGMA application_id")).toBe(0);
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(0);
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([]);
    } finally {
      database.close();
    }
    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const initialized = new DatabaseSync(paths.databasePath, {
      readOnly: true,
    });
    try {
      expect(readPragmaNumber(initialized, "PRAGMA application_id")).toBe(
        sqlitePolicy.applicationId,
      );
    } finally {
      initialized.close();
    }
  });

  it("rejects a foreign application identifier without claiming or migrating it", async () => {
    const paths = await makePaths();
    const foreignApplicationId = 0x12_34_56_78;
    const foreign = new DatabaseSync(paths.databasePath);
    try {
      foreign.exec(`PRAGMA application_id = ${String(foreignApplicationId)}`);
    } finally {
      foreign.close();
    }

    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(readPragmaNumber(preserved, "PRAGMA application_id")).toBe(
        foreignApplicationId,
      );
      expect(
        preserved
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([]);
    } finally {
      preserved.close();
    }
  });

  it("atomically rolls back and recovers the version five activation migration", async () => {
    const paths = await makePaths();
    const versionFour = await acquire(paths, 4);
    await release(versionFour);
    const script = `
      import { DatabaseSync } from "node:sqlite";
      import { configureDatabase, migrationInternals } from ${JSON.stringify(MIGRATIONS_MODULE_URL)};
      const database = new DatabaseSync(process.argv[1]);
      configureDatabase(database);
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 5) process.exit(91);
        },
        appliedAt: "2026-08-10T00:00:00.000Z",
        database,
        targetVersion: 5,
      });
    `;
    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", script, paths.databasePath],
      {
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status, child.stderr).toBe(91);

    const interrupted = new DatabaseSync(paths.databasePath, {
      readOnly: true,
    });
    expect(readPragmaNumber(interrupted, "PRAGMA user_version")).toBe(4);
    expect(
      interrupted
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_runtime_activations'",
        )
        .get(),
    ).toBeUndefined();
    interrupted.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
  });

  it("atomically rolls back and recovers the version six turn migration", async () => {
    const paths = await makePaths();
    const versionFive = await acquire(paths, 5);
    await release(versionFive);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 6) {
            throw new Error("turn migration interrupted");
          }
        },
        appliedAt: "2026-08-10T00:00:00.000Z",
        database: interrupted,
        targetVersion: 6,
      });
    }).toThrow(/turn migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(5);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_turns'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_turns'",
        )
        .get(),
    ).toEqual({ name: "session_turns" });
    upgraded.close();
  });

  it("atomically rolls back and recovers the version seven terminal migration", async () => {
    const paths = await makePaths();
    const versionSix = await acquire(paths, 6);
    await release(versionSix);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 7) {
            throw new Error("terminal migration interrupted");
          }
        },
        appliedAt: "2026-08-11T00:00:00.000Z",
        database: interrupted,
        targetVersion: 7,
      });
    }).toThrow(/terminal migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(6);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'terminals'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'terminals'",
        )
        .get(),
    ).toEqual({ name: "terminals" });
    upgraded.close();
  });

  it("atomically rolls back and recovers the version eight orchestration migration", async () => {
    const paths = await makePaths();
    const versionSeven = await acquire(paths, 7);
    await release(versionSeven);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 8) {
            throw new Error("orchestration migration interrupted");
          }
        },
        appliedAt: "2026-08-11T00:00:00.000Z",
        database: interrupted,
        targetVersion: 8,
      });
    }).toThrow(/orchestration migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(7);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'orchestration_runs'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'orchestration_runs'",
        )
        .get(),
    ).toEqual({ name: "orchestration_runs" });
    upgraded.close();
  });

  it("appends version nine without rewriting legacy Terminal or orchestration identity", async () => {
    const paths = await makePaths();
    const versionEight = await acquire(paths, 8);
    await release(versionEight);
    const terminalId = "terminal_v8_preserved";
    const seeded = new DatabaseSync(paths.databasePath);
    configureDatabase(seeded);
    seeded.exec(`
      INSERT INTO projects(project_id, name, revision, created_at, updated_at)
      VALUES ('project_v8', 'Project', 1, '2026-08-11T00:00:00.000Z', '2026-08-11T00:00:00.000Z');
INSERT INTO repositories(repository_id,project_id,name,location_id,
root_path,root_path_key,root_device,root_inode,git_common_directory,
git_common_directory_key,git_common_device,git_common_inode,vcs,
revision, created_at, updated_at) VALUES ('repository_v8', 'project_v8',
'Repository', 'location_v8', '/repositories/v8', '/repositories/v8', '8',
'1', '/repositories/v8/.git', '/repositories/v8/.git', '8', '2', 'git', 1,
'2026-08-11T00:00:00.000Z', '2026-08-11T00:00:00.000Z');
      INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (
        'workspace_v8', 'project_v8', 'main', 'local-main', 'ready', 1,
        '2026-08-11T00:00:00.000Z', '2026-08-11T00:00:00.000Z'
      );
      INSERT INTO workspace_checkouts(checkout_id, workspace_id, repository_id,
      role, location_id, path, path_key, checkout_mode, branch, base_revision,
      head_revision, dirty, ownership_kind, cleanup_policy, creation_receipt_id,
      state, revision, created_at, updated_at) VALUES ('checkout_v8', 'workspace_v8',
      'repository_v8', 'primary', 'location_v8', '/repositories/v8',
      '/repositories/v8', 'canonical', 'main', '${"a".repeat(40)}',
      '${"a".repeat(40)}', 0, 'canonical', 'never', NULL, 'ready', 1,
      '2026-08-11T00:00:00.000Z', '2026-08-11T00:00:00.000Z');
      INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES (
        '${terminalId}', 'workspace_v8', 1, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0,
        '2026-08-11T00:00:00.000Z', '2026-08-11T00:00:00.000Z'
      );
    `);
    seeded.close();
    const versionEightReader = await acquire(paths, 8);
    const terminal = await Effect.runPromise(
      versionEightReader.showTerminal(terminalId),
    );
    await release(versionEightReader);

    const before = new DatabaseSync(paths.databasePath, { readOnly: true });
    const legacyRow = before
      .prepare(
        `SELECT terminal_id, workspace_id, workspace_revision, platform,
          unavailability_code, state, revision, chunk_head, created_at, updated_at
         FROM terminals WHERE terminal_id = ?`,
      )
      .get(terminalId);
    before.close();

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 9)
            throw new Error("live terminal migration interrupted");
        },
        appliedAt: "2026-08-12T00:00:00.000Z",
        database: interrupted,
        targetVersion: 9,
      });
    }).toThrow(/live terminal migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(8);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'terminal_live_sessions'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      preserved
        .prepare(
          `SELECT terminal_id, workspace_id, workspace_revision, platform,
            unavailability_code, state, revision, chunk_head, created_at, updated_at
           FROM terminals WHERE terminal_id = ?`,
        )
        .get(terminalId),
    ).toEqual(legacyRow);
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    expect(await Effect.runPromise(recovered.showTerminal(terminalId))).toEqual(
      terminal,
    );
    await release(recovered);

    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare("SELECT count(*) AS count FROM terminal_live_sessions")
        .get(),
    ).toEqual({ count: 0 });
    expect(
      upgraded
        .prepare(
          `SELECT terminal_id, workspace_id, workspace_revision, platform,
            unavailability_code, state, revision, chunk_head, created_at, updated_at
           FROM terminals WHERE terminal_id = ?`,
        )
        .get(terminalId),
    ).toEqual(legacyRow);
    upgraded.close();
  });

  it("lists newest receipts through NodeDatabase after the schema-v10 index migration", async () => {
    const paths = await makePaths();
    const versionNine = await acquire(paths, 9);
    await release(versionNine);
    const seeded = new DatabaseSync(paths.databasePath);
    configureDatabase(seeded);
    seeded
      .prepare(
        `INSERT INTO command_receipts(
          command_id, receipt_id, method, request_digest, result_json,
          event_cursor, created_at, actor_id, target_type, target_id
        ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        "command_list_older",
        "receipt_list_older",
        "project.register",
        digest("list-older"),
        '{"secret":"older-result"}',
        "2026-08-15T10:00:00.000Z",
        "actor_local_user",
        "project",
        "project_list_older",
      );
    seeded
      .prepare(
        `INSERT INTO command_receipts(
          command_id, receipt_id, method, request_digest, result_json,
          event_cursor, created_at, actor_id, target_type, target_id
        ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        "command_list_newer",
        "receipt_list_newer",
        "run.create",
        digest("list-newer"),
        '{"secret":"newer-result"}',
        "2026-08-15T12:00:00.000Z",
        "actor_local_user",
        "orchestration-run",
        "run_list_newer",
      );
    seeded.close();

    const resource = await acquire(paths);
    expect(resource.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    const page = await Effect.runPromise(
      resource.listReceipts({
        actor: "actor_local_user",
        limit: 8,
        method: "run.create",
      }),
    );
    expect(page.method).toBe("receipt.list");
    expect(page.items.map((item) => item.commandId)).toEqual([
      "command_list_newer",
    ]);
    expect(JSON.stringify(page)).not.toContain("newer-result");
    expect(JSON.stringify(page)).not.toContain("older-result");
    const committed = await commit(
      resource,
      makeCommand({
        commandId: "command_list_committed",
        method: "project.create",
        requestDigest: digest("project.create:list"),
        resultJson: '{"id":"project_01","secret":"committed-result"}',
      }),
    );
    const shown = await Effect.runPromise(
      resource.getReceipt("command_list_committed"),
    );
    expect(shown).toMatchObject({
      method: "receipt.get",
      receipt: {
        commandId: "command_list_committed",
        receiptId: committed.receiptId,
      },
      result: { id: "project_01", secret: "committed-result" },
    });
    const recent = await Effect.runPromise(resource.listReceipts({ limit: 8 }));
    expect(recent.items.map((item) => item.commandId)).toEqual(
      expect.arrayContaining([
        "command_list_committed",
        "command_list_newer",
        "command_list_older",
      ]),
    );
    expect(
      recent.items
        .map((item) => item.commandId)
        .filter((commandId) => commandId !== "command_list_committed"),
    ).toEqual(["command_list_newer", "command_list_older"]);
    expect(JSON.stringify(recent)).not.toContain("committed-result");
    await release(resource);
  });

  it("atomically rolls back and recovers the version eleven integration-authorization migration", async () => {
    const paths = await makePaths();
    const versionTen = await acquire(paths, 10);
    await release(versionTen);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 11)
            throw new Error("integration authorization migration interrupted");
        },
        appliedAt: "2026-08-16T00:00:00.000Z",
        database: interrupted,
        targetVersion: 11,
      });
    }).toThrow(/integration authorization migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(10);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'integration_authorization_plans'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);

    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(upgraded, "PRAGMA user_version")).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'integration_authorization_plans'",
        )
        .get(),
    ).toEqual({ name: "integration_authorization_plans" });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'integration_authorization_revisions'",
        )
        .get(),
    ).toEqual({ name: "integration_authorization_revisions" });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'integration_authorization_permits'",
        )
        .get(),
    ).toEqual({ name: "integration_authorization_permits" });
    upgraded.close();
  });

  it("fails closed when the schema-v11 migration checksum is altered", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const database = new DatabaseSync(paths.databasePath);
    configureDatabase(database);
    database
      .prepare(
        "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 11",
      )
      .run();
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
  });

  it("atomically rolls back and recovers the version twelve execution migration", async () => {
    const paths = await makePaths();
    const versionEleven = await acquire(paths, 11);
    await release(versionEleven);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 12)
            throw new Error("execution migration interrupted");
        },
        appliedAt: "2026-08-17T00:00:00.000Z",
        database: interrupted,
        targetVersion: 12,
      });
    }).toThrow(/execution migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(11);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'execution_provider_descriptors'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths, 12);
    expect(recovered.health().schemaVersion).toBe(12);
    await release(recovered);

    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(upgraded, "PRAGMA user_version")).toBe(12);
    expect(
      upgraded
        .prepare(
          `SELECT trust_class AS trust FROM execution_provider_descriptors
           WHERE provider_id = 'provider_local_host'`,
        )
        .get(),
    ).toEqual({ trust: "trusted_host" });
    upgraded.close();
  });

  it("fails closed when the schema-v12 migration checksum is altered", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const database = new DatabaseSync(paths.databasePath);
    configureDatabase(database);
    database
      .prepare(
        "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 12",
      )
      .run();
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
  });

  it("recovers an unfinished live Terminal native effect across a real database restart", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const terminalId = "terminal_restart_recovery";
    const commandId = "command_restart_recovery";
    const seeded = new DatabaseSync(paths.databasePath);
    configureDatabase(seeded);
    seeded.exec(`
      INSERT INTO containers(container_id, name, revision, created_at, updated_at)
      VALUES ('container_recovery', 'Project', 1,
        '2026-08-12T00:00:00.000Z', '2026-08-12T00:00:00.000Z');
      INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
      VALUES ('project_recovery', 'Project', 1,
        '2026-08-12T00:00:00.000Z', '2026-08-12T00:00:00.000Z', 'container_recovery');
      INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (
        'workspace_recovery', 'project_recovery', 'main', 'local-main',
        'ready', 1, '2026-08-12T00:00:00.000Z',
        '2026-08-12T00:00:00.000Z'
      );
      INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES (
        '${terminalId}', 'workspace_recovery', 1, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0,
        '2026-08-12T00:00:00.000Z', '2026-08-12T00:00:00.000Z'
      );
      INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, created_at, updated_at
      ) VALUES (
        '${terminalId}', 1, 'pending', '2026-08-12T00:00:00.000Z',
        '2026-08-12T00:00:00.000Z'
      );
      INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, created_at, updated_at
      ) VALUES (
        '${terminalId}', 1, 'creating', 'pending', 1, 80, 24,
        '2026-08-12T00:00:00.000Z', '2026-08-12T00:00:00.000Z'
      );
      INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
        request_digest, effect_phase, dispatch_state, created_at, updated_at
      ) VALUES (
        '${commandId}', '${terminalId}', 1, 1, 1, 'terminal.create',
        '${digest("terminal-restart-recovery")}', 'native-effect', 'prepared',
        '2026-08-12T00:00:00.000Z', '2026-08-12T00:00:00.000Z'
      );
      UPDATE terminal_live_mutations
      SET dispatch_state = 'dispatching', updated_at = '2026-08-12T00:00:01.000Z'
      WHERE command_id = '${commandId}';
    `);
    seeded.close();

    const recovered = await acquire(paths);
    const receipt = await Effect.runPromise(recovered.getReceipt(commandId));
    expect(receipt).toMatchObject({
      method: "receipt.get",
      receipt: {
        actorId: "actor_local_user",
        commandId,
        method: "terminal.create",
        target: { id: terminalId, type: "terminal" },
      },
      result: {
        commandId,
        method: "terminal.create",
        operation: "create",
        outcome: "outcome_unknown",
        replay: "forbidden",
        terminalGeneration: 1,
        terminalId,
      },
    });
    await release(recovered);

    const verified = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      verified
        .prepare(
          `SELECT state, cleanup_state AS cleanupState,
            cleanup_reason AS cleanupReason, revision
           FROM terminal_live_sessions WHERE terminal_id = ?`,
        )
        .get(terminalId),
    ).toEqual({
      cleanupReason: "node_restarted",
      cleanupState: "unknown",
      revision: 2,
      state: "disconnected",
    });
    const stored = verified
      .prepare(
        `SELECT result_json AS resultJson FROM command_receipts
         WHERE command_id = ?`,
      )
      .get(commandId) as { readonly resultJson: string };
    expect(stored.resultJson).not.toContain("bytesBase64");
    expect(stored.resultJson).not.toContain("rawInput");
    verified.close();
  });

  it("disconnects an unowned running live Terminal during real database restart recovery", async () => {
    const paths = await makePaths();
    const initialized = await acquire(paths);
    await release(initialized);
    const terminalId = "terminal_restart_without_mutation";
    seedRunningLiveTerminal(paths, terminalId);

    const recovered = await acquire(paths);
    expect(
      await Effect.runPromise(recovered.readLiveTerminalSession(terminalId)),
    ).toMatchObject({
      cleanup: { reason: "node_restarted", state: "unknown" },
      eventHead: "1",
      generation: 1,
      revision: "3",
      state: "disconnected",
    });
    await release(recovered);

    const verified = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(
        verified
          .prepare(
            `SELECT event_type AS eventType FROM terminal_live_events
             WHERE terminal_id = ? ORDER BY event_cursor`,
          )
          .all(terminalId),
      ).toEqual([{ eventType: "lifecycle-transition" }]);
    } finally {
      verified.close();
    }
  });

  it("proves dispatch authority as a typed interruptible Effect without leaking the write permit", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    try {
      const terminalId = "terminal_effect_dispatch";
      const commandId = "command_effect_dispatch";
      seedRunningLiveTerminal(paths, terminalId);
      const prepared = await Effect.runPromise(
        resource.prepareLiveTerminalRestart({
          commandId,
          controllerEpoch: "1",
          controllerRevision: "1",
          expectedRevision: "2",
          generation: 1,
          requestDigest: digest(commandId),
          terminalId,
        }),
      );
      expect(prepared).toMatchObject({
        dispatchState: "prepared",
        effectPhase: "source-cleanup",
        mutationSequence: 2,
      });
      const identity = {
        commandId,
        effectPhase: "source-cleanup" as const,
        generation: 1,
        mutationSequence: 2,
        terminalId,
      };

      await expect(
        Effect.runPromise(
          resource.claimLiveTerminalMutationDispatch({
            ...identity,
            verifyAuthority: Effect.fail(
              makeNodeRuntimeError(
                "storage_conflict",
                "The live Terminal authority was revoked.",
              ),
            ),
          }),
        ),
      ).rejects.toMatchObject({ code: "storage_conflict" });
      expect(readLiveMutationState(paths, commandId)).toBe("prepared");

      const started = Deferred.makeUnsafe<true>();
      const interrupted = Effect.runFork(
        resource.claimLiveTerminalMutationDispatch({
          ...identity,
          verifyAuthority: Deferred.succeed(started, true).pipe(
            Effect.andThen(Effect.never),
          ),
        }),
      );
      await Effect.runPromise(Deferred.await(started));
      await Effect.runPromise(Fiber.interrupt(interrupted));
      expect(readLiveMutationState(paths, commandId)).toBe("prepared");

      const claimed = await Effect.runPromise(
        resource.claimLiveTerminalMutationDispatch({
          ...identity,
          verifyAuthority: Effect.void,
        }),
      );
      expect(claimed.dispatchState).toBe("dispatching");
      expect(readLiveMutationState(paths, commandId)).toBe("dispatching");
    } finally {
      await release(resource);
    }
  });

  it("persists idempotent commands and cursor-paged events in real SQLite", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const command = makeCommand();
    const [first, duplicate] = await Effect.runPromise(
      Effect.all([resource.commit(command), resource.commit(command)], {
        concurrency: "unbounded",
      }),
    );
    expect([first.duplicate, duplicate.duplicate].toSorted()).toEqual([
      false,
      true,
    ]);
    expect(duplicate.receiptId).toBe(first.receiptId);
    expect(duplicate.eventCursor).toBe(first.eventCursor);
    const events = await Effect.runPromise(
      resource.listObservationRecords({ afterCursor: "0", limit: 1 }),
    );
    expect(events).toMatchObject([
      { aggregateRevision: "1", eventCursor: "1" },
    ]);
    await Effect.runPromise(
      Effect.gen(function* () {
        const records = yield* resource.listObservationRecords({
          afterCursor: "0",
          limit: 1,
        });
        expect(records).toHaveLength(1);
        expect(records[0]).toEqual({
          aggregateId: command.aggregateId,
          aggregateRevision: "1",
          aggregateType: command.aggregateType,
          eventCursor: "1",
          eventType: command.eventType,
          recordedAt: events[0]?.recordedAt,
          schemaVersion: "maia.node-observation/v1",
        });
        const invalid = yield* resource
          .listObservationRecords({ afterCursor: "0", limit: 65 })
          .pipe(
            Effect.match({
              onFailure: (error) => error.code,
              onSuccess: () => "unexpected_success",
            }),
          );
        expect(invalid).toBe("storage_failed");
        expect(yield* resource.readEventJournalSnapshot([])).toEqual({
          aggregates: [],
          eventCursor: "1",
          oldestAvailableEventCursor: "1",
        });
      }),
    );
    expect(resource.health()).toEqual({
      integrity: "ok",
      journalMode: "wal",
      schemaTag: nodeDatabaseInternals.schemaTagForVersion(
        nodeDatabaseInternals.latestSchemaVersion,
      ),
      schemaVersion: nodeDatabaseInternals.latestSchemaVersion,
    });
    await release(resource);
    expect(resource.health().integrity).toBe("unavailable");
    const databaseMetadata = await lstat(paths.databasePath);
    if (process.platform !== "win32") {
      expect(databaseMetadata.mode & 0o777).toBe(0o600);
    }
  });

  it("atomically registers and replays a durable project workspace graph", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const parameters = {
      commandId: "command_project_register_01",
      expectedRevision: "0" as const,
      name: "Maia",
      rootPath: "/repositories/maia",
    };
    const inspected = {
      branch: "main",
      dirty: false,
      gitCommonDirectory: "/repositories/maia/.git",
      gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
      headRevision: "a".repeat(40),
      rootIdentity: { device: 1n, inode: 1n },
      rootPath: parameters.rootPath,
    };
    const input = {
      actorId: "actor_local_user",
      inspected,
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    };

    const first = await Effect.runPromise(resource.registerProject(input));
    const duplicate = await Effect.runPromise(resource.registerProject(input));
    expect(first.delivery).toBe("new");
    expect(duplicate).toEqual({
      ...first,
      delivery: "duplicate",
    });
    expect(first.checkout.ownership).toEqual({
      cleanup: "never",
      kind: "canonical",
    });
    expect(first.repository).not.toHaveProperty("rootPath");
    expect(first.repository).not.toHaveProperty("gitCommonDirectory");
    expect(
      await Effect.runPromise(resource.getReceipt(parameters.commandId)),
    ).toEqual({
      method: "receipt.get",
      receipt: first.receipt,
      result: {
        checkout: first.checkout,
        project: first.project,
        repository: first.repository,
        workspace: first.workspace,
      },
    });
    expect(
      await Effect.runPromise(
        resource.listProjects({ afterCursor: "0", limit: 20 }),
      ),
    ).toMatchObject({ items: [{ id: first.project.id }] });
    expect(
      await Effect.runPromise(resource.showProject(first.project.id)),
    ).toMatchObject({
      project: { id: first.project.id },
      repositories: [{ id: first.repository.id }],
    });
    expect(
      await Effect.runPromise(resource.showWorkspace(first.workspace.id)),
    ).toMatchObject({
      checkouts: [{ id: first.checkout.id }],
      workspace: { id: first.workspace.id },
    });
    await release(resource);
  });

  it("attaches explicit repositories with optimistic workspace revision and bounded identity uniqueness", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const registerParameters = {
      commandId: "command_project_register_02",
      expectedRevision: "0" as const,
      name: "Application",
      rootPath: "/repositories/application",
    };
    const registered = await Effect.runPromise(
      resource.registerProject({
        actorId: "actor_local_user",
        inspected: {
          branch: "main",
          dirty: false,
          gitCommonDirectory: "/repositories/application/.git",
          gitCommonDirectoryIdentity: { device: 1n, inode: 4n },
          headRevision: "b".repeat(40),
          rootIdentity: { device: 1n, inode: 3n },
          rootPath: registerParameters.rootPath,
        },
        parameters: registerParameters,
        requestDigest: projectWorkspaceRequestDigest({
          method: "project.register",
          parameters: registerParameters,
        }),
        verifyRepositoryIdentity: Effect.void,
      }),
    );
    const attachParameters = {
      commandId: "command_repository_attach_01",
      expectedRevision: "1",
      name: "Documentation",
      rootPath: "/repositories/documentation",
      workspaceId: registered.workspace.id,
    };
    const attachInput = {
      actorId: "actor_local_user",
      inspected: {
        branch: "docs",
        dirty: true,
        gitCommonDirectory: "/repositories/documentation/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 6n },
        headRevision: "c".repeat(40),
        rootIdentity: { device: 1n, inode: 5n },
        rootPath: attachParameters.rootPath,
      },
      parameters: attachParameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "workspace.repository.attach",
        parameters: attachParameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    };
    const attached = await Effect.runPromise(
      resource.attachWorkspaceRepository(attachInput),
    );
    expect(attached.workspace.revision).toBe("2");
    expect(attached.checkout.ownership).toEqual({
      cleanup: "unregister-only",
      kind: "imported",
    });
    const duplicate = await Effect.runPromise(
      resource.attachWorkspaceRepository(attachInput),
    );
    expect(duplicate.delivery).toBe("duplicate");
    expect(duplicate.repository.id).toBe(attached.repository.id);
    expect(
      await Effect.runPromise(resource.showWorkspace(registered.workspace.id)),
    ).toMatchObject({
      checkouts: [
        { role: "primary" },
        { repositoryId: attached.repository.id, role: "attached" },
      ],
      workspace: { revision: "2" },
    });

    const staleParameters = {
      ...attachParameters,
      commandId: "command_repository_attach_stale",
      expectedRevision: "2",
      rootPath: "/repositories/another",
    };
    await expect(
      Effect.runPromise(
        resource.attachWorkspaceRepository({
          actorId: "actor_local_user",
          inspected: {
            ...attachInput.inspected,
            gitCommonDirectory: "/repositories/another/.git",
            rootPath: staleParameters.rootPath,
          },
          parameters: staleParameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.repository.attach",
            parameters: staleParameters,
          }),
          verifyRepositoryIdentity: Effect.void,
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict", retryable: false });
    await release(resource);
  });

  // SELF-FU4: a second repository registers as its own Project; a worktree of
  // a registered one (same Git common directory) gets a refusal naming why.
  it("registers a second repository as a Project and refuses a worktree of the first as a new one", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const register = (
      commandId: string,
      [rootPath, rootInode]: readonly [string, bigint],
      common: { readonly directory: string; readonly inode: bigint },
    ) => {
      const parameters = {
        commandId,
        expectedRevision: "0" as const,
        name: commandId,
        rootPath,
      };
      return Effect.runPromise(
        resource.registerProject({
          actorId: "actor_local_user",
          inspected: {
            branch: "main",
            dirty: false,
            gitCommonDirectory: common.directory,
            gitCommonDirectoryIdentity: { device: 1n, inode: common.inode },
            headRevision: "d".repeat(40),
            rootIdentity: { device: 1n, inode: rootInode },
            rootPath,
          },
          parameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "project.register",
            parameters,
          }),
          verifyRepositoryIdentity: Effect.void,
        }),
      );
    };
    const first = { directory: "/repositories/first/.git", inode: 11n };
    const second = { directory: "/repositories/second/.git", inode: 13n };
    const one = await register(
      "command_first",
      ["/repositories/first", 10n],
      first,
    );
    const two = await register(
      "command_second",
      ["/repositories/second", 12n],
      second,
    );
    expect(two.project.id).not.toBe(one.project.id);
    await expect(
      register("command_worktree", ["/worktrees/first-feature", 14n], first),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: expect.stringContaining(
        "a worktree of it is a checkout of that Project",
      ),
      retryable: false,
    });
    await release(resource);
  });

  it("advances Workspace attachment revisions to the signed SQLite maximum and rolls back saturation", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const registerParameters = {
      commandId: "command_project_register_workspace_saturation",
      expectedRevision: "0" as const,
      name: "Workspace saturation",
      rootPath: "/repositories/workspace-saturation",
    };
    const registered = await Effect.runPromise(
      resource.registerProject({
        actorId: "actor_local_user",
        inspected: {
          branch: "main",
          dirty: false,
          gitCommonDirectory: "/repositories/workspace-saturation/.git",
          gitCommonDirectoryIdentity: { device: 2n, inode: 2n },
          headRevision: "d".repeat(40),
          rootIdentity: { device: 2n, inode: 1n },
          rootPath: registerParameters.rootPath,
        },
        parameters: registerParameters,
        requestDigest: projectWorkspaceRequestDigest({
          method: "project.register",
          parameters: registerParameters,
        }),
        verifyRepositoryIdentity: Effect.void,
      }),
    );
    const maximumMinusOne = MAX_SIGNED_SQLITE_INTEGER - 1n;
    const seeded = new DatabaseSync(paths.databasePath);
    configureDatabase(seeded);
    seeded.exec("BEGIN IMMEDIATE");
    try {
      seeded
        .prepare("UPDATE workspaces SET revision = ? WHERE workspace_id = ?")
        .run(maximumMinusOne, registered.workspace.id);
      seeded
        .prepare(
          `UPDATE aggregate_revisions SET revision = ?
           WHERE aggregate_type = 'workspace' AND aggregate_id = ?`,
        )
        .run(maximumMinusOne, registered.workspace.id);
      seeded.exec("COMMIT");
    } catch (error) {
      seeded.exec("ROLLBACK");
      throw error;
    } finally {
      seeded.close();
    }

    const attachParameters = {
      commandId: "command_repository_attach_workspace_maximum",
      expectedRevision: maximumMinusOne.toString(),
      name: "Maximum repository",
      rootPath: "/repositories/workspace-maximum",
      workspaceId: registered.workspace.id,
    };
    const attachInput = {
      actorId: "actor_local_user",
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/workspace-maximum/.git",
        gitCommonDirectoryIdentity: { device: 2n, inode: 4n },
        headRevision: "e".repeat(40),
        rootIdentity: { device: 2n, inode: 3n },
        rootPath: attachParameters.rootPath,
      },
      parameters: attachParameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "workspace.repository.attach",
        parameters: attachParameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    };
    const attached = await Effect.runPromise(
      resource.attachWorkspaceRepository(attachInput),
    );
    expect(attached.delivery).toBe("new");
    expect(attached.workspace.revision).toBe(
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    expect(
      await Effect.runPromise(resource.attachWorkspaceRepository(attachInput)),
    ).toEqual({ ...attached, delivery: "duplicate" });

    const readState = () => {
      const database = new DatabaseSync(paths.databasePath, { readOnly: true });
      try {
        return database
          .prepare(
            `SELECT
              (SELECT CAST(revision AS TEXT) FROM workspaces
                WHERE workspace_id = ?) AS workspaceRevision,
              (SELECT CAST(revision AS TEXT) FROM aggregate_revisions
                WHERE aggregate_type = 'workspace' AND aggregate_id = ?)
                AS aggregateRevision,
              (SELECT count(*) FROM repositories) AS repositoryCount,
              (SELECT count(*) FROM workspace_checkouts) AS checkoutCount,
              (SELECT count(*) FROM command_receipts) AS receiptCount,
              (SELECT count(*) FROM domain_events) AS eventCount`,
          )
          .get(registered.workspace.id, registered.workspace.id);
      } finally {
        database.close();
      }
    };
    const beforeSaturation = readState();
    const saturatedParameters = {
      commandId: "command_repository_attach_workspace_saturated",
      expectedRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
      name: "Rejected repository",
      rootPath: "/repositories/workspace-saturated",
      workspaceId: registered.workspace.id,
    };
    await expect(
      Effect.runPromise(
        resource.attachWorkspaceRepository({
          actorId: "actor_local_user",
          inspected: {
            branch: "main",
            dirty: false,
            gitCommonDirectory: "/repositories/workspace-saturated/.git",
            gitCommonDirectoryIdentity: { device: 2n, inode: 6n },
            headRevision: "f".repeat(40),
            rootIdentity: { device: 2n, inode: 5n },
            rootPath: saturatedParameters.rootPath,
          },
          parameters: saturatedParameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.repository.attach",
            parameters: saturatedParameters,
          }),
          verifyRepositoryIdentity: Effect.void,
        }),
      ),
    ).rejects.toMatchObject({ code: "saturated", retryable: false });
    expect(readState()).toEqual(beforeSaturation);

    const verified = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(
        verified
          .prepare("SELECT repository_id FROM repositories WHERE root_path = ?")
          .get(saturatedParameters.rootPath),
      ).toBeUndefined();
      expect(
        verified
          .prepare(
            "SELECT command_id FROM command_receipts WHERE command_id = ?",
          )
          .get(saturatedParameters.commandId),
      ).toBeUndefined();
    } finally {
      verified.close();
    }
    await release(resource);
  });

  it("reports a typed corruption error for an invalid persisted mutation result", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const parameters = {
      commandId: "command_corrupt_replay_01",
      expectedRevision: "0" as const,
      name: "Corruption fixture",
      rootPath: "/repositories/corruption-fixture",
    };
    const input = {
      actorId: "actor_local_user",
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/corruption-fixture/.git",
        gitCommonDirectoryIdentity: { device: 1n, inode: 8n },
        headRevision: "d".repeat(40),
        rootIdentity: { device: 1n, inode: 7n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    };
    await Effect.runPromise(resource.registerProject(input));
    const corruption = new DatabaseSync(paths.databasePath);
    corruption
      .prepare(
        "UPDATE command_receipts SET result_json = '{}' WHERE command_id = ?",
      )
      .run(parameters.commandId);
    corruption.close();

    await expect(
      Effect.runPromise(resource.getReceipt(parameters.commandId)),
    ).resolves.toMatchObject({ result: {} });
    await expect(
      Effect.runPromise(resource.registerProject(input)),
    ).rejects.toMatchObject({ code: "storage_corrupt" });
    await expect(
      Effect.runPromise(resource.listProjects({ afterCursor: "0", limit: 1 })),
    ).resolves.toMatchObject({ items: [{ name: parameters.name }] });
    await release(resource);
  });

  it("rejects identifier reuse and optimistic revision conflicts", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await commit(resource, makeCommand());
    await expect(
      commit(
        resource,
        makeCommand({ requestDigest: digest("different-request") }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      commit(resource, makeCommand({ actorId: "actor_other" })),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      commit(
        resource,
        makeCommand({ commandId: "command_02", expectedRevision: 0n }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict", retryable: true });
    expect(
      await Effect.runPromise(
        resource.listObservationRecords({ afterCursor: "0", limit: 64 }),
      ),
    ).toHaveLength(1);
    await release(resource);
  });

  it("creates and verifies a private backup before a real migration", async () => {
    const paths = await makePaths();
    const versionOne = await acquire(paths, 1);
    await release(versionOne);
    const current = await acquire(paths);
    const directory = join(paths.stateDirectory, "migration-backups");
    const entries = await readdir(directory);
    expect(entries).toHaveLength(1);
    const backup = new DatabaseSync(join(directory, entries[0] ?? "missing"), {
      readOnly: true,
    });
    expect(readPragmaNumber(backup, "PRAGMA user_version")).toBe(1);
    expect(
      backup
        .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
        .get(),
    ).toEqual({ value: "maia.node-storage/v1" });
    backup.close();
    await release(current);
  });

  storageTest(
    "backs up every commit once the log is fully checkpointed",
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = yield* scopedPaths;
      const writer = yield* databaseWithLoggedCommits(paths, false);

      yield* Effect.promise(() => createMigrationBackup(writer, paths, 1));

      const directory = join(paths.stateDirectory, "migration-backups");
      const [name] = yield* fileSystem.readDirectory(directory);
      const backup = yield* scopedConnection(
        join(directory, name ?? "missing"),
        {
          readOnly: true,
        },
      );
      expect(
        backup.prepare("SELECT value FROM marker ORDER BY rowid").all(),
      ).toEqual([{ value: "a" }, { value: "b" }, { value: "c" }]);
    }),
  );

  storageTest(
    "refuses a backup while a reader keeps commits in the log, and writes none",
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = yield* scopedPaths;
      const writer = yield* databaseWithLoggedCommits(paths, true);

      yield* Effect.promise(() =>
        expect(createMigrationBackup(writer, paths, 1)).rejects.toMatchObject({
          code: "storage_failed",
          retryable: true,
        }),
      );

      expect(
        yield* fileSystem.exists(
          join(paths.stateDirectory, "migration-backups"),
        ),
      ).toBe(false);
    }),
  );

  it("advances version two and preserves valid sentinel-looking identities", async () => {
    const paths = await makePaths();
    const versionTwo = await acquire(paths, 2);
    await release(versionTwo);

    const legacy = new DatabaseSync(paths.databasePath);
    legacy.exec("BEGIN IMMEDIATE");
    try {
      legacy
        .prepare(
          `INSERT INTO command_receipts(
            command_id, receipt_id, method, request_digest, result_json,
            event_cursor, created_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          "command_legacy_01",
          "receipt_legacy_01",
          "project.create",
          digest("legacy-project"),
          '{"id":"project_legacy_01"}',
          "2026-08-09T00:00:00.000Z",
        );
      legacy
        .prepare(
          `INSERT INTO domain_events(
            global_sequence, aggregate_type, aggregate_id,
            aggregate_sequence, event_type, payload_json, recorded_at,
            command_id
          ) VALUES (1, 'target_legacy', 'target_legacy', 1,
            'project.created', '{}', '2026-08-09T00:00:00.000Z',
            'command_legacy_01')`,
        )
        .run();
      legacy.exec("COMMIT");
    } catch (error) {
      legacy.exec("ROLLBACK");
      throw error;
    } finally {
      legacy.close();
    }

    const upgraded = await acquire(paths);
    expect(upgraded.health()).toMatchObject({
      schemaTag: nodeDatabaseInternals.schemaTagForVersion(
        nodeDatabaseInternals.latestSchemaVersion,
      ),
      schemaVersion: nodeDatabaseInternals.latestSchemaVersion,
    });
    expect(
      await Effect.runPromise(upgraded.getReceipt("command_legacy_01")),
    ).toEqual({
      method: "receipt.get",
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "1",
        commandId: "command_legacy_01",
        createdAt: "2026-08-09T00:00:00.000Z",
        eventCursor: "1",
        method: "project.create",
        receiptId: "receipt_legacy_01",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "target_legacy", type: "target_legacy" },
        updatedAt: "2026-08-09T00:00:00.000Z",
      },
      result: { id: "project_legacy_01" },
    });
    await release(upgraded);

    const writable = new DatabaseSync(paths.databasePath);
    expect(() =>
      writable
        .prepare(
          `INSERT INTO command_receipts(
            command_id, receipt_id, method, request_digest, result_json,
            event_cursor, created_at
          ) VALUES ('command_unattributed', 'receipt_unattributed',
            'project.create', ?, '{}', 0, '2026-08-09T00:00:00.000Z')`,
        )
        .run(digest("unattributed")),
    ).toThrow(/identity is required/u);
    writable.close();

    const database = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(
        nodeDatabaseInternals.latestSchemaVersion,
      );
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('projects','repositories','sessions','session_runtime_activations','workspaces','workspace_checkouts') ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: "projects" },
        { name: "repositories" },
        { name: "session_runtime_activations" },
        { name: "sessions" },
        { name: "workspace_checkouts" },
        { name: "workspaces" },
      ]);
    } finally {
      database.close();
    }
  });

  it("rolls back migration when a legacy receipt has no attributable event", async () => {
    const paths = await makePaths();
    const versionTwo = await acquire(paths, 2);
    await release(versionTwo);
    const legacy = new DatabaseSync(paths.databasePath);
    legacy
      .prepare(
        `INSERT INTO command_receipts(
          command_id, receipt_id, method, request_digest, result_json,
          event_cursor, created_at
        ) VALUES (?, ?, ?, ?, '{}', 0, ?)`,
      )
      .run(
        "command_orphaned_legacy",
        "receipt_orphaned_legacy",
        "project.create",
        digest("orphaned-legacy"),
        "2026-08-09T00:00:00.000Z",
      );
    legacy.close();

    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
    const unchanged = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(unchanged, "PRAGMA user_version")).toBe(2);
    expect(
      unchanged
        .prepare(
          "SELECT command_id AS commandId FROM command_receipts WHERE command_id = ?",
        )
        .get("command_orphaned_legacy"),
    ).toEqual({ commandId: "command_orphaned_legacy" });
    unchanged.close();
  });

  it("fails closed when the readable schema tag does not match the numeric version", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    const database = new DatabaseSync(paths.databasePath);
    database.exec(
      "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'",
    );
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
  });

  it("refuses an automatic downgrade without changing the newer schema", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    await expect(acquire(paths, 1)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
    const database = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    expect(
      database
        .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
        .get(),
    ).toEqual({
      value: nodeDatabaseInternals.schemaTagForVersion(
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    });
    database.close();
  });

  storageTest(
    "refuses newer data with storage_incompatible, naming both schemas, and touches nothing",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(
        paths.databasePath,
        migratedTo(nodeDatabaseInternals.latestSchemaVersion),
      );
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths, 12);

      expect(refusal).toMatchObject({
        code: "storage_incompatible",
        retryable: false,
      });
      expect(refusal.message).toContain(
        `schema ${String(nodeDatabaseInternals.latestSchemaVersion)}`,
      );
      expect(refusal.message).toContain("schema 12");
    }),
  );

  storageTest(
    "refuses newer data kept in rollback-journal mode without converting it to a write-ahead log or changing its permissions",
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, (database) => {
        futureMigration(database);
        database.exec("PRAGMA journal_mode = DELETE");
      });
      yield* fileSystem.chmod(paths.databasePath, 0o644);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_incompatible" });
    }),
  );

  it("makes a compatible database private once the compatibility check passes", async () => {
    const paths = await makePaths();
    await release(await acquire(paths));
    await chmod(paths.databasePath, 0o644);

    const resource = await acquire(paths);
    const metadata = await lstat(paths.databasePath);
    await release(resource);

    if (process.platform !== "win32") {
      expect(metadata.mode & 0o777).toBe(0o600);
    }
  });

  storageTest(
    "refuses newer data that a hot write-ahead log carries and leaves the log alone",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, () => {
        return;
      });
      yield* holdHotWal(paths.databasePath, futureMigration);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_incompatible" });
    }),
  );

  storageTest(
    "refuses a diverged history with storage_incompatible and touches nothing",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, editedChecksum);
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({
        code: "storage_incompatible",
        retryable: false,
      });
      expect(refusal.message).toContain(
        `schema ${String(nodeDatabaseInternals.latestSchemaVersion)}`,
      );
    }),
  );

  storageTest(
    "keeps a diverged history diverged when its schema tag also disagrees, and refuses before any backup",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, (database) => {
        migratedTo(12)(database);
        database.exec(
          "UPDATE schema_migrations SET checksum = 'edited' WHERE version = 12",
        );
        database.exec(
          "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'",
        );
      });
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_incompatible" });
    }),
  );

  storageTest(
    "refuses a database it cannot read before the writable open, any backup or any migration",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, (database) => {
        migratedTo(12)(database);
        database.exec(
          "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'",
        );
      });
      yield* visitDatabase(paths.databasePath);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_corrupt" });
    }),
  );

  storageTest(
    "refuses an empty main file next to a write-ahead log instead of letting SQLite delete the log",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeOrphanedWal(paths.stateDirectory);

      const refusal = yield* refusedUntouched(paths);

      expect(refusal).toMatchObject({ code: "storage_corrupt" });
    }),
  );

  storageTest(
    "throws before any transaction begins when a migration targets newer data",
    Effect.gen(function* () {
      const paths = yield* scopedPaths;
      yield* writeDatabase(paths.databasePath, futureMigration);
      const before = yield* snapshotTree(paths.stateDirectory);
      const database = yield* scopedConnection(paths.databasePath);

      const thrown = yield* Effect.try(() => {
        applyMigrations(database, 12, "2026-10-23T00:00:00.000Z");
      }).pipe(Effect.flip);

      expect(thrown.cause).toMatchObject({ code: "storage_incompatible" });
      expect(database.isTransaction).toBe(false);
      const after = yield* snapshotTree(paths.stateDirectory);
      expect(after[databaseFileName]?.sha256).toBe(
        before[databaseFileName]?.sha256,
      );
    }),
  );

  it("fails closed on altered migration history and hard-linked storage", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    const database = new DatabaseSync(paths.databasePath);
    database.exec(
      "UPDATE schema_migrations SET checksum = 'altered' WHERE version = 1",
    );
    database.close();
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_incompatible",
    });
    const hardLink = join(paths.stateDirectory, "hard-link.sqlite");
    await link(paths.databasePath, hardLink);
    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
  });

  it("rolls back an uncommitted real-process transaction after hard exit", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    const script = `
      import { DatabaseSync } from "node:sqlite";
      const database = new DatabaseSync(process.argv[1]);
      database.exec("BEGIN IMMEDIATE");
      database.prepare("INSERT INTO command_receipts(command_id,receipt_id,method,request_digest,result_json,event_cursor,created_at,actor_id,target_type,target_id) VALUES (?,?,?,?,?,0,?,?,?,?)").run("command_01","receipt_crash","project.create","${digest("project.create:Maia")}","{}","2026-08-09T00:00:00.000Z","actor_local_user","project","project_01");
      process.exit(91);
    `;
    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", script, paths.databasePath],
      {
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(91);
    const recovered = await acquire(paths);
    const recoveredResult = await commit(recovered, makeCommand());
    expect(recoveredResult.duplicate).toBe(false);
    await release(recovered);
  });

  it("reads a claim's refusal inside the lock: a claim that waited for it claims nothing once the Node stops", async () => {
    const paths = await makePaths();
    const resource = await Effect.runPromise(
      nodeDatabaseInternals.acquireAtVersion(
        paths,
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    );
    const seeding = new DatabaseSync(paths.databasePath);
    seedSessionTestWorkspace(seeding, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    seedSessionTestPrimaryCheckout(seeding, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const actorId = "actor_local_user";
    const createParameters = {
      commandId: "command_claim_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const sessionId = createSession(
      seeding,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      "2026-08-10T08:00:00.000Z",
    ).session.id;
    const startParameters = {
      commandId: "command_claim_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      seeding,
      {
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      "2026-08-10T08:00:01.000Z",
    );
    claimQueuedSessionActivation(
      seeding,
      sessionId,
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      seeding,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_claim",
        runtimeThreadId: "runtime_thread_claim",
        sessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    const turnParameters = {
      commandId: "command_claim_turn",
      expectedRevision: "3",
      input: { text: "Prompt", type: "text" },
      sessionId,
    } as const;
    sendTurn(
      seeding,
      {
        actorId,
        parameters: turnParameters,
        requestDigest: turnSendRequestDigest(turnParameters),
      },
      "2026-08-10T08:00:04.000Z",
    );
    seeding.close();

    let stopping = false;
    const holdsLock = await Effect.runPromise(Deferred.make<true>());
    const releaseLock = await Effect.runPromise(Deferred.make<true>());
    // One claim holds the database lock; the claim under test queues behind it.
    const holder = resource.claimNextQueuedTurn(
      sessionId,
      Deferred.succeed(holdsLock, true).pipe(
        Effect.andThen(Deferred.await(releaseLock)),
        Effect.as(true),
      ),
    );
    const claim = await Effect.runPromise(
      Effect.gen(function* () {
        const holding = yield* Effect.forkChild(holder);
        yield* Deferred.await(holdsLock);
        const waiting = yield* Effect.forkChild(
          resource.claimNextQueuedTurn(
            sessionId,
            Effect.sync(() => stopping),
          ),
        );
        // Let the claim reach the lock, request the stop while it waits, then
        // release the lock.
        yield* Effect.sleep("50 millis");
        stopping = true;
        yield* Deferred.succeed(releaseLock, true);
        yield* Fiber.join(holding);
        return yield* Fiber.join(waiting);
      }),
    );

    expect(claim).toBeUndefined();
    const queued = await Effect.runPromise(
      resource.claimNextQueuedTurn(sessionId),
    );
    expect(queued?.state).toBe("dispatching");
    await release(resource);
  });

  it("warns once per Session or turn whose stored failure it cannot read, however it reads it", async () => {
    const paths = await makePaths();
    const messages: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      messages.push(message);
    });
    const resource = await Effect.runPromise(
      nodeDatabaseInternals
        .acquireAtVersion(paths, nodeDatabaseInternals.latestSchemaVersion)
        .pipe(Effect.provide(Logger.layer([logger]))),
    );
    const seeding = new DatabaseSync(paths.databasePath);
    seedSessionTestWorkspace(seeding, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    seedSessionTestPrimaryCheckout(seeding, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const actorId = "actor_local_user";
    const createParameters = {
      commandId: "command_unreadable_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const sessionId = createSession(
      seeding,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      "2026-08-10T08:00:00.000Z",
    ).session.id;
    const startParameters = {
      commandId: "command_unreadable_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      seeding,
      {
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      "2026-08-10T08:00:01.000Z",
    );
    claimQueuedSessionActivation(
      seeding,
      sessionId,
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      seeding,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_unreadable",
        runtimeThreadId: "runtime_thread_unreadable",
        sessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    const turnParameters = {
      commandId: "command_unreadable_turn",
      expectedRevision: "3",
      input: { text: "Prompt", type: "text" },
      sessionId,
    } as const;
    const turnId = sendTurn(
      seeding,
      {
        actorId,
        parameters: turnParameters,
        requestDigest: turnSendRequestDigest(turnParameters),
      },
      "2026-08-10T08:00:04.000Z",
    ).turn.id;
    claimNextQueuedTurn(seeding, sessionId, "2026-08-10T08:00:05.000Z");
    markTurnRunning(
      seeding,
      { runtimeTurnId: "runtime_turn_unreadable", turnId },
      "2026-08-10T08:00:06.000Z",
    );
    failTurn(
      seeding,
      {
        failure: { code: "runtime_failed", message: "Codex failed." },
        reason: "runtime_failed",
        state: "failed",
        turnId,
      },
      "2026-08-10T08:00:07.000Z",
    );
    failSessionActivation(
      seeding,
      {
        failure: { code: "runtime_failed", message: "Codex failed." },
        reason: "runtime_exited",
        sessionId,
      },
      "2026-08-10T08:00:08.000Z",
    );
    seeding
      .prepare(
        "UPDATE session_runtime_activations SET failure_code = 'runtime-' WHERE session_id = ?",
      )
      .run(sessionId);
    seeding
      .prepare(
        "UPDATE session_turns SET failure_code = 'runtime-' WHERE turn_id = ?",
      )
      .run(turnId);
    seeding.close();

    const reads = await Effect.runPromise(
      Effect.all([
        resource.showSession(sessionId),
        resource.showSession(sessionId),
        resource.listSessions({}),
        resource.showTurn(turnId),
        resource.showTurn(turnId),
      ]),
    );

    expect(reads.map((read) => read.method)).toEqual([
      "session.show",
      "session.show",
      "session.list",
      "turn.show",
      "turn.show",
    ]);
    expect(messages).toEqual([
      [
        "maia.node.session_failure_unreadable",
        new Map([["sessionId", sessionId]]),
      ],
      ["maia.node.turn_failure_unreadable", new Map([["turnId", turnId]])],
    ]);
    await release(resource);
  });
});
