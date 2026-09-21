import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { interactionSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { migrationThirtySevenSql } from "./migration-thirty-seven.js";
import { applyMigrations, configureDatabase } from "./migrations.js";

const now = "2026-01-01T00:00:00.000Z";
const nullValue: null = JSON.parse("null");
const record = interactionSchema.parse({
  activationId: nullValue,
  answeredAt: nullValue,
  answerSchemaDigest: `sha256:${"a".repeat(64)}`,
  body: "Record a preference",
  createdAt: now,
  expiresAt: "2026-01-02T00:00:00.000Z",
  interactionId: "interaction_01",
  kind: "question",
  lifecycleStatus: "pending",
  origin: { kind: "external-cli" },
  projectId: "project_01",
  requestingActorId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.interaction/v1",
  sessionId: "session_01",
  subject: "Preference",
  wakeDisposition: "record-only",
});
const seedLegacyJournal = (database: DatabaseSync) => {
  database.exec(`
    INSERT INTO command_receipts(command_id,receipt_id,method,request_digest,result_json,event_cursor,created_at,actor_id,target_type,target_id)
      VALUES('command_legacy','receipt_legacy','session.create','${"c".repeat(64)}','{"legacy":"preserved"}',1,'${now}','actor_local_user','session','session_01');
    INSERT INTO domain_events(aggregate_type,aggregate_id,aggregate_sequence,event_type,payload_json,recorded_at,command_id)
      VALUES('session','session_01',1,'session.created','{"legacy":"preserved"}','${now}','command_legacy');
    INSERT INTO aggregate_revisions(aggregate_type,aggregate_id,revision) VALUES('session','session_01',1);
  `);
};
const seed = (database: DatabaseSync) => {
  configureDatabase(database);
  applyMigrations(database, 34, now);
  database.exec(`
    INSERT INTO projects(project_id,name,revision,created_at,updated_at) VALUES
      ('project_01','First',1,'${now}','${now}'), ('project_02','Second',1,'${now}','${now}');
    INSERT INTO workspaces(workspace_id,project_id,name,kind,state,revision,created_at,updated_at)
      VALUES('workspace_01','project_01','Main','local-main','ready',1,'${now}','${now}');
    INSERT INTO sessions(session_id,workspace_id,workspace_revision,runtime,profile,state,revision,created_at,updated_at)
      VALUES('session_01','workspace_01',1,'pi','pi-rpc','idle',1,'${now}','${now}');
  `);
  applyMigrations(database, 36, now);
  seedLegacyJournal(database);
};
const withDatabase = (check: (database: DatabaseSync) => void) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (database) =>
      Effect.sync(() => {
        seed(database);
        check(database);
      }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );
const snapshot = (database: DatabaseSync) =>
  [
    "projects",
    "workspaces",
    "sessions",
    "command_receipts",
    "domain_events",
    "aggregate_revisions",
  ].map((table) => database.prepare(`SELECT * FROM ${table}`).all());
const insertRecord = (
  database: DatabaseSync,
  overrides: Readonly<Record<string, unknown>> = {},
) => {
  const value = { ...record, ...overrides };
  database
    .prepare(
      `INSERT INTO interactions(interaction_id,project_id,session_id,actor_id,created_at,expires_at,record_json)
    VALUES(?,?,?,?,?,?,?)`,
    )
    .run(
      value.interactionId,
      value.projectId,
      value.sessionId,
      value.requestingActorId,
      value.createdAt,
      value.expiresAt,
      JSON.stringify(value),
    );
};
const insertAnswer = (
  database: DatabaseSync,
  actorId = "actor_local_user",
  resolvedAt = "2026-01-01T00:00:01.000Z",
) =>
  database
    .prepare(
      `INSERT INTO interaction_resolutions(interaction_id,actor_id,lifecycle_status,resolved_at,answer_json,response_digest)
    VALUES('interaction_01',?,'answered',?,?,?)`,
    )
    .run(
      actorId,
      resolvedAt,
      JSON.stringify({ kind: "text", value: "Yes" }),
      `sha256:${"b".repeat(64)}`,
    );
const migrate = (database: DatabaseSync) => {
  applyMigrations(database, 37, now);
};

it.effect(
  "adds empty interaction tables without changing existing identities, records, receipts or events",
  () =>
    withDatabase((database) => {
      const before = snapshot(database);
      expect(() =>
        database.prepare("SELECT * FROM interactions").all(),
      ).toThrow(/no such table/);
      migrate(database);
      expect(snapshot(database)).toEqual(before);
      expect(database.prepare("SELECT * FROM interactions").all()).toEqual([]);
      expect(
        database.prepare("SELECT * FROM interaction_resolutions").all(),
      ).toEqual([]);
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(
        database
          .prepare("SELECT user_version AS version FROM pragma_user_version")
          .get(),
      ).toMatchObject({ version: 37 });
      migrate(database);
      expect(snapshot(database)).toEqual(before);
    }),
);

it.effect(
  "requires real Session/Project scope and keeps answer material out of creation projections",
  () =>
    withDatabase((database) => {
      migrate(database);
      expect(() => {
        insertRecord(database, { projectId: "project_02" });
      }).toThrow(/scope mismatch/);
      expect(() => {
        insertRecord(database, { sessionId: "session_missing" });
      }).toThrow(/scope mismatch/);
      expect(() => {
        insertRecord(database, { answer: { kind: "text", value: "private" } });
      }).toThrow(/CHECK constraint/);
      expect(() => {
        insertRecord(database, { respondingActorId: "actor_local_user" });
      }).toThrow(/CHECK constraint/);
      expect(() => {
        insertRecord(database, { responseDigest: `sha256:${"a".repeat(64)}` });
      }).toThrow(/CHECK constraint/);
      expect(() => {
        insertRecord(database, { body: "x".repeat(16_385) });
      }).toThrow(/CHECK constraint/);
      insertRecord(database);
      expect(
        database.prepare("SELECT count(*) AS count FROM interactions").get(),
      ).toMatchObject({ count: 1 });
    }),
);

it.effect(
  "makes the original request immutable, including both SQLite replacement conflict paths",
  () =>
    withDatabase((database) => {
      migrate(database);
      insertRecord(database);
      expect(() => {
        database.exec("UPDATE interactions SET actor_id = 'actor_other'");
      }).toThrow(/immutable/);
      expect(() => {
        database.exec("DELETE FROM interactions");
      }).toThrow(/immutable/);
      expect(() => {
        insertRecord(database);
      }).toThrow(/immutable/);
      const replacement = `INSERT OR REPLACE INTO interactions SELECT sequence,'interaction_other',project_id,session_id,
    actor_id,created_at,expires_at,json_set(record_json,'$.interactionId','interaction_other') FROM interactions`;
      expect(() => {
        database.exec(replacement);
      }).toThrow(/immutable/);
      expect(
        database
          .prepare("SELECT interaction_id AS interactionId FROM interactions")
          .all(),
      ).toEqual([{ interactionId: "interaction_01" }]);
    }),
);

it.effect(
  "reproduces the replacement loophole without the sequence fence in an isolated schema",
  () =>
    withDatabase((database) => {
      database.exec(
        migrationThirtySevenSql.replace(" OR sequence = NEW.sequence", ""),
      );
      insertRecord(database);
      database.exec(`INSERT OR REPLACE INTO interactions SELECT sequence,'interaction_other',project_id,session_id,
    actor_id,created_at,expires_at,json_set(record_json,'$.interactionId','interaction_other') FROM interactions`);
      expect(
        database
          .prepare("SELECT interaction_id AS interactionId FROM interactions")
          .all(),
      ).toEqual([{ interactionId: "interaction_other" }]);
    }),
);

it.effect(
  "permits one immutable owner answer before expiry and no response after expiry or before creation",
  () =>
    withDatabase((database) => {
      migrate(database);
      insertRecord(database);
      expect(() => insertAnswer(database, "actor_other")).toThrow(
        /owner or time mismatch/,
      );
      expect(() =>
        insertAnswer(database, "actor_local_user", "2025-12-31T23:59:59.999Z"),
      ).toThrow(/owner or time mismatch/);
      expect(() =>
        insertAnswer(database, "actor_local_user", "2026-01-02T00:00:00.000Z"),
      ).toThrow(/owner or time mismatch/);
      insertAnswer(database);
      expect(() => insertAnswer(database)).toThrow(/immutable/);
      expect(() => {
        database.exec("UPDATE interaction_resolutions SET answer_json = '{}' ");
      }).toThrow(/immutable/);
      expect(() => {
        database.exec("DELETE FROM interaction_resolutions");
      }).toThrow(/immutable/);
      expect(() => {
        database.exec(
          "INSERT OR REPLACE INTO interaction_resolutions SELECT * FROM interaction_resolutions",
        );
      }).toThrow(/immutable/);
      expect(
        database
          .prepare(
            "SELECT actor_id AS actorId, lifecycle_status AS lifecycleStatus FROM interaction_resolutions",
          )
          .all(),
      ).toEqual([{ actorId: "actor_local_user", lifecycleStatus: "answered" }]);
    }),
);

it.effect(
  "records cancellation without an answer and excludes a later answer",
  () =>
    withDatabase((database) => {
      migrate(database);
      insertRecord(database);
      database
        .prepare(
          `INSERT INTO interaction_resolutions(interaction_id,actor_id,lifecycle_status,resolved_at)
    VALUES('interaction_01','actor_local_user','cancelled',?)`,
        )
        .run(now);
      expect(() => insertAnswer(database)).toThrow(/immutable/);
      expect(
        database
          .prepare(
            "SELECT lifecycle_status AS lifecycleStatus, answer_json AS answerJson, response_digest AS responseDigest FROM interaction_resolutions",
          )
          .get(),
      ).toEqual({
        answerJson: nullValue,
        lifecycleStatus: "cancelled",
        responseDigest: nullValue,
      });
    }),
);
