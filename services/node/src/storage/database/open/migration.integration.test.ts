import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
} from "../../schema/index.js";
import { nodeDatabaseInternals } from "../index.js";
import {
  acquire,
  commit,
  digest,
  makeCommand,
  makePaths,
  release,
} from "../testing/database-fixture.js";

describe("NodeDatabase", () => {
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
});
