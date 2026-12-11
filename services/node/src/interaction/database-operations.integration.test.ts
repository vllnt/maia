import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import { storeConnection } from "../storage/transaction/index.js";
import { sqliteCoordinationStoreLayer } from "../store/index.js";

import { ensureInteractionCursorSecret } from "./database-operations.js";

const appliedAt = "2026-12-11T00:00:00.000Z";
/** A fake 64-digit hexadecimal value an earlier Node would have stored. */
const legacyValue = Array.from({ length: 64 }, (_, index) =>
  (index % 16).toString(16),
).join("");

const nodeDatabase = (location: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const database = new DatabaseSync(location);
      configureDatabase(database);
      applyMigrations(database, LATEST_SCHEMA_VERSION, appliedAt);
      return database;
    }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

const ensure = (database: DatabaseSync) =>
  Effect.gen(function* () {
    const writeLock = yield* Semaphore.make(1);
    return yield* ensureInteractionCursorSecret(database).pipe(
      Effect.provide(
        sqliteCoordinationStoreLayer({
          database: storeConnection(database),
          writeLock,
        }),
      ),
    );
  });

const storedRecord = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT CAST(revision AS TEXT) AS revision, value FROM coordination_records WHERE namespace = 'interaction'",
    )
    .all();

const temporaryFile = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-interaction-secret-"))),
  (directory) =>
    Effect.sync(() => {
      rmSync(directory, { force: true, recursive: true });
    }),
).pipe(Effect.map((directory) => join(directory, "node.sqlite")));

it.effect(
  "carries the secret an earlier Node kept over to the store unchanged",
  () =>
    Effect.gen(function* () {
      const database = yield* nodeDatabase(":memory:");
      database
        .prepare(
          "INSERT INTO storage_metadata(key, value) VALUES ('interaction_cursor_secret_v1', ?)",
        )
        .run(legacyValue);
      expect(yield* ensure(database)).toBe(legacyValue);
      expect(yield* ensure(database)).toBe(legacyValue);
      expect(storedRecord(database)).toEqual([
        { revision: "1", value: legacyValue },
      ]);
    }),
);

it.effect(
  "makes one secret on a new database and keeps it across restarts",
  () =>
    Effect.gen(function* () {
      const location = yield* temporaryFile;
      const first = yield* Effect.scoped(
        Effect.flatMap(nodeDatabase(location), ensure),
      );
      expect(first).toMatch(/^[a-f0-9]{64}$/u);
      const database = yield* nodeDatabase(location);
      expect(yield* ensure(database)).toBe(first);
      expect(storedRecord(database)).toEqual([{ revision: "1", value: first }]);
      expect(
        database
          .prepare(
            "SELECT 1 FROM storage_metadata WHERE key = 'interaction_cursor_secret_v1'",
          )
          .all(),
      ).toEqual([]);
    }),
);

it.effect("fails closed on a stored secret it cannot read", () =>
  Effect.gen(function* () {
    const database = yield* nodeDatabase(":memory:");
    yield* ensure(database);
    database
      .prepare(
        "UPDATE coordination_records SET value = 'not-a-secret' WHERE namespace = 'interaction'",
      )
      .run();
    expect(yield* Effect.flip(ensure(database))).toMatchObject({
      _tag: "StoreFailure",
      operation: "interaction.cursor-secret",
    });
  }),
);
