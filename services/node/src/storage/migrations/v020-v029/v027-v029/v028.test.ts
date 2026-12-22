import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { reconcileVoicePiRelay } from "../../../../voice/index.js";
import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const recordedAt = "2026-09-03T00:00:00.000Z";

const seedLegacyRelay = (
  database: DatabaseSync,
  phase: "acknowledged" | "dispatching" | "prepared",
): void => {
  applyMigrations(database, 27, recordedAt);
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

describe("schema-v28 voice Pi relay preview proofs", () => {
  it("creates a digest-only one-time preview authority", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 28, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(28);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v28");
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
    ).toEqual([{ name: "activation_command_id" }, { name: "proof_digest" }]);
    expect(
      database
        .prepare(
          `SELECT name, sql FROM sqlite_schema
           WHERE type = 'index'
             AND name = 'voice_pi_relay_previews_pending_expiry'`,
        )
        .get(),
    ).toEqual({
      name: "voice_pi_relay_previews_pending_expiry",
      sql: expect.stringContaining("WHERE consumed_at_ms IS NULL"),
    });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("fences pre-proof in-flight relay records during upgrade", () => {
    (["prepared", "dispatching"] as const).forEach((phase) => {
      const database = new DatabaseSync(":memory:");
      configureDatabase(database);
      seedLegacyRelay(database, phase);

      applyMigrations(database, 28, recordedAt);

      expect(
        database
          .prepare("SELECT phase FROM voice_pi_relays WHERE command_id = ?")
          .get(`command_${phase}`),
      ).toEqual({ phase: "outcome-unknown" });
      expect(
        reconcileVoicePiRelay(database, `command_${phase}`, recordedAt),
      ).toMatchObject({
        commandId: `command_${phase}`,
        state: "outcome-unknown",
      });
      database.close();
    });
  });

  it("preserves acknowledged legacy relay finality", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    seedLegacyRelay(database, "acknowledged");

    applyMigrations(database, 28, recordedAt);

    expect(
      database
        .prepare("SELECT phase FROM voice_pi_relays WHERE command_id = ?")
        .get("command_acknowledged"),
    ).toEqual({ phase: "acknowledged" });
    expect(
      reconcileVoicePiRelay(database, "command_acknowledged", recordedAt),
    ).toMatchObject({
      commandId: "command_acknowledged",
      state: "acknowledged",
    });
    database.close();
  });
});
