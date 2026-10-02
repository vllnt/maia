import { createHash } from "node:crypto";
import { dirname } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  NodeDatabase,
  type NodeDatabaseResource,
  type PersistedCommand,
} from "../storage/database/node-database.js";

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
  eventType: "project.updated",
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

const expectJournal = (
  database: NodeDatabaseResource,
  profile: string,
  count: number,
) =>
  Effect.gen(function* () {
    const events = yield* database.listEvents({ afterCursor: "0", limit: 4 });
    expect(events).toHaveLength(count);
    expect(
      events.map(({ payloadJson }) => JSON.parse(payloadJson) as unknown),
    ).toEqual(Array.from({ length: count }, () => ({ profile })));
    expect(yield* database.readEventJournalSnapshot([aggregate])).toEqual({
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
          yield* expectJournal(alpha.database, "alpha", 1);
          yield* expectJournal(beta.database, "beta", 1);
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
          yield* expectJournal(survivor.database, survivor.paths.profile, 2);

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
          yield* expectJournal(reopened.database, stoppedName, 1);
          const duplicate = yield* reopened.database.commit(
            markerCommand(stoppedName),
          );
          expect(duplicate).toEqual({
            ...(stoppedName === "alpha" ? first : second),
            duplicate: true,
          });
          yield* reopened.database.commit(markerCommand(stoppedName, 1n));
          yield* expectJournal(reopened.database, stoppedName, 2);
          yield* expectJournal(survivor.database, survivor.paths.profile, 2);
          yield* expectCredentialOwned(survivor);
          yield* Scope.close(reopened.scope, Exit.void);
          yield* Scope.close(survivor.scope, Exit.void);
          yield* expectReleased(reopened);
          yield* expectReleased(survivor);
        }).pipe(Effect.scoped, Effect.provide(testLayer)),
    );
  });
});
