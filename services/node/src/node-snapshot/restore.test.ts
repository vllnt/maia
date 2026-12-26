import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import type {
  NodeSnapshotCreateResult,
  NodeSnapshotRestorePreviewResult,
} from "@maiaos/protocol";
import { Effect, type FileSystem } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import { seedSessionTestWorkspace } from "../testing/database/index.js";
import { makeReadySession } from "../testing/seeds/index.js";
import { scopedDirectory } from "../testing/storage/index.js";

import {
  executeNodeSnapshotRequest,
  type NodeSnapshotRequestServices,
} from "./request.js";
import { previewRestore } from "./restore.js";

const pathsIn = (root: string): ResolvedProfilePaths => {
  mkdirSync(join(root, "state"), { recursive: true });
  return {
    connectionDescriptorPath: join(root, "connection.json"),
    credentialPath: join(root, "auth.token"),
    databasePath: join(root, "state", "maia.sqlite"),
    endpointAddress: join(root, "node.sock"),
    lockPath: join(root, "instance.lock"),
    observabilityPath: join(root, "events.ndjson"),
    profile: "test",
    runtimeDirectory: root,
    stateDirectory: join(root, "state"),
    transport: "unix",
  };
};

const acquire = (paths: ResolvedProfilePaths) =>
  nodeDatabaseInternals.acquireAtVersion(
    paths,
    nodeDatabaseInternals.latestSchemaVersion,
  );

const servicesOf = (
  database: NodeDatabaseResource,
): NodeSnapshotRequestServices => ({
  database,
  maiaVersion: "0.1.0-test",
  profile: "test",
});

type Fixture = {
  readonly created: NodeSnapshotCreateResult;
  readonly paths: ResolvedProfilePaths;
  readonly root: string;
  readonly snapshot: string;
};

/** A snapshot of an empty Node, and a second Node to restore it onto. */
const fixture = Effect.gen(function* () {
  const root = yield* scopedDirectory;
  const source = yield* acquire(pathsIn(join(root, "a")));
  const snapshot = join(root, "a.maia-snapshot");
  const created = yield* executeNodeSnapshotRequest(servicesOf(source), {
    method: "node.snapshot.create",
    parameters: { path: snapshot },
  });
  yield* source.release;
  if (created.method !== "node.snapshot.create")
    throw new TypeError("expected a create result");
  return { created, paths: pathsIn(join(root, "b")), root, snapshot };
});

const preview = (
  database: NodeDatabaseResource,
  path: string,
  commandId = "command_restore_unit",
) =>
  Effect.flatMap(
    executeNodeSnapshotRequest(servicesOf(database), {
      method: "node.snapshot.restore.preview",
      parameters: { commandId, path },
    }),
    (result) =>
      result.method === "node.snapshot.restore.preview"
        ? Effect.succeed(result)
        : Effect.die(new TypeError("expected a preview")),
  );

type Confirmation = Pick<
  NodeSnapshotRestorePreviewResult,
  | "commandId"
  | "digest"
  | "inputDigest"
  | "path"
  | "proof"
  | "revision"
  | "validUntil"
>;

const confirm = (
  database: NodeDatabaseResource,
  previewed: Confirmation,
  change: Record<string, string> = {},
) =>
  executeNodeSnapshotRequest(servicesOf(database), {
    method: "node.snapshot.restore.confirm",
    parameters: {
      commandId: previewed.commandId,
      digest: previewed.digest,
      inputDigest: previewed.inputDigest,
      path: previewed.path,
      proof: previewed.proof,
      revision: previewed.revision,
      validUntil: previewed.validUntil,
      ...change,
    },
  });

const restoreTest = (
  name: string,
  body: (
    fixture: Fixture,
  ) => Effect.Effect<void, unknown, FileSystem.FileSystem>,
) => {
  effectIt.effect(
    name,
    () =>
      Effect.flatMap(fixture, body).pipe(
        Effect.scoped,
        Effect.provide(NodeFileSystem.layer),
      ),
    60_000,
  );
};

const receipts = (path: string): number => {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return Number(
      database
        .prepare(
          "SELECT count(*) AS value FROM command_receipts WHERE method = 'node.snapshot.restore.confirm'",
        )
        .get()?.value,
    );
  } finally {
    database.close();
  }
};

