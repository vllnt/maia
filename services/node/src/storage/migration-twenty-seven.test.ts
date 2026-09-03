import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "./migrations.js";

const recordedAt = "2026-09-03T00:00:00.000Z";

const seedLegacyRelay = (
  database: DatabaseSync,
  phase: "acknowledged" | "dispatching" | "prepared",
): void => {
  applyMigrations(database, 26, recordedAt);
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO voice_pi_relays(
        command_id, actor_id, request_digest, input_digest, workspace_id,
        workspace_revision, context_revision, session_id, phase,
        created_at, updated_at, pi_session_id
      ) VALUES (?, 'actor_local_user', ?, ?, 'workspace_voice', 1, 1,
        'session_voice', ?, ?, ?, 'runtime_voice')`,
    )
    .run(
      `command_${phase}`,
      "a".repeat(64),
      "b".repeat(64),
      phase,
      recordedAt,
      recordedAt,
    );
};

describe("schema-v27 voice Pi relay preview proofs", () => {
  it("creates a digest-only one-time preview authority", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 27, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(27);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v27");
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
           WHERE type = 'table' AND name = 'voice_pi_relay_previews'`,
        )
        .get(),
    ).toEqual({ name: "voice_pi_relay_previews" });
    expect(
      database
        .prepare(
          `SELECT name FROM pragma_table_info('voice_pi_relay_previews')
           WHERE name IN ('proof', 'body', 'proof_digest',
             'activation_command_id') ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { name: "activation_command_id" },
      { name: "proof_digest" },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("fences pre-proof in-flight relay records during upgrade", () => {
    (["prepared", "dispatching"] as const).forEach((phase) => {
      const database = new DatabaseSync(":memory:");
      configureDatabase(database);
      seedLegacyRelay(database, phase);

      applyMigrations(database, 27, recordedAt);

      expect(
        database
          .prepare(
            "SELECT phase FROM voice_pi_relays WHERE command_id = ?",
          )
          .get(`command_${phase}`),
      ).toEqual({ phase: "outcome-unknown" });
      database.close();
    });
  });

  it("preserves acknowledged legacy relay finality", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    seedLegacyRelay(database, "acknowledged");

    applyMigrations(database, 27, recordedAt);

    expect(
      database
        .prepare("SELECT phase FROM voice_pi_relays WHERE command_id = ?")
        .get("command_acknowledged"),
    ).toEqual({ phase: "acknowledged" });
    database.close();
  });
});
