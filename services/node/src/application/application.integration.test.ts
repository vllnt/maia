import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  nodeApiConnectionDescriptorSchema,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Deferred, Effect, Fiber, FileSystem, Metric } from "effect";
import { expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { nodeDatabaseInternals } from "../storage/database/index.js";

import { runDesktopNode } from "./run-desktop-node.js";

vi.setConfig({ testTimeout: 15_000 });

const PROFILES = ["profile-isolation-alpha", "profile-isolation-beta"] as const;
const MAX_CAPTURE_BYTES = 32 * 1024;
const MAX_OBSERVABILITY_BYTES = 4 * 1024 * 1024;

type Profile = (typeof PROFILES)[number];

type Output = {
  stderr: string;
  stdout: string;
};

const call = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    catch: (cause) =>
      new Error("Profile-isolation SDK call failed.", { cause }),
    try: run,
  });

const restoreEnvironment = (
  name: string,
  previous: string | undefined,
): void => {
  if (previous === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = previous;
};

const acquireTestEnvironment = Effect.acquireRelease(
  Effect.sync(() => {
    const previous = {
      fixture: process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE,
      mode: process.env.MAIA_NODE_TEST_MODE,
    };
    process.env.MAIA_NODE_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    return previous;
  }),
  (previous) =>
    Effect.sync(() => {
      restoreEnvironment("MAIA_NODE_TEST_MODE", previous.mode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previous.fixture,
      );
    }),
);

const inspect = (path: string) =>
  Effect.tryPromise({
    catch: (cause) => new Error(`Could not inspect ${path}.`, { cause }),
    try: () => lstat(path, { bigint: true }),
  });

const hash = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const awaitReadiness = (
  ready: Deferred.Deferred<true>,
  owner: Fiber.Fiber<void, NodeRuntimeError>,
) =>
  Deferred.await(ready).pipe(
    Effect.raceFirst(
      Fiber.join(owner).pipe(
        Effect.andThen(
          Effect.fail(new Error("Node ended before publishing readiness.")),
        ),
      ),
    ),
    Effect.timeout("8 seconds"),
  );

const startProfile = (root: string, profile: Profile) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const location = resolveCurrentLocalNodeProfileLocation({
      profile,
      runtimeRootOverride: root,
    });
    const output: Output = { stderr: "", stdout: "" };
    const readyWritten = yield* Deferred.make<true>();
    const capture = (channel: keyof Output, text: string): void => {
      if (
        Buffer.byteLength(output[channel]) + Buffer.byteLength(text) >
        MAX_CAPTURE_BYTES
      ) {
        throw new Error(`${profile} output exceeded its cap.`);
      }
      output[channel] += text;
      if (channel === "stdout" && output.stdout.includes("\n"))
        Deferred.doneUnsafe(readyWritten, Effect.succeed(true));
    };
    const owner = yield* Effect.acquireRelease(
      runDesktopNode({
        io: {
          stderr: (text) => {
            capture("stderr", text);
          },
          stdout: (text) => {
            capture("stdout", text);
          },
        },
        profile,
        runtimeRootOverride: root,
        version: "0.0.0-profile-isolation-test",
      }).pipe(Effect.forkScoped),
      Fiber.interrupt,
    );
    yield* awaitReadiness(readyWritten, owner);
    const readyLine = output.stdout
      .trim()
      .split("\n")
      .find((line) => line.includes('"maia.node-api.ready"'));
    if (readyLine === undefined)
      throw new Error(`${profile} readiness is missing.`);
    const ready = nodeApiReadyRecordSchema.parse(JSON.parse(readyLine));
    const descriptorText = yield* filesystem.readFileString(
      location.connectionDescriptorPath,
    );
    const descriptor = nodeApiConnectionDescriptorSchema.parse(
      JSON.parse(descriptorText),
    );
    const credentialText = yield* filesystem.readFileString(
      location.credentialPath,
    );
    const connection = yield* call((signal) =>
      connectNodeApi({ profile, runtimeRootOverride: root, signal }),
    );
    return {
      connection,
      credentialText,
      databasePath: join(location.runtimeDirectory, "maia.sqlite"),
      descriptor,
      descriptorText,
      location,
      observabilityPath: join(location.runtimeDirectory, "events.ndjson"),
      output,
      owner,
      profile,
      ready,
      token: credentialText.trim(),
    };
  });

