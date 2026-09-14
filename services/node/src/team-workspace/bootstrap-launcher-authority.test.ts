import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { NodeFileSystem } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, Layer, Ref } from "effect";
import { describe, expect } from "vitest";

import { acquireProcessOwnedLock } from "../runtime/instance-lock.js";

import {
  bootstrapCommitMigrationSql,
  BootstrapCommitStore,
} from "./bootstrap-commit-store.js";
import {
  bootstrapLauncherAuthorityMetadataLayer,
  BootstrapLauncherNative,
} from "./bootstrap-launcher-authority.js";
import {
  BootstrapLauncherAuthority,
  BootstrapPreviewService,
} from "./bootstrap-preview.js";

const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-authority-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const profileRoot = join(root, "profile");
  yield* Effect.sync(() => {
    mkdirSync(profileRoot, { mode: 0o700 });
  });
  yield* Effect.acquireRelease(
    acquireProcessOwnedLock(join(profileRoot, "instance.lock"), {
      instanceId: "instance_test",
      pid: process.pid,
      startedAt: "1970-01-01T00:00:00.000Z",
    }),
    (lock) => lock.release.pipe(Effect.orDie),
  );
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(join(profileRoot, "state.sqlite"))),
    (db) =>
      Effect.sync(() => {
        db.close();
      }),
  );
  const store = BootstrapCommitStore.layer(database);
  const layer = (native = BootstrapLauncherNative.layer) =>
    bootstrapLauncherAuthorityMetadataLayer({
      nodeEpoch: "epoch_test",
      profileRoot,
    }).pipe(Layer.provide([native, NodeFileSystem.layer, store]));
  return { database, layer, profileRoot, store };
});
const rejected = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => {
      expect(error).toMatchObject({ code: "bootstrap_authority_unavailable" });
    }),
  );

