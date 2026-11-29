import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it as effectIt } from "@effect/vitest";
import {
  nodeApiConnectionDescriptorSchema,
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi, createNodeApiClient } from "@maiaos/sdk/node";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vitest";

import { nodeDatabaseInternals } from "../storage/database/index.js";
import { builtNodeHomeEnvironment } from "../testing/built-node-environment.js";

const PROFILES = ["built-isolation-alpha", "built-isolation-beta"] as const;
const EXACT_NODE = process.execPath;
const MAX_CAPTURE_BYTES = 64 * 1024;
const MAX_OBSERVABILITY_BYTES = 4 * 1024 * 1024;
const BUILT_NODE = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);

const platformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

type ProfileName = (typeof PROFILES)[number];
type Capture = {
  readonly byteLength: number;
  readonly overflowed: boolean;
  readonly text: string;
};

type ProfileFixture = {
  readonly connection: Awaited<ReturnType<typeof connectNodeApi>>;
  readonly credential: string;
  readonly credentialText: string;
  readonly descriptor: ReturnType<
    typeof nodeApiConnectionDescriptorSchema.parse
  >;
  readonly descriptorText: string;
  readonly handle: ChildProcessHandle;
  readonly location: ReturnType<typeof resolveCurrentLocalNodeProfileLocation>;
  readonly observabilityPath: string;
  readonly profile: ProfileName;
  readonly ready: NodeApiReadyRecord;
  readonly stderr: Fiber.Fiber<void, unknown>;
  readonly stderrCapture: () => Capture;
  readonly stdout: Fiber.Fiber<void, unknown>;
  readonly stdoutCapture: () => Capture;
};

const call = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    catch: (cause) =>
      new Error("Built profile-isolation SDK call failed.", { cause }),
    try: run,
  }).pipe(Effect.timeout("6 seconds"));

const captureStream = (
  stream: Stream.Stream<Uint8Array, unknown>,
  onText?: (text: string) => void,
) =>
  Effect.gen(function* () {
    let byteLength = 0;
    let overflowed = false;
    let text = "";
    const fiber = yield* stream.pipe(
      Stream.decodeText,
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          const bytes = Buffer.byteLength(chunk, "utf8");
          byteLength += bytes;
          if (byteLength <= MAX_CAPTURE_BYTES) text += chunk;
          else overflowed = true;
          onText?.(chunk);
        }),
      ),
      Effect.forkScoped,
    );
    return {
      fiber,
      snapshot: (): Capture => ({ byteLength, overflowed, text }),
    };
  });

/** How every built Node of these tests runs: a temporary home and nothing ambient. */
const builtNodeOptions = (root: string) =>
  ({
    cwd: root,
    detached: true,
    env: Object.fromEntries([
      ["HOME", root],
      ...Object.entries(builtNodeHomeEnvironment(`${root}/.maia`)),
      ["MAIA_TEST_MODE", "1"],
      ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
      ["PATH", `${dirname(EXACT_NODE)}:/usr/bin:/bin`],
      ["TMPDIR", root],
      ["USERPROFILE", root],
    ]),
    extendEnv: false,
    forceKillAfter: "1 second",
    killSignal: "SIGTERM",
    stdin: "ignore",
  }) as const;

