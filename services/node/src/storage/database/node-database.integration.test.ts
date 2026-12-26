import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import type { TurnAttachmentUpload } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { turnSendRequestDigest } from "../../session/turn/storage/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import { seedSessionTestWorkspace } from "../../testing/database/index.js";
import { makeReadySession } from "../../testing/seeds/index.js";
import {
  configuredConnection,
  scopedConnection,
  scopedDirectory,
} from "../../testing/storage/index.js";

import { nodeDatabaseInternals } from "./node-database.js";

const actorId = "actor_local_user";
const sentAt = Date.parse("2026-08-10T08:00:04.000Z");

/** Narrower than the built-in limits both ways: a 1 KiB cap and one type. */
const configured = {
  ...defaultNodeSettings,
  turnAttachmentMaxBytes: 1024,
  turnAttachmentTypes: "image/png",
};

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const png = [...Buffer.from("89504e470d0a1a0a", "hex"), 1, 2, 3];
const gif = [...Buffer.from("GIF89a"), 1];

const upload = (
  name: string,
  bytes: readonly number[],
  mediaType: string,
): TurnAttachmentUpload => ({
  data: Buffer.from(bytes).toString("base64"),
  mediaType,
  name,
});

const count = (database: DatabaseSync, table: string): number =>
  Number(
    (
      database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {
        readonly n: bigint | number;
      }
    ).n,
  );

