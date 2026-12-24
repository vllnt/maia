import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it as effectIt } from "@effect/vitest";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Effect, FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { describe, expect } from "vitest";

import { nodeDatabaseInternals } from "../storage/database/index.js";
import { builtNodeReader } from "../testing/built-node-environment.js";
import {
  awaitExit,
  BUILT_NODE,
  builtNodeOptions,
  call,
  EXACT_NODE,
  expectEphemeraRemoved,
  fileIdentity,
  platformLayer,
  PROFILES,
  readLock,
  readObservability,
  startProfile,
} from "../testing/built-node-profile.js";

const verifyDatabase = (path: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new DatabaseSync(path, builtNodeReader)),
    (database) =>
      Effect.sync(() => {
        expect(database.prepare("PRAGMA quick_check").get()).toHaveProperty(
          "quick_check",
          "ok",
        );
        expect(database.prepare("PRAGMA user_version").get()).toHaveProperty(
          "user_version",
          nodeDatabaseInternals.latestSchemaVersion,
        );
      }),
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

const describeBuilt = process.platform === "win32" ? describe.skip : describe;
/** A hang guard: the test starts two built Nodes and takes 2.2–2.5 s idle. */
const BUILT_PROFILES_TEST_TIMEOUT_MS = 30_000;

describeBuilt("ordinary built Node profile isolation", () => {
  effectIt.live(
    "keeps two explicit profiles isolated while one shuts down",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(process.versions.node).toBe("24.22.1");
          const filesystem = yield* FileSystem.FileSystem;
          const root = yield* filesystem.makeTempDirectoryScoped({
            prefix: "m-bp-",
          });
          const artifact = yield* fileIdentity(BUILT_NODE);
          expect(artifact.digest).toMatch(/^[0-9a-f]{64}$/u);

          const [alpha, beta] = yield* Effect.all(
            [startProfile(root, PROFILES[0]), startProfile(root, PROFILES[1])],
            { concurrency: 2 },
          );
          expect(alpha.location.runtimeRoot).toBe(root);
          expect(beta.location.runtimeRoot).toBe(root);
          expect(alpha.location.runtimeDirectory).not.toBe(
            beta.location.runtimeDirectory,
          );
          expect(alpha.location.connectionDescriptorPath).not.toBe(
            beta.location.connectionDescriptorPath,
          );
          expect(alpha.location.credentialPath).not.toBe(
            beta.location.credentialPath,
          );
          expect(alpha.location.lockPath).not.toBe(beta.location.lockPath);
          expect(alpha.observabilityPath).not.toBe(beta.observabilityPath);
          expect(alpha.descriptor.endpoint.origin).not.toBe(
            beta.descriptor.endpoint.origin,
          );
          expect(alpha.credential === beta.credential).toBe(false);
          yield* Effect.forEach(
            [alpha, beta],
            (fixture) =>
              Effect.all(
                [
                  filesystem.exists(fixture.location.endpointAddress),
                  filesystem.exists(fixture.location.controlEndpointAddress),
                ],
                { concurrency: 2 },
              ).pipe(
                Effect.map((listeners) => {
                  expect(listeners).toEqual([false, false]);
                }),
              ),
            { concurrency: 2, discard: true },
          );

          [alpha, beta].forEach((fixture) => {
            expect(fixture.ready).toMatchObject({
              endpoint: fixture.descriptor.endpoint,
              instanceId: fixture.descriptor.instanceId,
              profile: fixture.profile,
            });
            expect(fixture.connection.descriptor).toEqual(fixture.descriptor);
            expect(fixture.connection.status).toMatchObject({
              instanceId: fixture.ready.instanceId,
              lifecycle: "ready",
              profile: fixture.profile,
            });
            expect(fixture.descriptor.endpoint.origin).toMatch(
              /^http:\/\/127\.0\.0\.1:\d+$/u,
            );
          });
          expect(alpha.ready.instanceId).not.toBe(beta.ready.instanceId);

          const [alphaLock, betaLock] = yield* Effect.all([
            readLock(alpha),
            readLock(beta),
          ]);
          expect(alphaLock).not.toBe(betaLock);
          const alphaDatabasePath = join(
            alpha.location.runtimeDirectory,
            "maia.sqlite",
          );
          const betaDatabasePath = join(
            beta.location.runtimeDirectory,
            "maia.sqlite",
          );
          expect(alphaDatabasePath).not.toBe(betaDatabasePath);
          const [alphaDatabase, betaDatabase, alphaTelemetry, betaTelemetry] =
            yield* Effect.all([
              fileIdentity(alphaDatabasePath),
              fileIdentity(betaDatabasePath),
              fileIdentity(alpha.observabilityPath),
              fileIdentity(beta.observabilityPath),
            ]);
          expect(alphaDatabase.device).toBe(betaDatabase.device);
          expect(alphaDatabase.inode).not.toBe(betaDatabase.inode);
          expect(alphaTelemetry.inode).not.toBe(betaTelemetry.inode);
          expect(alphaTelemetry.digest).not.toBe(betaTelemetry.digest);

          const foreignClient = createNodeApiClient({
            credential: beta.credential,
            endpoint: alpha.descriptor.endpoint,
          });
          const denied = yield* call((signal) =>
            foreignClient.status({
              messageId: "built_profile_foreign_credential",
              signal,
            }),
          ).pipe(Effect.flip);
          expect(denied).toMatchObject({
            cause: {
              code: "remote_error",
              remoteError: { code: "authentication_failed" },
            },
          });

          expect(
            yield* call((signal) =>
              alpha.connection.client.shutdown({
                messageId: "built_profile_alpha_shutdown",
                signal,
              }),
            ),
          ).toEqual({ accepted: true, method: "node.shutdown" });
          yield* awaitExit(alpha);
          yield* expectEphemeraRemoved(alpha);
          yield* verifyDatabase(alphaDatabasePath);
          const stoppedAlphaDatabase = yield* fileIdentity(alphaDatabasePath);
          const alphaObservability = yield* readObservability(alpha);

          expect(
            yield* filesystem.readFileString(
              beta.location.connectionDescriptorPath,
            ),
          ).toBe(beta.descriptorText);
          expect(
            (yield* filesystem.readFileString(beta.location.credentialPath)) ===
              beta.credentialText,
          ).toBe(true);
          expect(yield* readLock(beta)).toBe(betaLock);
          expect(
            yield* call((signal) =>
              beta.connection.client.status({
                messageId: "built_profile_beta_after_alpha_shutdown",
                signal,
              }),
            ),
          ).toMatchObject({
            instanceId: beta.ready.instanceId,
            lifecycle: "ready",
            profile: beta.profile,
          });
          expect(yield* fileIdentity(betaDatabasePath)).toMatchObject({
            device: betaDatabase.device,
            digest: betaDatabase.digest,
            inode: betaDatabase.inode,
            size: betaDatabase.size,
          });

          expect(
            yield* call((signal) =>
              beta.connection.client.shutdown({
                messageId: "built_profile_beta_shutdown",
                signal,
              }),
            ),
          ).toEqual({ accepted: true, method: "node.shutdown" });
          yield* awaitExit(beta);
          yield* expectEphemeraRemoved(beta);
          yield* verifyDatabase(betaDatabasePath);
          const betaObservability = yield* readObservability(beta);
          expect(alphaObservability.text).not.toContain(beta.profile);
          expect(betaObservability.text).not.toContain(alpha.profile);

          expect(yield* fileIdentity(alphaDatabasePath)).toMatchObject({
            device: stoppedAlphaDatabase.device,
            digest: stoppedAlphaDatabase.digest,
            inode: stoppedAlphaDatabase.inode,
            size: stoppedAlphaDatabase.size,
          });
          const publicText = [
            alpha.descriptorText,
            beta.descriptorText,
            alpha.stdoutCapture().text,
            alpha.stderrCapture().text,
            beta.stdoutCapture().text,
            beta.stderrCapture().text,
            alphaObservability.text,
            betaObservability.text,
          ];
          [alpha.credential, beta.credential].forEach((credential) => {
            expect(publicText.some((text) => text.includes(credential))).toBe(
              false,
            );
          });
        }),
      ).pipe(Effect.provide(platformLayer)),
    BUILT_PROFILES_TEST_TIMEOUT_MS,
  );

  /**
   * What `maia node start` relies on (UXF-11-r1): a
   * second start of a running profile exits and leaves the running Node
   * serving, and a start after a shutdown serves the same data again.
   */
  effectIt.live(
    "refuses a second Node for a running profile and starts again after a shutdown",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const filesystem = yield* FileSystem.FileSystem;
          const root = yield* filesystem.makeTempDirectoryScoped({
            prefix: "m-sr-",
          });
          const profile = PROFILES[0];
          const first = yield* startProfile(root, profile);

          const second = yield* ChildProcess.make(
            EXACT_NODE,
            [BUILT_NODE, "--desktop", "--profile", profile],
            { ...builtNodeOptions(root), stderr: "ignore", stdout: "ignore" },
          );
          const secondExit = yield* second.exitCode.pipe(
            Effect.timeout("8 seconds"),
          );
          expect(Number(secondExit)).not.toBe(0);
          expect(
            yield* call((signal) =>
              first.connection.client.status({
                messageId: "built_restart_status_after_second_start",
                signal,
              }),
            ),
          ).toMatchObject({
            instanceId: first.ready.instanceId,
            lifecycle: "ready",
          });

          expect(
            yield* call((signal) =>
              first.connection.client.shutdown({
                messageId: "built_restart_shutdown",
                signal,
              }),
            ),
          ).toEqual({ accepted: true, method: "node.shutdown" });
          yield* awaitExit(first);
          const databasePath = join(
            first.location.runtimeDirectory,
            "maia.sqlite",
          );
          yield* verifyDatabase(databasePath);

          const restarted = yield* startProfile(root, profile);
          expect(restarted.ready.instanceId).not.toBe(first.ready.instanceId);
          expect(restarted.connection.status).toMatchObject({
            instanceId: restarted.ready.instanceId,
            lifecycle: "ready",
            profile,
          });
          yield* verifyDatabase(databasePath);
          yield* call((signal) =>
            restarted.connection.client.shutdown({
              messageId: "built_restart_final_shutdown",
              signal,
            }),
          );
          yield* awaitExit(restarted);
        }),
      ).pipe(Effect.provide(platformLayer)),
    BUILT_PROFILES_TEST_TIMEOUT_MS,
  );
});
