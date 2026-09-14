import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";

import { NodeFileSystem } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { acquireProcessOwnedLock } from "../runtime/instance-lock.js";

import {
  bootstrapCommitMigrationSql,
  BootstrapCommitStore,
} from "./bootstrap-commit-store.js";
import {
  BootstrapConfirmationReader,
  makeNodeBootstrapConfirmationStream,
} from "./bootstrap-confirmation-reader.js";
import {
  bootstrapLauncherAuthorityMetadataLayer,
  BootstrapLauncherNative,
} from "./bootstrap-launcher-authority.js";
import {
  BootstrapLauncherAuthority,
  type BootstrapLauncherContext,
  BootstrapPreviewError,
  BootstrapPreviewService,
} from "./bootstrap-preview.js";

const intent = {
  commandId: "command_01",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: 1,
  workspaceName: "Team",
} as const;
const metadata = {
  instanceId: "instance_bootstrap",
  pid: process.pid,
  startedAt: "1970-01-01T00:00:00.000Z",
};

// Integration composition: the parent owns the lock; this child owns the readable.
// Readable.from supplies bytes/EOF, not inherited TTY/FD3 provenance.
const apply =
  (request: unknown, captured: BootstrapLauncherContext, readable: Readable) =>
  (handoff: Effect.Effect<void>) =>
    Effect.gen(function* () {
      const authority = yield* BootstrapLauncherAuthority;
      const preview = yield* BootstrapPreviewService;
      const store = yield* BootstrapCommitStore;
      const prepared = yield* preview.consume(request);
      yield* handoff;
      const current = yield* authority.read;
      if (
        current.ownership !== "unowned" ||
        captured.ownership !== "unowned" ||
        current.nodeEpoch !== captured.nodeEpoch ||
        current.profileOwnerBinding !== captured.profileOwnerBinding
      )
        return yield* Effect.fail(
          new BootstrapPreviewError("bootstrap_binding_mismatch"),
        );
      return yield* store.commit({
        // Explicit test policy, not a product lifetime default.
        deviceExpiresAt: "1970-01-02T00:00:00.000Z",
        expectedNodeEpoch: current.nodeEpoch,
        prepared,
        profileOwnerBinding: current.profileOwnerBinding,
      });
    }).pipe(
      Effect.provide(
        BootstrapConfirmationReader.layer(
          makeNodeBootstrapConfirmationStream(readable),
        ),
      ),
    );

const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() =>
      mkdtempSync(join(tmpdir(), "maia-bootstrap-composition-")),
    ),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const profileRoot = join(root, "profile");
  yield* Effect.sync(() => {
    mkdirSync(profileRoot, { mode: 0o700 });
  });
  const lockPath = join(profileRoot, "instance.lock");
  yield* Effect.acquireRelease(
    acquireProcessOwnedLock(lockPath, metadata),
    (lock) => lock.release.pipe(Effect.orDie),
  );
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const db = new DatabaseSync(join(profileRoot, "bootstrap.sqlite"));
      db.exec(`BEGIN IMMEDIATE; ${bootstrapCommitMigrationSql} COMMIT;`);
      return db;
    }),
    (db) =>
      Effect.sync(() => {
        db.close();
      }),
  );
  const store = BootstrapCommitStore.layer(database);
  const authority = bootstrapLauncherAuthorityMetadataLayer({
    nodeEpoch: "epoch_01",
    profileRoot,
  }).pipe(
    Layer.provide([BootstrapLauncherNative.layer, NodeFileSystem.layer, store]),
  );
  return {
    authority,
    database,
    layer: Layer.mergeAll(
      authority,
      BootstrapPreviewService.layer.pipe(Layer.provide(authority)),
      store,
    ),
    lockPath,
    profileRoot,
  };
});

const cases = [
  ["success", undefined],
  ["wrong approval", "bootstrap_binding_mismatch"],
  ["non-strict frame", "bootstrap_channel_invalid"],
  ["expired", "bootstrap_preview_expired"],
  ["permissions", "bootstrap_authority_unavailable"],
  ["replacement", "bootstrap_authority_unavailable"],
  ["handoff permissions", "bootstrap_authority_unavailable"],
  ["database failure", "storage_failed"],
] as const;