type Fixture = Effect.Success<ReturnType<typeof startProfile>>;

const readLock = (fixture: Fixture) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const entries = yield* filesystem.readDirectory(fixture.location.lockPath);
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    if (entry === undefined) throw new Error("Lock owner is missing.");
    const ownerPath = join(fixture.location.lockPath, entry);
    const contents = yield* filesystem.readFileString(ownerPath);
    const owner = JSON.parse(contents) as Record<string, unknown>;
    return { contents, entries, entry, owner, ownerPath };
  });

const readFileSnapshot = (path: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const bytes = yield* filesystem.readFile(path);
    const metadata = yield* inspect(path);
    return {
      bytes,
      device: metadata.dev,
      digest: hash(bytes),
      inode: metadata.ino,
      size: metadata.size,
    };
  });

const verifyDatabase = (path: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const database = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(path, { readOnly: true })),
        (value) =>
          Effect.sync(() => {
            value.close();
          }),
      );
      yield* Effect.sync(() => {
        expect(database.prepare("PRAGMA quick_check").get()).toHaveProperty(
          "quick_check",
          "ok",
        );
        expect(database.prepare("PRAGMA user_version").get()).toHaveProperty(
          "user_version",
          nodeDatabaseInternals.latestSchemaVersion,
        );
      });
    }),
  );

const readObservability = (fixture: Fixture) =>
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
      records.every(
        (record) =>
          typeof record.recordType === "string" &&
          typeof record.timestamp === "string",
      ),
    ).toBe(true);
    return { bytes, digest: hash(bytes), records, text };
  });

const logRecord = (
  record: Record<string, unknown>,
  message: string,
): {
  readonly details?: Record<string, unknown>;
  readonly matches: boolean;
} => {
  if (record.recordType !== "log") return { matches: false };
  if (record.message === message) return { matches: true };
  if (!Array.isArray(record.message) || record.message[0] !== message)
    return { matches: false };
  const details = record.message[1];
  return {
    ...(typeof details === "object" && details !== null
      ? { details: details as Record<string, unknown> }
      : {}),
    matches: true,
  };
};

const expectFinalObservability = (
  fixture: Fixture,
  observability: Effect.Success<ReturnType<typeof readObservability>>,
): void => {
  const starting = observability.records
    .map((record) => logRecord(record, "maia.node.starting"))
    .find(
      (record) => record.matches && record.details?.profile === fixture.profile,
    );
  expect(starting).toBeDefined();
  expect(
    observability.records
      .map((record) => logRecord(record, "maia.node.starting"))
      .filter((record) => record.matches)
      .every((record) => record.details?.profile === fixture.profile),
  ).toBe(true);
  // The file sink drops a batch while three normal batches are pending, so this
  // real Node, on a loaded machine, may lose the log. It must then say so in the
  // file; strict delivery is in runtime/observability.test.ts.
  expect(
    observability.records.some(
      (record) =>
        logRecord(record, "maia.node.draining").matches ||
        logRecord(record, "maia.telemetry.file_queue_saturated").matches ||
        logRecord(record, "maia.telemetry.buffer_saturated").matches,
    ),
  ).toBe(true);
  expect(
    observability.records.some(
      (record) =>
        record.recordType === "trace" &&
        record.name === "maia.node.runtime" &&
        record.outcome === "success",
    ),
  ).toBe(true);
};

const expectPrivate = (
  metadata: Awaited<ReturnType<typeof lstat>>,
  mode: number,
) => {
  if (process.platform !== "win32")
    expect(Number(metadata.mode) & 0o777).toBe(mode);
  if (typeof process.getuid === "function")
    expect(metadata.uid).toBe(BigInt(process.getuid()));
};

