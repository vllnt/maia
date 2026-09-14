import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { migrationThirtySql } from "./migration-thirty.js";
import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
} from "./migrations.js";

const now = "2026-09-01T12:00:00.000Z";
const commandId = "managed_voice_guard";
const digest = "a".repeat(64);
const proof = "b".repeat(64);
const result = JSON.stringify({
  createdAt: now,
  id: "turn_guard",
  sessionId: "session_guard",
  sessionRevision: "2",
  state: "queued",
});
const metadata = {
  action: "turn.send",
  actorId: "actor_guard",
  authorityDigest: digest,
  expectedRevision: "1",
  inputDigest: digest,
  requestDigest: digest,
  sessionId: "session_guard",
  version: 1,
};

const databaseLayer = Effect.acquireRelease(
  Effect.sync(() => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 29, now);
    // Trigger-level fixtures omit unrelated Session and Workspace records.
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO voice_pi_relay_previews(
    command_id, actor_id, method, body_intent_digest, proof_digest, workspace_id,
    workspace_revision, context_revision, session_id, pi_session_id,
    activation_command_id, expires_at, expires_at_ms, created_at, updated_at
  ) VALUES (?, 'actor_guard', 'voice.pi.relay', ?, ?, 'workspace_guard', 1, 1,
    'session_guard', 'pi_guard', 'activation_guard', ?, ?, ?, ?)`,
      )
      .run(commandId, digest, proof, now, Date.parse(now) + 30_000, now, now);
    return database;
  }),
  (database) =>
    Effect.sync(() => {
      database.close();
    }),
);

const insertReceipt = (
  database: DatabaseSync,
  changes: Partial<Record<string, string>> = {},
) => {
  const receipt = {
    actor: "actor_guard",
    createdAt: now,
    digest,
    method: "turn.send",
    result,
    targetId: "turn_guard",
    targetType: "turn",
    ...changes,
  };
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method,
    request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
    VALUES (?, 'receipt_guard', ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(
      commandId,
      receipt.method,
      receipt.digest,
      receipt.result,
      receipt.createdAt,
      receipt.actor,
      receipt.targetType,
      receipt.targetId,
    );
};
const authorize = (database: DatabaseSync) =>
  database
    .prepare(
      `UPDATE voice_pi_relay_previews
  SET managed_metadata_json = ?, managed_confirmation_digest = ?, managed_receipt_json = ?,
    consumed_at = ?, consumed_at_ms = ? WHERE command_id = ?`,
    )
    .run(
      JSON.stringify(metadata),
      proof,
      result,
      now,
      Date.parse(now),
      commandId,
    );

const fixture = (test: (database: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const database = yield* databaseLayer;
    yield* Effect.sync(() => {
      test(database);
    });
  }).pipe(Effect.scoped);

describe("schema-v30 managed voice receipt reservation", () => {
  it.effect("rolls back DDL and preserves the v28 reservation", () =>
    fixture((database) => {
      database.exec("BEGIN IMMEDIATE");
      database.exec(migrationThirtySql);
      database.exec("ROLLBACK");
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(29);
      expect(
        database
          .prepare(
            "SELECT name FROM pragma_table_info('voice_pi_relay_previews') WHERE name = 'managed_metadata_json'",
          )
          .all(),
      ).toEqual([]);
      expect(() => {
        insertReceipt(database);
      }).toThrow("voice_pi_relay_preview_command_id_reserved");
      applyMigrations(database, 30, now);
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(30);
    }),
  );

  it.effect(
    "rejects pending, missing and malformed metadata and exact receipt mismatches",
    () =>
      fixture((database) => {
        applyMigrations(database, 30, now);
        expect(() => {
          insertReceipt(database);
        }).toThrow("reserved");
        authorize(database);
        database.exec(
          "UPDATE voice_pi_relay_previews SET consumed_at = NULL, consumed_at_ms = NULL",
        );
        expect(() => {
          insertReceipt(database);
        }).toThrow("reserved");
        authorize(database);
        [
          "{",
          "null",
          "{}",
          "[]",
          ...Object.keys(metadata).map((key) =>
            JSON.stringify({ ...metadata, [key]: undefined }),
          ),
          JSON.stringify({ ...metadata, action: "voice.pi.relay" }),
        ].forEach((value) => {
          database
            .prepare(
              "UPDATE voice_pi_relay_previews SET managed_metadata_json = ?",
            )
            .run(value);
          expect(() => {
            insertReceipt(database);
          }).toThrow("reserved");
        });
        authorize(database);
        (
          [
            { method: "other" },
            { actor: "wrong" },
            { digest: "c".repeat(64) },
            { targetType: "session" },
            { targetId: "turn_wrong" },
            { createdAt: "2026-09-01T12:00:01.000Z" },
            { result: JSON.stringify({ id: "turn_wrong" }) },
          ] satisfies Record<string, string>[]
        ).forEach((changes) => {
          expect(() => {
            insertReceipt(database, changes);
          }).toThrow("reserved");
        });
        database.exec(
          "UPDATE voice_pi_relay_previews SET managed_confirmation_digest = NULL",
        );
        expect(() => {
          insertReceipt(database);
        }).toThrow("reserved");
        authorize(database);
        insertReceipt(database);
        expect(
          database
            .prepare("SELECT count(*) AS count FROM command_receipts")
            .get(),
        ).toEqual({ count: 1 });
      }),
  );

  it.effect("preserves the exact acknowledged legacy relay exception", () =>
    fixture((database) => {
      applyMigrations(database, 30, now);
      database
        .prepare(
          `INSERT INTO voice_pi_relays(command_id, actor_id, request_digest,
      input_digest, workspace_id, workspace_revision, context_revision, session_id,
      pi_session_id, phase, created_at, updated_at) VALUES (?, 'actor_guard', ?, ?,
      'workspace_guard', 1, 1, 'session_guard', 'pi_guard', 'prepared', ?, ?)`,
        )
        .run(commandId, digest, digest, now, now);
      expect(() => {
        insertReceipt(database);
      }).toThrow("reserved");
      database.exec("UPDATE voice_pi_relays SET phase = 'acknowledged'");
      insertReceipt(database, {
        method: "voice.pi.relay",
        targetId: "session_guard",
        targetType: "session",
      });
      expect(
        database.prepare("SELECT method FROM command_receipts").get(),
      ).toEqual({ method: "voice.pi.relay" });
    }),
  );
});
