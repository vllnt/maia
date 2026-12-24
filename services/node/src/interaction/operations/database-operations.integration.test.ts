import { randomBytes } from "node:crypto";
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
} from "../../storage/schema/index.js";
import { storeConnection } from "../../storage/transaction/index.js";
import { sqliteCoordinationStoreLayer } from "../../store/index.js";

import { ensureInteractionCursorSecret } from "./database-operations.js";

const appliedAt = "2026-12-11T00:00:00.000Z";
const METADATA_KEY = "interaction_cursor_secret_v1";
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
    return yield* ensureInteractionCursorSecret(database, writeLock).pipe(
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

const metadataSecret = (database: DatabaseSync) =>
  database
    .prepare("SELECT value FROM storage_metadata WHERE key = ?")
    .get(METADATA_KEY)?.value;

const setMetadataSecret = (database: DatabaseSync, value: string) =>
  database
    .prepare(
      "INSERT INTO storage_metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(METADATA_KEY, value);

/**
 * What a Node from before the coordination store does on its first
 * interaction: it reads the secret from `storage_metadata` and makes one when
 * none is there.
 */
const earlierNodeSecret = (database: DatabaseSync) => {
  if (metadataSecret(database) === undefined)
    setMetadataSecret(database, randomBytes(32).toString("hex"));
  return metadataSecret(database);
};

const temporaryFile = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-interaction-secret-"))),
  (directory) =>
    Effect.sync(() => {
      rmSync(directory, { force: true, recursive: true });
    }),
).pipe(Effect.map((directory) => join(directory, "node.sqlite")));

/** Starts this Node, rolls back to an earlier one, then upgrades again. */
const rollBackAndUpgrade = (location: string) =>
  Effect.gen(function* () {
    const first = yield* Effect.scoped(
      Effect.flatMap(nodeDatabase(location), ensure),
    );
    const earlier = yield* Effect.scoped(
      Effect.map(nodeDatabase(location), earlierNodeSecret),
    );
    const again = yield* Effect.scoped(
      Effect.flatMap(nodeDatabase(location), ensure),
    );
    return { again, earlier, first };
  });

it.effect(
  "carries the secret an earlier Node kept over to the store unchanged",
  () =>
    Effect.gen(function* () {
      const database = yield* nodeDatabase(":memory:");
      setMetadataSecret(database, legacyValue);
      expect(yield* ensure(database)).toBe(legacyValue);
      expect(yield* ensure(database)).toBe(legacyValue);
      expect(storedRecord(database)).toEqual([
        { revision: "1", value: legacyValue },
      ]);
      expect(metadataSecret(database)).toBe(legacyValue);
    }),
);

it.effect(
  "keeps a new database's secret through a rollback and an upgrade",
  () =>
    Effect.gen(function* () {
      const location = yield* temporaryFile;
      const { again, earlier, first } = yield* rollBackAndUpgrade(location);
      expect(first).toMatch(/^[a-f0-9]{64}$/u);
      expect(earlier).toBe(first);
      expect(again).toBe(first);
      const database = yield* nodeDatabase(location);
      expect(storedRecord(database)).toEqual([{ revision: "1", value: first }]);
      expect(metadataSecret(database)).toBe(first);
    }),
);

it.effect(
  "keeps an upgraded database's secret through a rollback and an upgrade",
  () =>
    Effect.gen(function* () {
      const location = yield* temporaryFile;
      yield* Effect.scoped(
        Effect.map(nodeDatabase(location), (database) =>
          setMetadataSecret(database, legacyValue),
        ),
      );
      expect(yield* rollBackAndUpgrade(location)).toEqual({
        again: legacyValue,
        earlier: legacyValue,
        first: legacyValue,
      });
    }),
);

it.effect("fails closed when the two copies of the secret differ", () =>
  Effect.gen(function* () {
    const database = yield* nodeDatabase(":memory:");
    yield* ensure(database);
    setMetadataSecret(database, legacyValue);
    expect(yield* Effect.flip(ensure(database))).toMatchObject({
      _tag: "StoreFailure",
      cause: expect.stringMatching(/different interaction cursor secrets/u),
      operation: "interaction.cursor-secret",
    });
  }),
);

it.effect.each([
  [
    "storage_metadata",
    (database: DatabaseSync) => setMetadataSecret(database, "not-a-secret"),
  ],
  [
    "the coordination store",
    (database: DatabaseSync) =>
      database
        .prepare(
          "UPDATE coordination_records SET value = 'not-a-secret' WHERE namespace = 'interaction'",
        )
        .run(),
  ],
] as const)("fails closed on a secret in %s it cannot read", ([, corrupt]) =>
  Effect.gen(function* () {
    const database = yield* nodeDatabase(":memory:");
    yield* ensure(database);
    corrupt(database);
    expect(yield* Effect.flip(ensure(database))).toMatchObject({
      _tag: "StoreFailure",
      operation: "interaction.cursor-secret",
    });
  }),
);