it.skipIf(process.platform === "win32")(
  "isolates two concurrent explicit source profiles through orderly shutdown",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const filesystem = yield* FileSystem.FileSystem;
        const root = yield* filesystem.makeTempDirectoryScoped({
          prefix: "m-pi-",
        });
        yield* acquireTestEnvironment;
        const [alpha, beta] = yield* Effect.all(
          [startProfile(root, PROFILES[0]), startProfile(root, PROFILES[1])],
          { concurrency: 2 },
        );

        expect(alpha.location.connectionDescriptorPath).not.toBe(
          beta.location.connectionDescriptorPath,
        );
        expect(alpha.location.runtimeDirectory).not.toBe(
          beta.location.runtimeDirectory,
        );
        expect(alpha.ready.endpoint.origin).not.toBe(
          beta.ready.endpoint.origin,
        );
        expect(alpha.ready.instanceId === beta.ready.instanceId).toBe(false);
        [alpha, beta].forEach((fixture) => {
          expect(fixture.ready).toMatchObject({
            endpoint: fixture.descriptor.endpoint,
            instanceId: fixture.descriptor.instanceId,
            profile: fixture.profile,
          });
          expect(fixture.descriptor).toMatchObject({
            credentialPath: fixture.location.credentialPath,
            instanceId: fixture.ready.instanceId,
            profile: fixture.profile,
          });
          expect(fixture.connection.descriptor).toEqual(fixture.descriptor);
          expect(fixture.connection.status).toMatchObject({
            instanceId: fixture.ready.instanceId,
            lifecycle: "ready",
            profile: fixture.profile,
          });
          expect(fixture.ready.endpoint.origin).toMatch(
            /^http:\/\/127\.0\.0\.1:\d+$/u,
          );
          expect(join(fixture.location.runtimeDirectory, "maia.sqlite")).toBe(
            fixture.databasePath,
          );
          expect(join(fixture.location.runtimeDirectory, "events.ndjson")).toBe(
            fixture.observabilityPath,
          );
        });

        expect(alpha.location.credentialPath).not.toBe(
          beta.location.credentialPath,
        );
        expect(alpha.observabilityPath).not.toBe(beta.observabilityPath);
        expect(alpha.token === beta.token).toBe(false);
        yield* Effect.forEach(
          [alpha, beta],
          (fixture) =>
            Effect.gen(function* () {
              expectPrivate(
                yield* inspect(fixture.location.runtimeDirectory),
                0o700,
              );
              expectPrivate(
                yield* inspect(fixture.location.credentialPath),
                0o600,
              );
              expectPrivate(
                yield* inspect(fixture.location.connectionDescriptorPath),
                0o600,
              );
            }),
          { discard: true },
        );

        const [alphaLock, betaLock] = yield* Effect.all([
          readLock(alpha),
          readLock(beta),
        ]);
        expect(alpha.location.lockPath).not.toBe(beta.location.lockPath);
        expect(alphaLock.contents).not.toBe(betaLock.contents);
        yield* Effect.forEach(
          [
            [alpha, alphaLock],
            [beta, betaLock],
          ] as const,
          ([fixture, lock]) =>
            Effect.gen(function* () {
              expect(lock.owner).toMatchObject({
                instanceId: fixture.ready.instanceId,
                pid: process.pid,
              });
              expectPrivate(yield* inspect(fixture.location.lockPath), 0o700);
              expectPrivate(yield* inspect(lock.ownerPath), 0o600);
            }),
          { discard: true },
        );

        yield* Effect.forEach(
          [alpha, beta],
          (fixture) =>
            Effect.gen(function* () {
              expect(
                yield* call((signal) =>
                  fixture.connection.client.status({
                    messageId: `${fixture.profile}_status_before_shutdown`,
                    signal,
                  }),
                ),
              ).toMatchObject({
                instanceId: fixture.ready.instanceId,
                lifecycle: "ready",
                profile: fixture.profile,
              });
              expect(
                yield* call((signal) =>
                  fixture.connection.client.listProjects(
                    { afterCursor: "0", limit: 1 },
                    {
                      messageId: `${fixture.profile}_projects_before_shutdown`,
                      signal,
                    },
                  ),
                ),
              ).toEqual({ items: [], method: "project.list" });
            }),
          { concurrency: 2, discard: true },
        );

        const [alphaDatabaseBefore, betaDatabaseBefore] = yield* Effect.all([
          readFileSnapshot(alpha.databasePath),
          readFileSnapshot(beta.databasePath),
        ]);
        expect(alpha.databasePath).not.toBe(beta.databasePath);
        expect(alphaDatabaseBefore.device).toBe(betaDatabaseBefore.device);
        expect(alphaDatabaseBefore.inode).not.toBe(betaDatabaseBefore.inode);

        expect(
          yield* call((signal) =>
            alpha.connection.client.shutdown({
              messageId: "profile_isolation_alpha_shutdown",
              signal,
            }),
          ),
        ).toEqual({ accepted: true, method: "node.shutdown" });
        yield* Fiber.join(alpha.owner);

        yield* Effect.forEach(
          [
            alpha.location.connectionDescriptorPath,
            alpha.location.credentialPath,
            alpha.location.lockPath,
          ],
          (path) =>
            filesystem.exists(path).pipe(
              Effect.map((exists) => {
                expect(exists).toBe(false);
              }),
            ),
          { discard: true },
        );
        expect(
          yield* filesystem.readFileString(
            beta.location.connectionDescriptorPath,
          ),
        ).toBe(beta.descriptorText);
        expect(
          (yield* filesystem.readFileString(beta.location.credentialPath)) ===
            beta.credentialText,
        ).toBe(true);
        const betaLockAfterAlpha = yield* readLock(beta);
        expect(betaLockAfterAlpha.entries).toEqual(betaLock.entries);
        expect(betaLockAfterAlpha.contents).toBe(betaLock.contents);
        const alphaDatabaseStopped = yield* readFileSnapshot(
          alpha.databasePath,
        );
        expect(alphaDatabaseStopped.device).toBe(alphaDatabaseBefore.device);
        expect(alphaDatabaseStopped.inode).toBe(alphaDatabaseBefore.inode);
        yield* verifyDatabase(alpha.databasePath);
        const alphaObservabilityStopped = yield* readObservability(alpha);
        expectFinalObservability(alpha, alphaObservabilityStopped);

        expect(
          yield* call((signal) =>
            beta.connection.client.status({
              messageId: "profile_isolation_beta_status_after_alpha",
              signal,
            }),
          ),
        ).toMatchObject({
          instanceId: beta.ready.instanceId,
          lifecycle: "ready",
          profile: beta.profile,
        });
        expect(
          yield* call((signal) =>
            beta.connection.client.listProjects(
              { afterCursor: "0", limit: 1 },
              {
                messageId: "profile_isolation_beta_projects_after_alpha",
                signal,
              },
            ),
          ),
        ).toEqual({ items: [], method: "project.list" });
        const betaDatabaseAfterAlpha = yield* readFileSnapshot(
          beta.databasePath,
        );
        expect(betaDatabaseAfterAlpha).toMatchObject({
          device: betaDatabaseBefore.device,
          digest: betaDatabaseBefore.digest,
          inode: betaDatabaseBefore.inode,
          size: betaDatabaseBefore.size,
        });

        expect(
          yield* call((signal) =>
            beta.connection.client.shutdown({
              messageId: "profile_isolation_beta_shutdown",
              signal,
            }),
          ),
        ).toEqual({ accepted: true, method: "node.shutdown" });
        yield* Fiber.join(beta.owner);
        yield* Effect.forEach(
          [
            beta.location.connectionDescriptorPath,
            beta.location.credentialPath,
            beta.location.lockPath,
          ],
          (path) =>
            filesystem.exists(path).pipe(
              Effect.map((exists) => {
                expect(exists).toBe(false);
              }),
            ),
          { discard: true },
        );

        const alphaObservabilityFinal = yield* readObservability(alpha);
        expect(alphaObservabilityFinal.digest).toBe(
          alphaObservabilityStopped.digest,
        );
        expect(alphaObservabilityFinal.bytes).toEqual(
          alphaObservabilityStopped.bytes,
        );
        const alphaDatabaseFinal = yield* readFileSnapshot(alpha.databasePath);
        expect(alphaDatabaseFinal).toMatchObject({
          device: alphaDatabaseStopped.device,
          digest: alphaDatabaseStopped.digest,
          inode: alphaDatabaseStopped.inode,
          size: alphaDatabaseStopped.size,
        });
        const betaDatabaseStopped = yield* readFileSnapshot(beta.databasePath);
        expect(betaDatabaseStopped.device).toBe(betaDatabaseBefore.device);
        expect(betaDatabaseStopped.inode).toBe(betaDatabaseBefore.inode);
        yield* verifyDatabase(beta.databasePath);
        const betaObservability = yield* readObservability(beta);
        expectFinalObservability(beta, betaObservability);

        const publicOutput = [
          alpha.descriptorText,
          beta.descriptorText,
          alpha.output.stdout,
          alpha.output.stderr,
          beta.output.stdout,
          beta.output.stderr,
          alphaObservabilityFinal.text,
          betaObservability.text,
        ];
        [alpha.token, beta.token].forEach((token) => {
          expect(publicOutput.some((text) => text.includes(token))).toBe(false);
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeFileSystem.layer),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ),
);