const startProfile = (root: string, profile: ProfileName) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const location = resolveCurrentLocalNodeProfileLocation({
      profile,
      runtimeRootOverride: root,
    });
    const readiness = yield* Deferred.make<NodeApiReadyRecord, Error>();
    let pendingStdout = "";
    const handle = yield* ChildProcess.make(
      EXACT_NODE,
      [BUILT_NODE, "--desktop", "--profile", profile, "--json"],
      {
        ...builtNodeOptions(root),
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const stdout = yield* captureStream(handle.stdout, (chunk) => {
      pendingStdout += chunk;
      if (Buffer.byteLength(pendingStdout, "utf8") > MAX_CAPTURE_BYTES) {
        pendingStdout = "";
        Deferred.doneUnsafe(
          readiness,
          Effect.fail(
            new Error(`${profile} readiness output exceeded its cap.`),
          ),
        );
        return;
      }
      const lines = pendingStdout.split("\n");
      pendingStdout = lines.pop() ?? "";
      lines
        .filter((line) => line.includes('"maia.node-api.ready"'))
        .slice(0, 1)
        .forEach((line) => {
          Deferred.doneUnsafe(
            readiness,
            Effect.try({
              catch: () => new Error(`${profile} readiness was invalid.`),
              try: () => nodeApiReadyRecordSchema.parse(JSON.parse(line)),
            }),
          );
        });
    });
    const stderr = yield* captureStream(handle.stderr);
    const ready = yield* Deferred.await(readiness).pipe(
      Effect.raceFirst(
        handle.exitCode.pipe(
          Effect.flatMap((code) =>
            Effect.fail(
              new Error(
                `${profile} exited with ${String(code)} before readiness.`,
              ),
            ),
          ),
        ),
      ),
      Effect.timeout("8 seconds"),
    );
    const descriptorText = yield* filesystem.readFileString(
      location.connectionDescriptorPath,
    );
    const descriptor = nodeApiConnectionDescriptorSchema.parse(
      JSON.parse(descriptorText),
    );
    const credentialText = yield* filesystem.readFileString(
      location.credentialPath,
    );
    const credential = credentialText.trim();
    const connection = yield* call((signal) =>
      connectNodeApi({ profile, runtimeRootOverride: root, signal }),
    );
    return {
      connection,
      credential,
      credentialText,
      descriptor,
      descriptorText,
      handle,
      location,
      observabilityPath: join(location.runtimeDirectory, "events.ndjson"),
      profile,
      ready,
      stderr: stderr.fiber,
      stderrCapture: stderr.snapshot,
      stdout: stdout.fiber,
      stdoutCapture: stdout.snapshot,
    } satisfies ProfileFixture;
  });

const readLock = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const entries = yield* filesystem.readDirectory(fixture.location.lockPath);
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    if (entry === undefined) throw new Error("Profile lock owner is missing.");
    return yield* filesystem.readFileString(
      join(fixture.location.lockPath, entry),
    );
  });

const fileIdentity = (path: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const bytes = yield* filesystem.readFile(path);
    const metadata = yield* filesystem.stat(path);
    return {
      device: metadata.dev,
      digest: createHash("sha256").update(bytes).digest("hex"),
      inode: Option.getOrThrow(metadata.ino),
      size: metadata.size,
    };
  });

const verifyDatabase = (path: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new DatabaseSync(path, { readOnly: true })),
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

const readObservability = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const bytes = yield* filesystem.readFile(fixture.observabilityPath);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThan(MAX_OBSERVABILITY_BYTES);
    const text = Buffer.from(bytes).toString("utf8");
    expect(text.endsWith("\n")).toBe(true);
    const records = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      records.some(
        (record) =>
          record.recordType === "trace" &&
          record.name === "maia.node.runtime" &&
          record.outcome === "success",
      ),
    ).toBe(true);
    expect(text).toContain(fixture.profile);
    return { bytes, text };
  });

const awaitExit = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    expect(
      Number(yield* fixture.handle.exitCode.pipe(Effect.timeout("8 seconds"))),
    ).toBe(0);
    yield* Fiber.join(fixture.stdout);
    yield* Fiber.join(fixture.stderr);
    [fixture.stdoutCapture(), fixture.stderrCapture()].forEach((capture) => {
      expect(capture.overflowed).toBe(false);
      expect(capture.byteLength).toBeLessThanOrEqual(MAX_CAPTURE_BYTES);
    });
  });

const expectEphemeraRemoved = (fixture: ProfileFixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      [
        fixture.location.connectionDescriptorPath,
        fixture.location.controlEndpointAddress,
        fixture.location.credentialPath,
        fixture.location.endpointAddress,
        fixture.location.lockPath,
      ],
      (path) =>
        filesystem.exists(path).pipe(
          Effect.map((exists) => {
            expect(exists).toBe(false);
          }),
        ),
      { discard: true },
    );
  });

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
   * What `maia node start` and `maia node restart` rely on (UXF-11-r1): a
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