describe("Node snapshot restore confirmation (REC-1b)", () => {
  restoreTest(
    "refuses while a Session on the Node is live and names it",
    ({ paths, snapshot }) =>
      Effect.gen(function* () {
        const target = yield* acquire(paths);
        const raw = new DatabaseSync(paths.databasePath);
        seedSessionTestWorkspace(raw, {
          projectId: "project_01",
          revision: 2n,
          workspaceId: "workspace_01",
        });
        const sessionId = makeReadySession(raw);
        raw.close();
        const previewed = yield* preview(target, snapshot);
        expect(previewed.liveSessions).toEqual([sessionId]);
        const refused = yield* Effect.flip(confirm(target, previewed));
        expect(refused.code).toBe("storage_conflict");
        expect(refused.message).toContain("live_session");
        expect(refused.message).toContain(sessionId);
        yield* target.release;
      }),
  );

  restoreTest(
    "replays the same command before and after the start applies it, with one receipt",
    ({ created, paths, snapshot }) =>
      Effect.gen(function* () {
        const target = yield* acquire(paths);
        const previewed = yield* preview(target, snapshot);
        const first = yield* confirm(target, previewed);
        const again = yield* confirm(target, previewed);
        expect(first).toMatchObject({ replayed: false, state: "staged" });
        expect(again).toEqual({ ...first, replayed: true });
        const other = yield* preview(target, snapshot, "command_restore_other");
        const waiting = yield* Effect.flip(confirm(target, other));
        expect(waiting.message).toContain("already staged");
        yield* target.release;
        const restarted = yield* acquire(paths);
        const applied = yield* confirm(restarted, previewed);
        expect(applied).toMatchObject({
          digest: created.manifest.payload.digest,
          receiptId:
            first.method === "node.snapshot.restore.confirm"
              ? first.receiptId
              : "",
          replayed: true,
          state: "applied",
        });
        expect(receipts(paths.databasePath)).toBe(1);
        yield* restarted.release;
      }),
  );

  restoreTest(
    "refuses a changed proof and an expired preview as stale",
    ({ paths, snapshot }) =>
      Effect.gen(function* () {
        const target = yield* acquire(paths);
        const previewed = yield* preview(target, snapshot);
        const forged = yield* Effect.flip(
          confirm(target, previewed, { proof: "x".repeat(43) }),
        );
        expect(forged.message).toContain("stale");
        yield* TestClock.adjust("6 minutes");
        const expired = yield* Effect.flip(confirm(target, previewed));
        expect(expired.code).toBe("storage_conflict");
        expect(expired.message).toContain("stale");
        yield* target.release;
      }),
  );

  restoreTest(
    "refuses a changed file with both digests and a newer schema",
    ({ created, paths, root, snapshot }) =>
      Effect.gen(function* () {
        const target = yield* acquire(paths);
        const previewed = yield* preview(target, snapshot);
        const bytes = readFileSync(snapshot);
        const offset = bytes.indexOf("\n") + 1;
        const payload = join(root, "payload.sqlite");
        writeFileSync(payload, bytes.subarray(offset));
        const newer = created.manifest.schemaVersion + 1;
        const raw = new DatabaseSync(payload);
        raw.exec(`PRAGMA user_version = ${String(newer)}`);
        raw.close();
        const rewritten = readFileSync(payload);
        const manifest = {
          ...created.manifest,
          payload: {
            bytes: rewritten.byteLength,
            digest: `sha256:${createHash("sha256").update(rewritten).digest("hex")}`,
          },
          schemaVersion: newer,
        };
        writeFileSync(
          snapshot,
          Buffer.concat([
            Buffer.from(`${JSON.stringify(manifest)}\n`),
            rewritten,
          ]),
        );
        const changed = yield* Effect.flip(confirm(target, previewed));
        expect(changed.code).toBe("storage_corrupt");
        expect(changed.message).toContain("digest_mismatch");
        expect(changed.message).toContain(created.manifest.payload.digest);
        expect(changed.message).toContain(manifest.payload.digest);
        const future = yield* previewRestore(target, {
          actorId: "actor_local_user",
          commandId: "command_restore_future",
          manifest,
          path: snapshot,
        });
        const incompatible = yield* Effect.flip(
          confirm(target, { ...previewed, ...future }),
        );
        expect(incompatible.code).toBe("storage_incompatible");
        yield* target.release;
      }),
  );

  restoreTest(
    "replays the same command across a fresh preview instead of refusing it",
    ({ paths, snapshot }) =>
      Effect.gen(function* () {
        const target = yield* acquire(paths);
        const first = yield* preview(target, snapshot);
        yield* TestClock.adjust("1 second");
        const second = yield* preview(target, snapshot);
        const staged = yield* confirm(target, first);
        const again = yield* confirm(target, second);
        expect(again).toEqual({ ...staged, replayed: true });
        yield* target.release;
      }),
  );

  restoreTest(
    "serializes overlapping confirmations of one command, so the next start applies the staged copy",
    ({ created, paths, snapshot }) =>
      Effect.gen(function* () {
        const target = yield* acquire(paths);
        const previewed = yield* preview(target, snapshot);
        const results = yield* Effect.all(
          [confirm(target, previewed), confirm(target, previewed)],
          { concurrency: "unbounded" },
        );
        expect(results.map((result) => result.method)).toEqual([
          "node.snapshot.restore.confirm",
          "node.snapshot.restore.confirm",
        ]);
        yield* target.release;
        const restarted = yield* acquire(paths);
        expect(yield* confirm(restarted, previewed)).toMatchObject({
          digest: created.manifest.payload.digest,
          state: "applied",
        });
        yield* restarted.release;
      }),
  );
});