/** A real Node database opened under `configured`, and a running Session with a ready runtime in it. */
const acquireNodeWithSession = Effect.gen(function* () {
  const paths = pathsIn(yield* scopedDirectory);
  const resource = yield* Effect.acquireRelease(
    nodeDatabaseInternals
      .acquireAtVersion(paths, nodeDatabaseInternals.latestSchemaVersion)
      .pipe(Effect.provideService(CurrentNodeSettings, configured)),
    (opened) => opened.release.pipe(Effect.orDie),
  );
  const seeding = yield* configuredConnection(
    paths.databasePath,
    (database) => {
      seedSessionTestWorkspace(database, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
    },
  );
  return { resource, seeding, sessionId: makeReadySession(seeding) };
});

describe("the attachment limits of an acquired Node database", () => {
  it.effect(
    "turn.send takes the configured size cap and types, and a refused file writes nothing",
    () =>
      Effect.gen(function* () {
        const { resource, seeding, sessionId } = yield* acquireNodeWithSession;
        yield* TestClock.setTime(sentAt);
        const send = (commandId: string, file: TurnAttachmentUpload) => {
          const parameters = {
            attachments: [file],
            commandId,
            expectedRevision: "3",
            input: { text: "Look at this.", type: "text" },
            sessionId,
          } as const;
          return resource.sendTurn({
            actorId,
            parameters,
            requestDigest: turnSendRequestDigest(parameters),
          });
        };
        const tooLarge = upload(
          "large.png",
          [...png, ...Buffer.alloc(1024)],
          "image/png",
        );
        const notListed = upload("small.gif", gif, "image/gif");
        const receipts = count(seeding, "command_receipts");

        expect(resource.turnAttachmentLimits).toEqual({
          maxBytes: 1024,
          mediaTypes: ["image/png"],
        });
        expect(
          yield* Effect.flip(send("command_too_large", tooLarge)),
        ).toMatchObject({
          code: "turn_attachment_refused",
          message: expect.stringContaining("node.turn_attachment_max_bytes"),
        });
        expect(
          yield* Effect.flip(send("command_not_listed", notListed)),
        ).toMatchObject({
          code: "turn_attachment_refused",
          message: expect.stringContaining("node.turn_attachment_types"),
        });
        expect(count(seeding, "session_turn_attachments")).toBe(0);
        expect(count(seeding, "session_turns")).toBe(0);
        expect(count(seeding, "command_receipts")).toBe(receipts);

        const accepted = yield* send(
          "command_accepted",
          upload("small.png", png, "image/png"),
        );
        expect(accepted.turn.attachments).toMatchObject([
          { byteLength: png.length, mediaType: "image/png", name: "small.png" },
        ]);
        expect(count(seeding, "session_turn_attachments")).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );
});

const LATEST = nodeDatabaseInternals.latestSchemaVersion;
const BACKUPS = "migration-backups";

/** Opens the profile at `version` and closes it again. */
const startAndStop = (paths: ResolvedProfilePaths, version = LATEST) =>
  Effect.flatMap(
    nodeDatabaseInternals.acquireAtVersion(paths, version),
    (opened) => opened.release,
  );

/** Runs `change` on the closed profile's database through a connection of its own. */
const edit = (
  paths: ResolvedProfilePaths,
  change: (database: DatabaseSync) => void,
) => Effect.scoped(configuredConnection(paths.databasePath, change));

/**
 * Reads through a connection that cannot write. On a WAL file it leaves `-shm` and
 * `-wal` beside the file, so a test lists a directory before it reads there.
 */
const read = <TValue>(
  databasePath: string,
  query: (database: DatabaseSync) => TValue,
) =>
  Effect.scoped(
    Effect.map(scopedConnection(databasePath, { readOnly: true }), query),
  );

const storeTables = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'coordination%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));

const storeLedger = (database: DatabaseSync) =>
  database.prepare("SELECT * FROM coordination_store_migrations").all();

const secrets = (database: DatabaseSync) => ({
  metadata: database
    .prepare(
      "SELECT value FROM storage_metadata WHERE key = 'interaction_cursor_secret_v1'",
    )
    .get()?.value,
  store: storeTables(database).includes("coordination_records")
    ? database
        .prepare(
          "SELECT value FROM coordination_records WHERE namespace = 'interaction'",
        )
        .get()?.value
    : undefined,
});

/** What a database written before the coordination store existed looks like. */
const removeStore = (database: DatabaseSync) => {
  storeTables(database).forEach((table) => {
    database.exec(`DROP TABLE ${table}`);
  });
};

const backups = (paths: ResolvedProfilePaths) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    fileSystem.readDirectory(join(paths.stateDirectory, BACKUPS)),
  ).pipe(Effect.orElseSucceed((): readonly string[] => []));

const profile = Effect.map(scopedDirectory, pathsIn);

describe("the coordination store in a Node database", () => {
  it.effect(
    "backs up an existing database before the store's first migration",
    () =>
      Effect.gen(function* () {
        const paths = yield* profile;
        yield* startAndStop(paths);
        expect(yield* backups(paths)).toEqual([]);
        const before = yield* read(paths.databasePath, secrets);
        yield* edit(paths, removeStore);
        yield* startAndStop(paths);
        const [backup = "missing", ...others] = yield* backups(paths);
        expect(others).toEqual([]);
        yield* startAndStop(paths);
        expect(yield* backups(paths)).toEqual([backup]);
        const backupPath = join(paths.stateDirectory, BACKUPS, backup);
        expect(yield* read(backupPath, storeTables)).toEqual([]);
        expect(yield* read(paths.databasePath, secrets)).toEqual({
          metadata: before.metadata,
          store: before.metadata,
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each([
    [
      "newer",
      "INSERT INTO coordination_store_migrations(version, name, checksum, applied_at) VALUES (99, 'later', 'x', 'x')",
    ],
    [
      "diverged",
      "UPDATE coordination_store_migrations SET checksum = 'edited' WHERE version = 1",
    ],
  ] as const)(
    "refuses a %s store ledger as incompatible before it writes",
    ([, sql]) =>
      Effect.gen(function* () {
        const paths = yield* profile;
        yield* startAndStop(paths);
        yield* edit(paths, (database) => {
          database.exec(sql);
        });
        const before = yield* read(paths.databasePath, storeLedger);
        const refusal = yield* Effect.flip(startAndStop(paths));
        expect(refusal.code).toBe("storage_incompatible");
        expect(yield* read(paths.databasePath, storeLedger)).toEqual(before);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "leaves the store out of an older schema and keeps its secret on upgrade",
    () =>
      Effect.gen(function* () {
        const paths = yield* profile;
        yield* startAndStop(paths, LATEST - 1);
        expect(yield* read(paths.databasePath, storeTables)).toEqual([]);
        const older = yield* read(paths.databasePath, secrets);
        expect(older.metadata).toMatch(/^[a-f0-9]{64}$/u);
        expect(older.store).toBeUndefined();
        yield* startAndStop(paths);
        expect(yield* read(paths.databasePath, secrets)).toEqual({
          metadata: older.metadata,
          store: older.metadata,
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