describe.skipIf(process.platform === "win32")(
  "staged launcher metadata authority",
  () => {
    it.effect(
      "checks injected missing/changed UID and deterministic reservation post-check",
      () =>
        Effect.gen(function* () {
          const f = yield* fixture;
          yield* Effect.sync(() => {
            f.database.exec(bootstrapCommitMigrationSql);
          });
          const live = yield* BootstrapLauncherNative.pipe(
            Effect.provide(BootstrapLauncherNative.layer),
          );
          const changed = yield* Ref.make(false);
          const count = yield* Ref.make(0);
          const native = Layer.succeed(BootstrapLauncherNative, {
            ...live,
            metadata: (path) =>
              live.metadata(path).pipe(
                Effect.flatMap((metadata) =>
                  Ref.get(changed).pipe(
                    Effect.map((bad) => ({
                      ...metadata,
                      uid: bad ? metadata.uid + 1 : metadata.uid,
                    })),
                  ),
                ),
              ),
            randomId: Ref.updateAndGet(count, (n) => n + 1).pipe(
              Effect.map(String),
            ),
          });
          yield* Effect.gen(function* () {
            const authority = yield* BootstrapLauncherAuthority;
            expect(yield* authority.reserveIds).toEqual({
              clientId: "client_1",
              deviceId: "device_2",
              nodeId: "node_3",
              previewId: "preview_4",
              teamWorkspaceId: "team_workspace_5",
              userId: "user_6",
            });
            yield* Ref.set(changed, true);
            yield* rejected(authority.read);
          }).pipe(Effect.provide(f.layer(native)));
          yield* Ref.set(changed, false);
          const changingIds = Layer.succeed(BootstrapLauncherNative, {
            ...live,
            metadata: (path) =>
              live.metadata(path).pipe(
                Effect.flatMap((metadata) =>
                  Ref.get(changed).pipe(
                    Effect.map((bad) => ({
                      ...metadata,
                      uid: bad ? -1 : metadata.uid,
                    })),
                  ),
                ),
              ),
            randomId: Ref.set(changed, true).pipe(Effect.as("fixed")),
          });
          yield* Effect.gen(function* () {
            const authority = yield* BootstrapLauncherAuthority;
            yield* rejected(authority.reserveIds);
          }).pipe(Effect.provide(f.layer(changingIds)));
          const missing = Layer.succeed(BootstrapLauncherNative, {
            ...live,
            currentUid: Effect.succeed(-1),
          });
          yield* rejected(
            BootstrapLauncherAuthority.pipe(Effect.provide(f.layer(missing))),
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "reads real ownership and validates the full committed record",
      () =>
        Effect.gen(function* () {
          const f = yield* fixture;
          yield* Effect.sync(() => {
            f.database.exec(bootstrapCommitMigrationSql);
          });
          const authorityLayer = f.layer();
          yield* Effect.gen(function* () {
            const authority = yield* BootstrapLauncherAuthority;
            const service = yield* BootstrapPreviewService;
            const store = yield* BootstrapCommitStore;
            const initial = yield* authority.read;
            expect(initial.ownership).toBe("unowned");
            const intent = {
              commandId: "command_test",
              expectedBootstrapRevision: "0",
              ownerDisplayName: "Ada",
              schemaVersion: 1,
              workspaceName: "Team",
            } as const;
            const preview = yield* service.preview(intent);
            yield* store.commit({
              deviceExpiresAt: "2099-01-01T00:00:00.000Z",
              expectedNodeEpoch: initial.nodeEpoch,
              prepared: {
                intent: {
                  ...intent,
                  inputDigest: preview.inputDigest,
                  previewId: preview.previewId,
                },
                preview,
              },
              profileOwnerBinding: initial.profileOwnerBinding,
            });
            expect((yield* authority.read).ownership).toBe("owned");
            expect((yield* authority.read).nodeEpoch).toBe(initial.nodeEpoch);
            yield* Effect.sync(() => {
              f.database.exec(
                "UPDATE internal_bootstrap_aggregate SET snapshot_json = '{}'",
              );
            });
            expect((yield* authority.read).ownership).toBe("inconsistent");
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                authorityLayer,
                BootstrapPreviewService.layer.pipe(
                  Layer.provide(authorityLayer),
                ),
                f.store,
              ),
            ),
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "absent table is unavailable and missing singleton is inconsistent",
      () =>
        Effect.gen(function* () {
          const f = yield* fixture;
          yield* Effect.gen(function* () {
            const authority = yield* BootstrapLauncherAuthority;
            yield* rejected(authority.read);
            yield* Effect.sync(() => {
              f.database.exec(
                `${bootstrapCommitMigrationSql} DELETE FROM internal_bootstrap_aggregate;`,
              );
            });
            expect((yield* authority.read).ownership).toBe("inconsistent");
          }).pipe(Effect.provide(f.layer()));
        }).pipe(Effect.scoped),
    );

    (["permissions", "replacement", "symlink"] as const).forEach((mutation) => {
      it.effect(
        `rejects real directory ${mutation} on reads and reservation`,
        () =>
          Effect.gen(function* () {
            const f = yield* fixture;
            yield* Effect.sync(() => {
              f.database.exec(bootstrapCommitMigrationSql);
            });
            yield* Effect.gen(function* () {
              const authority = yield* BootstrapLauncherAuthority;
              yield* authority.read;
              yield* Effect.sync(() => {
                if (mutation === "permissions") chmodSync(f.profileRoot, 0o750);
                else {
                  renameSync(f.profileRoot, `${f.profileRoot}-old`);
                  if (mutation === "replacement")
                    mkdirSync(f.profileRoot, { mode: 0o700 });
                  else symlinkSync(`${f.profileRoot}-old`, f.profileRoot);
                }
              });
              yield* rejected(authority.read);
              yield* rejected(authority.reserveIds);
            }).pipe(Effect.provide(f.layer()));
          }).pipe(Effect.scoped),
      );
    });
  },
);
