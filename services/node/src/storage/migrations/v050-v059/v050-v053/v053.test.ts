import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-02T10:00:00.000Z";
const nil: null = JSON.parse("null");
const later = "2026-10-02T10:01:00.000Z";

const insert = (
  database: DatabaseSync,
  values: Readonly<Record<string, string>>,
) =>
  database
    .prepare(
      `INSERT INTO connection_setup_previews(proof_digest, actor_id, command_id,
         input_digest, issued_at, expires_at, claimed_at, result_json)
       VALUES (?, 'actor_local_user', 'command_setup', ?, ?, ?, ?, ?)`,
    )
    .run(
      values.proof ?? "a".repeat(64),
      values.digest ?? `sha256:${"b".repeat(64)}`,
      now,
      values.expires ?? later,
      values.claimed ?? nil,
      values.result ?? nil,
    );

describe("migration 53: setup previews", () => {
  it("adds the preview table on top of migration 52 and refuses malformed rows", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 53, now);
    insert(database, {});
    expect(() => insert(database, { proof: "A".repeat(64) })).toThrow();
    expect(() =>
      insert(database, { digest: "b".repeat(71), proof: "c".repeat(64) }),
    ).toThrow();
    expect(() =>
      insert(database, { expires: now, proof: "d".repeat(64) }),
    ).toThrow();
    expect(() =>
      insert(database, { claimed: now, proof: "e".repeat(64), result: "{" }),
    ).toThrow();
    expect(() =>
      insert(database, { proof: "f".repeat(64), result: "{}" }),
    ).toThrow();
    insert(database, { claimed: now, proof: "1".repeat(64), result: "{}" });
    expect(() => insert(database, {})).toThrow();
  });
});
