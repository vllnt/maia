import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-19T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const tables = (database: DatabaseSync): readonly string[] =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) => String(table.name));

const pending = (id: string, digest: string) =>
  [id, "reader", "pending", digest, now, now] as const;

const insertPending = (
  database: DatabaseSync,
  values: readonly [string, string, string, string, string, string],
) => {
  database
    .prepare(
      `INSERT INTO node_pairings(
         pairing_id, role, state, code_digest, code_expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(...values);
};

describe("migration 88", () => {
  it("adds an empty pairing table and leaves the earlier schema alone", () => {
    const before = migrated(87);
    expect(tables(before)).not.toContain("node_pairings");
    applyMigrations(before, 88, now);
    expect(tables(before)).toContain("node_pairings");
    expect(
      before.prepare("SELECT count(*) AS n FROM node_pairings").get(),
    ).toEqual({ n: 0 });
  });

  it("holds digests that are unique and never a secret value", () => {
    const database = migrated(88);
    insertPending(database, pending("pairing_1", "sha256:aa"));
    expect(() => {
      insertPending(database, pending("pairing_2", "sha256:aa"));
    }).toThrow(/UNIQUE/u);
    expect(() => {
      insertPending(database, pending("pairing_1", "sha256:bb"));
    }).toThrow(/UNIQUE|PRIMARY/u);
  });

  it("allows two roles and three states and nothing else", () => {
    const database = migrated(88);
    expect(() => {
      insertPending(database, [
        "pairing_1",
        "owner",
        "pending",
        "d1",
        now,
        now,
      ]);
    }).toThrow(/CHECK/u);
    expect(() => {
      insertPending(database, [
        "pairing_1",
        "reader",
        "expired",
        "d1",
        now,
        now,
      ]);
    }).toThrow(/CHECK/u);
  });

  it("ties a credential to one client, one redemption time and the active state", () => {
    const database = migrated(88);
    insertPending(database, pending("pairing_1", "sha256:aa"));
    const activate = (set: string) => () =>
      database
        .prepare(
          `UPDATE node_pairings SET ${set} WHERE pairing_id = 'pairing_1'`,
        )
        .run();
    // A credential digest without its client, expiry and redemption time.
    expect(activate("credential_digest = 'sha256:cc'")).toThrow(/CHECK/u);
    // The active state without a credential.
    expect(activate("state = 'active'")).toThrow(/CHECK/u);
    // A revoked state without its revocation time, and the time without the state.
    expect(activate("state = 'revoked'")).toThrow(/CHECK/u);
    expect(activate(`revoked_at = '${now}'`)).toThrow(/CHECK/u);
    expect(
      activate(
        `state = 'active', client_id = 'laptop', credential_digest = 'sha256:cc',
         credential_expires_at = '${now}', redeemed_at = '${now}'`,
      ),
    ).not.toThrow();
  });
});