describe.skipIf(
  process.platform === "win32" || typeof process.getuid !== "function",
)(
  "staged bootstrap composition with native metadata under the existing process lock",
  () => {
    cases.forEach(([scenario, code]) => {
      it.effect(scenario, () =>
        Effect.gen(function* () {
          const root = yield* Effect.scoped(
            Effect.gen(function* () {
              const f = yield* fixture;
              yield* Effect.gen(function* () {
                const authority = yield* BootstrapLauncherAuthority;
                const store = yield* BootstrapCommitStore;
                const captured = yield* authority.read;
                expect(captured).toMatchObject({
                  nodeEpoch: "epoch_01",
                  ownership: "unowned",
                });
                const service = yield* BootstrapPreviewService;
                const p = yield* service.preview(intent);
                expect(p.nodeId).toMatch(/^node_[a-f0-9]{32}$/u);
                expect(p.previewId).toMatch(/^preview_[a-f0-9]{32}$/u);
                const request = {
                  ...intent,
                  inputDigest: p.inputDigest,
                  previewId: p.previewId,
                };
                const frame = {
                  commandId: p.commandId,
                  inputDigest: p.inputDigest,
                  kind: "team-workspace.bootstrap.confirmation",
                  nodeEpoch: p.nodeEpoch,
                  previewId:
                    scenario === "wrong approval"
                      ? "wrong_preview"
                      : p.previewId,
                  schemaVersion: 1,
                  ...(scenario === "non-strict frame" ? { extra: true } : {}),
                };
                if (scenario === "expired")
                  yield* TestClock.adjust("2 minutes");
                // Restore metadata before the parent lock finalizer runs, even on assertion failure.
                yield* Effect.acquireRelease(
                  Effect.sync(() => {
                    if (scenario === "permissions")
                      chmodSync(f.profileRoot, 0o750);
                    if (scenario === "replacement") {
                      renameSync(f.profileRoot, `${f.profileRoot}-old`);
                      mkdirSync(f.profileRoot, { mode: 0o700 });
                    }
                  }),
                  () =>
                    Effect.sync(() => {
                      if (
                        scenario === "permissions" ||
                        scenario === "handoff permissions"
                      )
                        chmodSync(f.profileRoot, 0o700);
                      if (scenario === "replacement") {
                        rmSync(f.profileRoot, { recursive: true });
                        renameSync(`${f.profileRoot}-old`, f.profileRoot);
                      }
                    }),
                );
                if (scenario === "database failure")
                  yield* Effect.sync(() => {
                    f.database
                      .exec(`CREATE TRIGGER reject_bootstrap AFTER UPDATE ON internal_bootstrap_aggregate
                BEGIN SELECT RAISE(ABORT, 'injected'); END;`);
                  });
                const readable = yield* Effect.sync(() =>
                  Readable.from([Buffer.from(JSON.stringify(frame))]),
                );
                const outcome = yield* apply(
                  request,
                  captured,
                  readable,
                )(
                  scenario === "handoff permissions"
                    ? Effect.sync(() => {
                        chmodSync(f.profileRoot, 0o750);
                      })
                    : Effect.void,
                ).pipe(
                  Effect.match({
                    onFailure: (error) => error.code,
                    onSuccess: (result) => result,
                  }),
                );
                expect(readable.closed).toBe(true);
                // Renaming the parent moves the owned lock, it does not release it.
                const heldLockPath =
                  scenario === "replacement"
                    ? join(`${f.profileRoot}-old`, "instance.lock")
                    : f.lockPath;
                const contender = yield* Effect.scoped(
                  Effect.acquireRelease(
                    acquireProcessOwnedLock(heldLockPath, {
                      ...metadata,
                      instanceId: "contender",
                    }),
                    (lock) => lock.release.pipe(Effect.orDie),
                  ),
                ).pipe(Effect.flip);
                expect(contender.code).toBe("already_running");
                const row = yield* Effect.sync(() =>
                  f.database
                    .prepare(
                      "SELECT revision, snapshot_json FROM internal_bootstrap_aggregate",
                    )
                    .get(),
                );
                expect(row?.revision).toBe(code === undefined ? 1 : 0);
                if (code === undefined) {
                  expect(outcome).toMatchObject({
                    delivery: "new",
                    record: {
                      bootstrapRevision: "1",
                      kind: "internal-bootstrap-commit",
                    },
                  });
                  expect(yield* store.readOwnership).toBe("owned");
                  expect(yield* authority.read).toEqual({
                    ...captured,
                    ownership: "owned",
                  });
                  // Fresh service/authority after commit must not offer another first-owner preview.
                  expect(
                    yield* Effect.gen(function* () {
                      const fresh = yield* BootstrapPreviewService;
                      return yield* fresh.preview(intent);
                    }).pipe(
                      Effect.provide(
                        BootstrapPreviewService.layer.pipe(
                          Layer.provide(f.authority),
                        ),
                      ),
                      Effect.flip,
                    ),
                  ).toMatchObject({ code: "bootstrap_already_completed" });
                } else {
                  expect(outcome).toBe(code);
                  expect(row?.snapshot_json).toBeNull();
                  expect(yield* store.readOwnership).toBe("unowned");
                  yield* Effect.sync(() => {
                    f.database.exec("BEGIN IMMEDIATE; ROLLBACK;");
                  });
                }
              }).pipe(Effect.provide(f.layer));
              return f.profileRoot;
            }),
          );
          expect(yield* Effect.sync(() => existsSync(root))).toBe(false);
        }),
      );
    });
  },
);
