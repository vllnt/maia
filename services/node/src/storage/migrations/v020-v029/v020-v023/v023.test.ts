import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-08-23T01:00:00.000Z";

describe("schema-v23 provider credential lease authority", () => {
  it("adds a metadata-only, exclusive durable lease ledger", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 22, recordedAt);
    applyMigrations(database, 23, recordedAt);
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(23);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v23");
    const columns = database
      .prepare("PRAGMA table_info(provider_credential_leases)")
      .all()
      .map((entry) => String((entry as Record<string, unknown>).name));
    expect(columns).toEqual(
      expect.arrayContaining(["owner_kind", "session_id"]),
    );
    expect(columns).not.toContain("owner_id");
    expect(columns).not.toEqual(
      expect.arrayContaining([
        "access",
        "refresh",
        "account_id",
        "auth",
        "credential_json",
      ]),
    );
    const foreignKeys = database
      .prepare("PRAGMA foreign_key_list(provider_credential_leases)")
      .all();
    expect(foreignKeys).toEqual([
      expect.objectContaining({ from: "session_id", table: "sessions" }),
    ]);
    const operationColumnRows = database
      .prepare("PRAGMA table_info(provider_credential_lease_operations)")
      .all() as readonly Record<string, unknown>[];
    const operationColumns = operationColumnRows.map((entry) =>
      String(entry.name),
    );
    expect(operationColumns).toEqual([
      "operation_id",
      "method",
      "operation_digest",
      "lease_id",
      "recorded_at",
    ]);
    expect(operationColumnRows[0]).toMatchObject({
      name: "operation_id",
      pk: 1,
    });
    expect(operationColumns).not.toEqual(
      expect.arrayContaining(["access", "refresh", "account_id", "auth"]),
    );
    expect(
      database
        .prepare(
          "PRAGMA foreign_key_list(provider_credential_lease_operations)",
        )
        .all(),
    ).toEqual([
      expect.objectContaining({
        from: "lease_id",
        table: "provider_credential_leases",
      }),
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });
});
