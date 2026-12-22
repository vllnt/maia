import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, vi } from "vitest";

import { listAggregateEvents } from "../../events/index.js";
import {
  NodeDatabase,
  type PersistedCommand,
} from "../../storage/database/index.js";

import { InstanceLock } from "./instance-lock.js";
import { LocalCredential } from "./local-credential.js";
import { ProfilePaths } from "./profile-paths.js";

const recordedAt = "2026-09-05T00:00:00.000Z";
const aggregate = { aggregateId: "project_shared", aggregateType: "project" };
const testLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  ProfilePaths.layer,
  InstanceLock.layer,
  LocalCredential.layer,
  NodeDatabase.layer,
);

// Synthetic journal commits test storage isolation, not Project operations.
// Both profiles reuse IDs while storing distinct data.
const markerCommand = (
  profile: string,
  expectedRevision = 0n,
): PersistedCommand => ({
  ...aggregate,
  actorId: "actor_local_user",
  commandId: `command_marker_${String(expectedRevision)}`,
  eventPayloadJson: JSON.stringify({ profile }),
  eventType: "project.renamed",
  expectedRevision,
  method: "project.update",
  requestDigest: createHash("sha256")
    .update(`${profile}:${String(expectedRevision)}`)
    .digest("hex"),
  resultJson: JSON.stringify({ profile }),
  targetId: aggregate.aggregateId,
  targetType: aggregate.aggregateType,
});

const acquireResources = (root: string, profile: string, instanceId: string) =>
  Effect.gen(function* () {
    const profiles = yield* ProfilePaths;
    const locks = yield* InstanceLock;
    const credentials = yield* LocalCredential;
    const databases = yield* NodeDatabase;
    const paths = yield* profiles.resolve({
      profile,
      runtimeRootOverride: root,
    });
    yield* Effect.acquireRelease(
      locks.acquire(paths, {
        instanceId,
        pid: process.pid,
        startedAt: recordedAt,
      }),
      (resource) => resource.release,
    );
    const credential = yield* Effect.acquireRelease(
      credentials.acquire(paths),
      (resource) => resource.release,
    );
    const database = yield* Effect.acquireRelease(
      databases.acquire(paths),
      (resource) => resource.release.pipe(Effect.orDie),
    );
    return { credential, database, paths };
  });

const startProfile = (root: string, profile: string, instanceId: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer((exit) => Scope.close(scope, exit));
    const resources = yield* acquireResources(root, profile, instanceId).pipe(
      Scope.provide(scope),
    );
    return { ...resources, scope };
  });

type Profile = Effect.Success<ReturnType<typeof startProfile>>;

const expectCredentialOwned = (profile: Profile) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const stored = yield* filesystem.readFileString(
      profile.paths.credentialPath,
    );
    // Keep fixture bearer values out of assertion diagnostics.
    expect(stored.trim() === profile.credential.token).toBe(true);
  });

const expectReleased = (profile: Profile) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    expect(yield* filesystem.exists(profile.paths.lockPath)).toBe(false);
    expect(yield* filesystem.exists(profile.paths.credentialPath)).toBe(false);
    expect(yield* filesystem.exists(profile.paths.databasePath)).toBe(true);
  });

const expectJournal = (profile: Profile, name: string, count: number) =>
  Effect.gen(function* () {
    const reader = new DatabaseSync(profile.paths.databasePath, {
      readOnly: true,
    });
    const events = yield* Effect.sync(() =>
      listAggregateEvents(reader, {
        afterAggregateSequence: "0",
        ...aggregate,
        limit: 4,
      }),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          reader.close();
        }),
      ),
    );
    expect(events).toHaveLength(count);
    expect(
      events.map(({ payloadJson }) => JSON.parse(payloadJson) as unknown),
    ).toEqual(Array.from({ length: count }, () => ({ profile: name })));
    expect(
      yield* profile.database.readEventJournalSnapshot([aggregate]),
    ).toEqual({
      aggregates: [{ ...aggregate, revision: String(count) }],
      eventCursor: String(count),
      oldestAvailableEventCursor: "1",
    });
  });

const expectContenderRejected = (root: string, profile: string) =>
  Effect.gen(function* () {
    const outcome = yield* acquireResources(
      root,
      profile,
      "instance_contender",
    ).pipe(
      Effect.scoped,
      Effect.match({
        onFailure: (error) => error.code,
        onSuccess: () => "acquired",
      }),
    );
    expect(outcome).toBe("already_running");
  });

