import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/migrations.js";

import { bootstrapDigest } from "./bootstrap-commit-schema.js";
import {
  type BootstrapCommitInput,
  bootstrapCommitMigrationSql,
  BootstrapCommitStore,
} from "./bootstrap-commit-store.js";

const prepared = (commandId = "command_01", workspaceName = "Team") => {
  const value = {
    intent: {
      commandId,
      expectedBootstrapRevision: "0",
      inputDigest: "",
      ownerDisplayName: "Ada",
      previewId: "preview_01",
      schemaVersion: 1,
      workspaceName,
    },
    preview: {
      authoritySource: "local-os-profile-owner",
      clientId: "client_01",
      commandId,
      deviceId: "device_01",
      expectedBootstrapRevision: "0",
      expiresAt: "1970-01-01T00:02:00.000Z",
      inputDigest: "",
      issuedAt: "1970-01-01T00:00:00.000Z",
      method: "team-workspace.bootstrap.preview",
      nodeEpoch: "epoch_01",
      nodeId: "node_01",
      previewId: "preview_01",
      releaseQualified: false,
      role: "owner",
      schemaVersion: 1,
      teamWorkspaceId: "team_01",
      userId: "user_01",
    },
  } as const;
  const digest = bootstrapDigest(value);
  return {
    intent: { ...value.intent, inputDigest: digest },
    preview: { ...value.preview, inputDigest: digest },
  };
};
const input = (): BootstrapCommitInput => ({
  deviceExpiresAt: "1970-01-02T00:00:00.000Z",
  expectedNodeEpoch: "epoch_01",
  prepared: prepared(),
  profileOwnerBinding: "test-owner-and-profile",
});
const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-bootstrap-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const path = join(root, "test.sqlite");
  const open = Effect.acquireRelease(
    Effect.sync(() => {
      const db = new DatabaseSync(path);
      configureDatabase(db);
      return db;
    }),
    (db) =>
      Effect.sync(() => {
        db.close();
      }),
  );
  yield* Effect.scoped(
    Effect.gen(function* () {
      const db = yield* open;
      yield* Effect.sync(() => {
        applyMigrations(db, LATEST_SCHEMA_VERSION, "1970-01-01T00:00:00.000Z");
        db.exec(`BEGIN IMMEDIATE; ${bootstrapCommitMigrationSql} COMMIT;`);
      });
    }),
  );
  return { open };
});
const run = (db: DatabaseSync, value = input()) =>
  Effect.gen(function* () {
    const store = yield* BootstrapCommitStore;
    return yield* store.commit(value);
  }).pipe(Effect.provide(BootstrapCommitStore.layer(db)));
const errorCode = (db: DatabaseSync, value = input()) =>
  run(db, value).pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );
const revision = (db: DatabaseSync) =>
  Effect.sync(
    () =>
      db.prepare("SELECT revision FROM internal_bootstrap_aggregate").get()
        ?.revision,
  );

