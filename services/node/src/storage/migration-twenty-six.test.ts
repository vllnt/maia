import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "./migrations.js";

const recordedAt = "2026-09-03T00:00:00.000Z";

const seedVersionTwentyFiveRelay = (
  database: DatabaseSync,
  phase: "acknowledged" | "dispatching" | "prepared",
): void => {
  applyMigrations(database, 25, recordedAt);
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO voice_pi_relays(
        command_id, actor_id, request_digest, input_digest, workspace_id,
        workspace_revision, context_revision, session_id, phase,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)`,
    )
    .run(
      `command_${phase}`,
      "actor_local_user",
      "a".repeat(64),
      "b".repeat(64),
      "workspace_voice",
      "session_voice",
      phase,
      recordedAt,
      recordedAt,
    );
};

describe("schema-v26 voice Pi runtime Session identity", () => {
  it("adds the private runtime Session identity and write guards", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 26, recordedAt);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(26);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v26");
    expect(
      database
        .prepare(
          "SELECT name FROM pragma_table_info('voice_pi_relays') WHERE name = 'pi_session_id'",
        )
        .get(),
    ).toEqual({ name: "pi_session_id" });
    expect(
      database
        .prepare(
          `SELECT count(*) AS value FROM sqlite_schema
           WHERE type = 'trigger'
             AND name LIKE 'voice_pi_relays_require_pi_session_%'`,
        )
        .get(),
    ).toEqual({ value: 2 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("preserves completed legacy records without inventing a Pi identity", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    seedVersionTwentyFiveRelay(database, "acknowledged");

    applyMigrations(database, 26, recordedAt);

    expect(
      database
        .prepare(
          `SELECT pi_session_id AS piSessionId FROM voice_pi_relays
           WHERE command_id = 'command_acknowledged'`,
        )
        .get(),
    ).toEqual({ piSessionId: "maia_unavailable_runtime_session" });
    database.close();
  });

  it("fences legacy in-flight relays instead of inventing Pi identity", () => {
    (["prepared", "dispatching"] as const).forEach((phase) => {
      const database = new DatabaseSync(":memory:");
      configureDatabase(database);
      seedVersionTwentyFiveRelay(database, phase);

      applyMigrations(database, 26, recordedAt);

      expect(
        database
          .prepare(
            `SELECT phase, pi_session_id AS piSessionId FROM voice_pi_relays
             WHERE command_id = ?`,
          )
          .get(`command_${phase}`),
      ).toEqual({
        phase: "outcome-unknown",
        piSessionId: "maia_unavailable_runtime_session",
      });
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(26);
      database.close();
    });
  });
});