describe("same-root profile resource isolation", () => {
  (["alpha", "beta"] as const).forEach((stoppedName) => {
    effectIt.effect(
      `releases and reacquires ${stoppedName} without touching the other owner`,
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(recordedAt));
          const filesystem = yield* FileSystem.FileSystem;
          const root = yield* filesystem.makeTempDirectoryScoped({
            prefix: "m-pr-",
          });
          const [alpha, beta] = yield* Effect.all(
            [
              startProfile(root, "alpha", "instance_alpha"),
              startProfile(root, "beta", "instance_beta"),
            ],
            { concurrency: 2 },
          );
          yield* Effect.forEach([alpha, beta], (profile) =>
            Effect.gen(function* () {
              expect(dirname(profile.paths.runtimeDirectory)).toBe(root);
              expect(profile.paths.stateDirectory).toBe(
                profile.paths.runtimeDirectory,
              );
              yield* expectCredentialOwned(profile);
            }),
          );
          expect(alpha.paths.runtimeDirectory).not.toBe(
            beta.paths.runtimeDirectory,
          );
          expect(alpha.credential.token === beta.credential.token).toBe(false);
          const first = yield* alpha.database.commit(markerCommand("alpha"));
          const second = yield* beta.database.commit(markerCommand("beta"));
          [first, second].forEach((receipt) => {
            expect(receipt).toMatchObject({
              aggregateRevision: "1",
              createdAt: recordedAt,
              duplicate: false,
              eventCursor: "1",
            });
          });
          yield* expectJournal(alpha, "alpha", 1);
          yield* expectJournal(beta, "beta", 1);
          yield* expectContenderRejected(root, "alpha");
          yield* expectContenderRejected(root, "beta");
          const stopped = stoppedName === "alpha" ? alpha : beta;
          const survivor = stoppedName === "alpha" ? beta : alpha;
          const ownerEntries = yield* filesystem.readDirectory(
            survivor.paths.lockPath,
          );
          yield* Scope.close(stopped.scope, Exit.void);
          yield* expectReleased(stopped);
          yield* expectCredentialOwned(survivor);
          expect(
            yield* filesystem.readDirectory(survivor.paths.lockPath),
          ).toEqual(ownerEntries);
          yield* expectContenderRejected(root, survivor.paths.profile);
          yield* survivor.database.commit(
            markerCommand(survivor.paths.profile, 1n),
          );
          yield* expectJournal(survivor, survivor.paths.profile, 2);

          const reopened = yield* startProfile(
            root,
            stoppedName,
            "instance_reopened",
          );
          expect(reopened.paths).toEqual(stopped.paths);
          expect(reopened.credential.token === stopped.credential.token).toBe(
            false,
          );
          yield* expectCredentialOwned(reopened);
          yield* expectJournal(reopened, stoppedName, 1);
          const duplicate = yield* reopened.database.commit(
            markerCommand(stoppedName),
          );
          expect(duplicate).toEqual({
            ...(stoppedName === "alpha" ? first : second),
            duplicate: true,
          });
          yield* reopened.database.commit(markerCommand(stoppedName, 1n));
          yield* expectJournal(reopened, stoppedName, 2);
          yield* expectJournal(survivor, survivor.paths.profile, 2);
          yield* expectCredentialOwned(survivor);
          yield* Scope.close(reopened.scope, Exit.void);
          yield* Scope.close(survivor.scope, Exit.void);
          yield* expectReleased(reopened);
          yield* expectReleased(survivor);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
  });
});

const stubDefaultStateRoot = (home: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      vi.stubEnv("HOME", home);
      vi.stubEnv("TMPDIR", home);
      vi.stubEnv("XDG_STATE_HOME", "");
      vi.stubEnv("XDG_RUNTIME_DIR", "");
    }),
    () =>
      Effect.sync(() => {
        vi.unstubAllEnvs();
      }),
  );

describe("ProfilePaths.locateDatabase", () => {
  effectIt.effect(
    "names the database resolve uses under a runtime root override, creating nothing",
    () =>
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const profiles = yield* ProfilePaths;
        const root = yield* filesystem.makeTempDirectoryScoped({
          prefix: "m-pl-",
        });
        const input = { profile: "work", runtimeRootOverride: root };

        const located = yield* profiles.locateDatabase(input);

        expect(yield* filesystem.readDirectory(root)).toEqual([]);
        expect(located).toBe((yield* profiles.resolve(input)).databasePath);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  effectIt.effect(
    "names the database resolve uses under the default state root, creating nothing",
    () =>
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const profiles = yield* ProfilePaths;
        const home = yield* filesystem.makeTempDirectoryScoped({
          prefix: "m-ph-",
        });
        yield* stubDefaultStateRoot(home);

        const located = yield* profiles.locateDatabase({ profile: "work" });

        expect(yield* filesystem.readDirectory(home)).toEqual([]);
        const resolved = yield* profiles.resolve({ profile: "work" });
        expect(located).toBe(resolved.databasePath);
        expect(located.startsWith(home)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  effectIt.effect("gives each profile its own database", () =>
    Effect.gen(function* () {
      const filesystem = yield* FileSystem.FileSystem;
      const profiles = yield* ProfilePaths;
      const root = yield* filesystem.makeTempDirectoryScoped({
        prefix: "m-pl-",
      });

      const work = yield* profiles.locateDatabase({
        profile: "work",
        runtimeRootOverride: root,
      });
      const personal = yield* profiles.locateDatabase({
        profile: "personal",
        runtimeRootOverride: root,
      });

      expect(work).not.toBe(personal);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  effectIt.effect("rejects an invalid profile as path_invalid", () =>
    Effect.gen(function* () {
      const filesystem = yield* FileSystem.FileSystem;
      const profiles = yield* ProfilePaths;
      const root = yield* filesystem.makeTempDirectoryScoped({
        prefix: "m-pl-",
      });

      const error = yield* Effect.flip(
        profiles.locateDatabase({
          profile: "bad/profile",
          runtimeRootOverride: root,
        }),
      );

      expect(error.code).toBe("path_invalid");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  effectIt.effect.skipIf(process.platform === "win32")(
    "refuses a runtime root too long for a Unix socket, naming runtime.root and creating nothing",
    () =>
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const profiles = yield* ProfilePaths;
        const base = yield* filesystem.makeTempDirectoryScoped({
          prefix: "m-pl-",
        });
        const root = `${base}/${"r".repeat(90)}`;

        const error = yield* Effect.flip(
          profiles.resolve({ profile: "work", runtimeRootOverride: root }),
        );

        expect(error.code).toBe("path_invalid");
        expect(error.message).toContain("runtime.root");
        expect(yield* filesystem.readDirectory(base)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