describe("staged internal bootstrap SQLite commit", () => {
  it.effect(
    "persists all identities and exact retry evidence across close/reopen, without public receipts",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture;
          const first = yield* Effect.scoped(
            Effect.gen(function* () {
              const db = yield* f.open;
              const result = yield* run(db);
              expect(result.delivery).toBe("new");
              expect(result.record.identity.userMembership.role).toBe("owner");
              expect(yield* revision(db)).toBe(1);
              expect(
                yield* Effect.sync(
                  () =>
                    db
                      .prepare("SELECT COUNT(*) AS n FROM command_receipts")
                      .get()?.n,
                ),
              ).toBe(0);
              expect(
                yield* Effect.sync(
                  () =>
                    db.prepare("SELECT COUNT(*) AS n FROM domain_events").get()
                      ?.n,
                ),
              ).toBe(0);
              return result;
            }),
          );
          yield* TestClock.adjust("3 minutes");
          const db = yield* f.open;
          const duplicate = yield* run(db, {
            ...input(),
            expectedNodeEpoch: "restarted_epoch",
          });
          expect(duplicate).toEqual({
            delivery: "duplicate",
            record: first.record,
          });
        }),
      ),
  );
  it.effect(
    "rolls back the aggregate update when a triggered insert fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture;
          const db = yield* f.open;
          yield* Effect.sync(() => {
            db.exec(`CREATE TABLE injected_failure (value INTEGER CHECK (value = 0)) STRICT;
      CREATE TRIGGER fail_bootstrap AFTER UPDATE ON internal_bootstrap_aggregate BEGIN
      INSERT INTO injected_failure VALUES (1); END;`);
          });
          expect(yield* errorCode(db)).toBe("storage_failed");
          expect(yield* revision(db)).toBe(0);
          yield* Effect.sync(() => {
            db.exec("DROP TRIGGER fail_bootstrap");
          });
          expect((yield* run(db)).delivery).toBe("new");
        }),
      ),
  );
  it.effect(
    "serializes competing separate connections to one new and one duplicate",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture;
          const a = yield* f.open;
          const b = yield* f.open;
          expect(yield* revision(a)).toBe(0);
          expect(yield* revision(b)).toBe(0);
          const results = yield* Effect.all([run(a), run(b)], {
            concurrency: "unbounded",
          });
          expect(results.map((r) => r.delivery).sort()).toEqual([
            "duplicate",
            "new",
          ]);
          expect(yield* revision(b)).toBe(1);
        }),
      ),
  );
  it.effect(
    "rejects conflicting digest, owner, and competing command without takeover",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture;
          const a = yield* f.open;
          const b = yield* f.open;
          const results = yield* Effect.all(
            [
              run(a),
              errorCode(b, { ...input(), prepared: prepared("command_02") }),
            ],
            { concurrency: "unbounded" },
          );
          expect(results[1]).toBe("bootstrap_already_completed");
          expect(
            yield* errorCode(a, {
              ...input(),
              prepared: prepared("command_01", "Other team"),
            }),
          ).toBe("idempotency_conflict");
          expect(
            yield* errorCode(a, {
              ...input(),
              profileOwnerBinding: "other-owner",
            }),
          ).toBe("bootstrap_binding_mismatch");
          expect(yield* revision(a)).toBe(1);
        }),
      ),
  );
  it.effect("rejects expiry and wrong epoch before mutation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture;
        const db = yield* f.open;
        expect(
          yield* errorCode(db, {
            ...input(),
            expectedNodeEpoch: "wrong_epoch",
          }),
        ).toBe("bootstrap_binding_mismatch");
        yield* TestClock.adjust("2 minutes");
        expect(yield* errorCode(db)).toBe("bootstrap_preview_expired");
        expect(yield* revision(db)).toBe(0);
      }),
    ),
  );
  it.effect(
    "fails closed on malformed persisted snapshots and missing aggregate state",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* fixture;
          const db = yield* f.open;
          const committed = yield* run(db);
          yield* Effect.forEach(
            [
              {},
              { ...committed.record, credential: "forbidden" },
              {
                ...committed.record,
                identity: {
                  ...committed.record.identity,
                  userMembership: {
                    ...committed.record.identity.userMembership,
                    role: "administrator",
                  },
                },
              },
            ],
            (snapshot) =>
              Effect.gen(function* () {
                yield* Effect.sync(() =>
                  db
                    .prepare(
                      "UPDATE internal_bootstrap_aggregate SET snapshot_json = ?",
                    )
                    .run(JSON.stringify(snapshot)),
                );
                expect(yield* errorCode(db)).toBe("bootstrap_integrity_failed");
              }),
          );
          yield* Effect.sync(() => {
            db.exec("DELETE FROM internal_bootstrap_aggregate");
          });
          expect(yield* errorCode(db)).toBe("bootstrap_integrity_failed");
        }),
      ),
  );
});
