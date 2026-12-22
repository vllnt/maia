import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";
const later = "2026-11-29T11:00:00.000Z";

const open = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 43, at);
  database.exec(`
    INSERT INTO command_receipts(command_id, receipt_id, method,
        request_digest, result_json, event_cursor, created_at, actor_id,
        target_type, target_id)
      VALUES
        ('command_first', 'receipt_first', 'lease.acquire', 'digest_first',
          '{}', 0, '${at}', 'actor_local_user', 'lease', 'lease_first'),
        ('command_second', 'receipt_second', 'lease.acquire', 'digest_second',
          '{}', 0, '${at}', 'actor_local_user', 'lease', 'lease_second');
  `);
  return database;
};

const grant = (database: DatabaseSync, name: string) =>
  database
    .prepare(
      `INSERT INTO leases(lease_id, position, kind, key, command_id,
         owner_kind, owner_id, purpose, state, end_reason, revision,
         granted_at, expires_at, updated_at, node_epoch)
       VALUES (?, 0, 'port', '4380', ?, 'principal', 'actor_local_user',
         'dev', 'active', NULL, 1, ?, ?, ?, 'node_epoch_01')`,
    )
    .run(`lease_${name}`, `command_${name}`, at, later, at);

describe("migration 43: advisory leases", () => {
  it("lets one active lease hold a port until it ends, and keeps it ended", () => {
    const database = open();
    grant(database, "first");
    expect(() => grant(database, "second")).toThrow(/UNIQUE/u);
    database.exec(`UPDATE leases
      SET state = 'released', end_reason = 'owner_released', revision = 2
      WHERE lease_id = 'lease_first'`);
    grant(database, "second");
    expect(() => {
      database.exec(`UPDATE leases
        SET state = 'active', end_reason = NULL, revision = 3
        WHERE lease_id = 'lease_first'`);
    }).toThrow(/stays ended/u);
    expect(() => {
      database.exec("DELETE FROM leases WHERE lease_id = 'lease_first'");
    }).toThrow(/never deleted/u);
    database.close();
  });
});
