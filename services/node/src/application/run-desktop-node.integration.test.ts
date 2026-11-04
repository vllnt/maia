import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  nodeApiConnectionDescriptorSchema,
  type NodeApiObservationFrame,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import {
  connectNodeApi,
  createNodeApiClient,
  subscribeNodeApiObservations,
} from "@maiaos/sdk/node";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Metric,
  Stream,
} from "effect";
import { describe, expect, it } from "vitest";

import { nodeDatabaseInternals } from "../storage/database/index.js";
import { commitCommand } from "../storage/journal/index.js";

import { runDesktopNode } from "./run-desktop-node.js";

// Exercise the existing source composition without enabling a process fixture.
// Desktop TCP migration and process exit remain unqualified.
const call = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    catch: (cause) => new Error("Cleanup fixture SDK call failed.", { cause }),
    try: run,
  });

const startFixture = (root: string) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    const output = { stderr: "", stdout: "" };
    const readyWritten = yield* Deferred.make<true>();
    const capture = (channel: "stderr" | "stdout", text: string): void => {
      if (
        Buffer.byteLength(output[channel]) + Buffer.byteLength(text) >
        32 * 1024
      )
        throw new Error("Cleanup fixture output exceeded its cap.");
      output[channel] += text;
      if (channel === "stdout" && output.stdout.includes("\n"))
        Deferred.doneUnsafe(readyWritten, Effect.succeed(true));
    };
    const options = {
      io: {
        stderr: (text: string) => {
          capture("stderr", text);
        },
        stdout: (text: string) => {
          capture("stdout", text);
        },
      },
      profile: "default",
      runtimeRootOverride: root,
      version: "0.0.0-cleanup-test",
    };
    const owner = yield* Effect.acquireRelease(
      runDesktopNode(options).pipe(Effect.forkChild),
      Fiber.interrupt,
    );
    yield* Deferred.await(readyWritten).pipe(
      Effect.raceFirst(
        Fiber.join(owner).pipe(
          Effect.andThen(
            Effect.fail(new Error("Node ended before readiness.")),
          ),
        ),
      ),
    );
    const ready = nodeApiReadyRecordSchema.parse(
      JSON.parse(output.stdout.trim()),
    );
    const connection = yield* call((signal) =>
      connectNodeApi({ runtimeRootOverride: root, signal }),
    );
    expect(connection.status).toMatchObject({
      instanceId: ready.instanceId,
      lifecycle: "ready",
      processResources: {
        activeTrees: 0,
        capability: { mode: "unavailable" },
        supervision: { trackedTrees: 0, watcherFibers: 0 },
      },
    });
    const lockEntries = yield* filesystem.readDirectory(location.lockPath);
    expect(lockEntries).toHaveLength(1);
    const ownerEntry = lockEntries[0];
    if (ownerEntry === undefined) throw new Error("Missing lock owner.");
    const lockOwner = yield* filesystem.readFileString(
      join(location.lockPath, ownerEntry),
    );
    expect(JSON.parse(lockOwner)).toMatchObject({
      instanceId: ready.instanceId,
      pid: process.pid,
    });
    return {
      connection,
      filesystem,
      location,
      lockEntries,
      lockOwner,
      options,
      output,
      owner,
      ownerEntry,
      ready,
    };
  });

const acquireFixture = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({ prefix: "m-cl-" });
  return yield* startFixture(root);
});

const expectDatabaseReadable = (path: string) =>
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

const expectTransportClosed = (origin: string, operationPath: string) =>
  Effect.gen(function* () {
    const unavailable = yield* Effect.tryPromise({
      catch: (cause) => cause,
      try: (signal) => fetch(`${origin}${operationPath}`, { signal }),
    }).pipe(Effect.result);
    expect(unavailable._tag).toBe("Failure");
  });

const readTelemetry = (fixture: Effect.Success<typeof acquireFixture>) =>
  Effect.gen(function* () {
    const path = join(fixture.location.runtimeDirectory, "events.ndjson");
    expect(Number((yield* fixture.filesystem.stat(path)).size)).toBeLessThan(
      4 * 1024 * 1024,
    );
    return yield* fixture.filesystem.readFileString(path);
  });

const injectDiscoveryFailure = (
  fixture: Effect.Success<typeof acquireFixture>,
  kind: "credential" | "descriptor",
) =>
  Effect.gen(function* () {
    const { filesystem, location } = fixture;
    if (kind === "credential") {
      const marker = join(location.credentialPath, "marker.txt");
      const content = "Nonsensitive credential-path fixture marker.\n";
      yield* filesystem.remove(location.credentialPath);
      yield* filesystem.makeDirectory(location.credentialPath);
      yield* filesystem.writeFileString(marker, content, {
        flag: "wx",
        mode: 0o600,
      });
      return { content, path: marker };
    }
    const path = location.connectionDescriptorPath;
    const descriptor = nodeApiConnectionDescriptorSchema.parse(
      JSON.parse(yield* filesystem.readFileString(path)),
    );
    const content = `${JSON.stringify({ ...descriptor, instanceId: "instance_cleanup_replacement" })}\n`;
    const replacement = `${path}.replacement`;
    yield* filesystem.writeFileString(replacement, content, {
      flag: "wx",
      mode: 0o600,
    });
    yield* filesystem.rename(replacement, path);
    return { content, path };
  });

type Snapshot = Extract<NodeApiObservationFrame, { readonly kind: "snapshot" }>;

const readObservation = (
  fixture: Effect.Success<typeof acquireFixture>,
  credential: string,
  options: { readonly afterCursor?: string; readonly count?: number } = {},
) =>
  Effect.gen(function* () {
    const { afterCursor, count } = options;
    const closed = yield* Deferred.make<{
      readonly code: number;
      readonly reason: string;
    }>();
    const frames = yield* Stream.fromAsyncIterable(
      subscribeNodeApiObservations({
        credential,
        endpoint: fixture.ready.endpoint,
        subscribe: {
          kind: "subscribe",
          messageId:
            afterCursor === undefined
              ? "source_restart_snapshot"
              : "source_restart_resume",
          operationId: "observe.events",
          parameters: {
            ...(afterCursor === undefined ? {} : { afterCursor }),
            maxBatchRecords: 1,
            scopes: [
              {
                aggregateId: "session_restart_probe",
                aggregateType: "session",
                kind: "aggregate",
              },
            ],
          },
          protocolVersion: MAIA_PROTOCOL_VERSION,
          schemaVersion: NODE_API_SCHEMA_VERSION,
        },
        webSocketFactory: (url, protocols) => {
          const socket = new WebSocket(url, [...protocols]);
          socket.addEventListener(
            "close",
            (event) => {
              Deferred.doneUnsafe(
                closed,
                Effect.succeed({ code: event.code, reason: event.reason }),
              );
            },
            { once: true },
          );
          return socket;
        },
      }),
      (error) => error,
    ).pipe(
      // Old-cursor probes allow a second frame so unexpected recovery data fails the test.
      Stream.take(count ?? (afterCursor === undefined ? 1 : 2)),
      Stream.runCollect,
    );
    return { close: yield* Deferred.await(closed), frames };
  });

const emptySnapshotPosition = { eventCursor: "1", revision: "0" } as const;

const readSnapshot = (
  fixture: Effect.Success<typeof acquireFixture>,
  credential: string,
  position: {
    readonly eventCursor: string;
    readonly revision: string;
  } = emptySnapshotPosition,
) =>
  Effect.gen(function* () {
    const { frames } = yield* readObservation(fixture, credential);
    expect(frames).toHaveLength(1);
    const frame = frames[0];
    if (frame?.kind !== "snapshot")
      throw new Error("Expected source observation snapshot.");
    expect(frame).toMatchObject({
      checkpoint: {
        eventCursor: position.eventCursor,
        instanceId: fixture.ready.instanceId,
      },
      correlationId: "source_restart_snapshot",
      data: {
        aggregates: [
          {
            aggregateId: "session_restart_probe",
            aggregateType: "session",
            revision: position.revision,
          },
        ],
      },
      sequence: "0",
      terminal: false,
    });
    return frame;
  });

const expectCursorRestart = (
  fixture: Effect.Success<typeof acquireFixture>,
  credential: string,
  previous: Snapshot,
) =>
  Effect.gen(function* () {
    const result = yield* readObservation(fixture, credential, {
      afterCursor: previous.checkpoint.cursor,
    });
    expect(result.close).toEqual({
      code: NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
      reason: "cursor_invalid",
    });
    expect(result.frames).toHaveLength(1);
    const reset = result.frames[0];
    expect(reset).toMatchObject({
      correlationId: "source_restart_resume",
      data: {
        current: {
          instanceId: fixture.ready.instanceId,
          policyRevision: previous.checkpoint.policyRevision,
          principalId: previous.checkpoint.principalId,
          scopeDigest: previous.checkpoint.scopeDigest,
        },
        reason: "cursor_invalid",
        recovery: "reauthenticate-and-resnapshot",
      },
      kind: "reset",
      operationId: "observe.events",
      sequence: "0",
      terminal: true,
    });
    expect(reset).not.toHaveProperty("checkpoint");
    expect(reset?.streamId).not.toBe(previous.streamId);
    const revision = previous.data.aggregates[0]?.revision;
    if (revision === undefined)
      throw new Error("Missing prior snapshot aggregate.");
    const current = yield* readSnapshot(fixture, credential, {
      // The stop and the new start each journal one lifecycle event.
      eventCursor: String(BigInt(previous.checkpoint.eventCursor) + 2n),
      revision,
    });
    expect(current.data).toEqual(previous.data);
    expect(current.checkpoint.cursor).not.toBe(previous.checkpoint.cursor);
    expect(current.streamId).not.toBe(previous.streamId);
    expect(current.streamId).not.toBe(reset?.streamId);
    return current;
  });

// Seed synthetic metadata through the real journal, not a product Session command.
const appendFixtureEvent = (
  fixture: Effect.Success<typeof acquireFixture>,
  revision: number,
) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new DatabaseSync(
            join(fixture.location.runtimeDirectory, "maia.sqlite"),
          ),
      ),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    return yield* Effect.sync(() => {
      const commandId = `command_restart_fixture_${String(revision)}`;
      return commitCommand(
        database,
        {
          actorId: "actor_restart_fixture",
          aggregateId: "session_restart_probe",
          aggregateType: "session",
          commandId,
          eventPayloadJson: '{"private":"private_restart_fixture"}',
          eventType: "session.renamed",
          expectedRevision: BigInt(revision - 1),
          method: "fixture.update",
          requestDigest: createHash("sha256").update(commandId).digest("hex"),
          resultJson: "{}",
          targetId: "session_restart_probe",
          targetType: "session",
        },
        "2026-09-05T00:00:00.000Z",
      );
    });
  }).pipe(Effect.scoped);

it
  .skipIf(process.platform === "win32")
  .each(["shutdown", "interruption"] as const)(
  "preserves committed observation metadata across source %s and replays from a fresh checkpoint",
  (stop) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const previous = yield* acquireFixture;
        const priorCredential = (yield* previous.filesystem.readFileString(
          previous.location.credentialPath,
        )).trim();
        expect(yield* appendFixtureEvent(previous, 1)).toMatchObject({
          aggregateRevision: "1",
          duplicate: false,
          eventCursor: "2",
        });
        const snapshot = yield* readSnapshot(previous, priorCredential, {
          eventCursor: "2",
          revision: "1",
        });
        if (stop === "shutdown") {
          expect(
            yield* call((signal) =>
              previous.connection.client.shutdown({
                messageId: "persisted_observation_stop",
                signal,
              }),
            ),
          ).toEqual({ accepted: true, method: "node.shutdown" });
          yield* Fiber.join(previous.owner);
        } else yield* Fiber.interrupt(previous.owner);
        expect(
          yield* previous.filesystem.exists(previous.location.lockPath),
        ).toBe(false);
        yield* expectTransportClosed(
          previous.ready.endpoint.origin,
          previous.ready.endpoint.operationPath,
        );
        const fixture = yield* startFixture(
          previous.options.runtimeRootOverride,
        );
        const { connection, filesystem, location, owner, ready } = fixture;
        expect(ready.instanceId).not.toBe(previous.ready.instanceId);
        const credential = (yield* filesystem.readFileString(
          location.credentialPath,
        )).trim();
        const current = yield* expectCursorRestart(
          fixture,
          credential,
          snapshot,
        );
        expect(yield* appendFixtureEvent(fixture, 2)).toMatchObject({
          aggregateRevision: "2",
          duplicate: false,
          eventCursor: "5",
        });
        const { frames } = yield* readObservation(fixture, credential, {
          afterCursor: current.checkpoint.cursor,
          count: 1,
        });
        expect(frames).toHaveLength(1);
        expect(frames[0]).toMatchObject({
          checkpoint: { eventCursor: "5", instanceId: ready.instanceId },
          correlationId: "source_restart_resume",
          data: {
            records: [
              {
                aggregateId: "session_restart_probe",
                aggregateRevision: "2",
                aggregateType: "session",
                eventCursor: "5",
                eventType: "session.renamed",
              },
            ],
          },
          kind: "event",
          sequence: "1",
          terminal: false,
        });
        expect(frames[0]?.streamId).not.toBe(current.streamId);
        expect(JSON.stringify(frames)).not.toMatch(
          /private_restart_fixture|command_restart_fixture|payloadJson|resultJson/u,
        );
        yield* readSnapshot(fixture, credential, {
          eventCursor: "5",
          revision: "2",
        });
        expect(
          yield* call((signal) =>
            connection.client.shutdown({
              messageId: "persisted_observation_finish",
              signal,
            }),
          ),
        ).toEqual({ accepted: true, method: "node.shutdown" });
        yield* Fiber.join(owner);
        expect(yield* filesystem.exists(location.lockPath)).toBe(false);
        expect(
          yield* filesystem.exists(location.connectionDescriptorPath),
        ).toBe(false);
        expect(yield* filesystem.exists(location.credentialPath)).toBe(false);
        yield* expectTransportClosed(
          ready.endpoint.origin,
          ready.endpoint.operationPath,
        );
        yield* expectDatabaseReadable(
          join(location.runtimeDirectory, "maia.sqlite"),
        );
      }).pipe(
        Effect.timeout("8 seconds"),
        Effect.scoped,
        Effect.provide(NodeFileSystem.layer),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ),
  12_000,
);

const expectUnsafeCredentialRestart = (
  fixture: Effect.Success<typeof acquireFixture>,
) =>
  Effect.gen(function* () {
    const { filesystem, location, options } = fixture;
    const published = yield* Deferred.make<true>();
    const failure = yield* runDesktopNode({
      ...options,
      io: {
        stderr: () => {
          return;
        },
        stdout: () => {
          Deferred.doneUnsafe(published, Effect.succeed(true));
        },
      },
    }).pipe(Effect.flip);
    expect(failure).toMatchObject({ code: "path_invalid" });
    expect(yield* Deferred.isDone(published)).toBe(false);
    expect(
      yield* filesystem.readFileString(
        join(location.credentialPath, "marker.txt"),
      ),
    ).toBe("Nonsensitive credential-path fixture marker.\n");
    expect(yield* filesystem.readDirectory(location.credentialPath)).toEqual([
      "marker.txt",
    ]);
    yield* Effect.forEach(
      [
        location.connectionDescriptorPath,
        location.lockPath,
        location.endpointAddress,
        location.controlEndpointAddress,
      ],
      (path) =>
        filesystem.exists(path).pipe(
          Effect.map((exists) => {
            expect(exists).toBe(false);
          }),
        ),
    );
    // Remove this fixture's directory explicitly; startup must not remove it for us.
    yield* filesystem.remove(location.credentialPath, { recursive: true });
  });

const expectDiscoveryRestart = (
  previous: Effect.Success<typeof acquireFixture>,
  saved: { readonly credential: string; readonly snapshot: Snapshot },
  kind: "credential" | "descriptor",
) =>
  Effect.gen(function* () {
    const { credential: previousCredential, snapshot: previousSnapshot } =
      saved;
    if (kind === "credential") yield* expectUnsafeCredentialRestart(previous);
    const fixture = yield* startFixture(previous.options.runtimeRootOverride);
    const { connection, filesystem, location, output, owner, ready } = fixture;
    const credential = (yield* filesystem.readFileString(
      location.credentialPath,
    )).trim();
    expect(credential === previousCredential).toBe(false);
    expect(ready.instanceId).not.toBe(previous.ready.instanceId);
    expect(ready.instanceId).not.toBe("instance_cleanup_replacement");
    const descriptor = nodeApiConnectionDescriptorSchema.parse(
      JSON.parse(
        yield* filesystem.readFileString(location.connectionDescriptorPath),
      ),
    );
    expect(descriptor).toMatchObject({
      endpoint: ready.endpoint,
      instanceId: ready.instanceId,
    });
    yield* expectCursorRestart(fixture, credential, previousSnapshot);
    const stale = createNodeApiClient({
      credential: previousCredential,
      endpoint: ready.endpoint,
      fetch,
    });
    const denied = yield* call((signal) =>
      stale.shutdown({
        messageId: "previous_generation_shutdown",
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
        connection.client.status({
          messageId: "current_generation_status",
          signal,
        }),
      ),
    ).toMatchObject({ instanceId: ready.instanceId, lifecycle: "ready" });
    expect(
      yield* call((signal) =>
        connection.client.shutdown({
          messageId: "current_generation_shutdown",
          signal,
        }),
      ),
    ).toEqual({ accepted: true, method: "node.shutdown" });
    yield* Fiber.join(owner);
    yield* Effect.forEach(
      [
        location.connectionDescriptorPath,
        location.credentialPath,
        location.lockPath,
        location.endpointAddress,
        location.controlEndpointAddress,
      ],
      (path) =>
        filesystem.exists(path).pipe(
          Effect.map((exists) => {
            expect(exists).toBe(false);
          }),
        ),
    );
    yield* expectTransportClosed(
      ready.endpoint.origin,
      ready.endpoint.operationPath,
    );
    const telemetry = yield* readTelemetry(fixture);
    yield* Effect.forEach([credential, previousCredential], (token) =>
      Effect.sync(() => {
        expect(telemetry.includes(token)).toBe(false);
        expect(output.stdout.includes(token)).toBe(false);
        expect(output.stderr.includes(token)).toBe(false);
      }),
    );
    expect(output.stderr).not.toContain("lock_retained");
    yield* expectDatabaseReadable(
      join(location.runtimeDirectory, "maia.sqlite"),
    );
  });

describe.each(["shutdown", "interruption"] as const)(
  "source Node API discovery cleanup failures on %s",
  (stop) => {
    it
      .skipIf(process.platform === "win32")
      .each(["descriptor", "credential"] as const)(
      "preserves the replaced %s path and fences recovery into a new generation",
      (kind) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const fixture = yield* acquireFixture;
            const {
              connection,
              filesystem,
              location,
              options,
              output,
              owner,
              ready,
            } = fixture;
            const credential = (yield* filesystem.readFileString(
              location.credentialPath,
            )).trim();
            const snapshot = yield* readSnapshot(fixture, credential);
            const replacement = yield* injectDiscoveryFailure(fixture, kind);
            if (stop === "shutdown") {
              expect(
                yield* call((signal) =>
                  connection.client.shutdown({
                    messageId: `discovery_cleanup_${kind}`,
                    signal,
                  }),
                ),
              ).toEqual({ accepted: true, method: "node.shutdown" });
            } else yield* Fiber.interrupt(owner);
            const exit = yield* Fiber.join(owner).pipe(Effect.exit);
            expect(Exit.isSuccess(exit)).toBe(stop === "shutdown");
            if (Exit.isFailure(exit))
              expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
            expect(yield* filesystem.readFileString(replacement.path)).toBe(
              replacement.content,
            );
            expect(
              yield* filesystem.exists(location.connectionDescriptorPath),
            ).toBe(kind === "descriptor");
            expect(yield* filesystem.exists(location.credentialPath)).toBe(
              kind === "credential",
            );
            if (kind === "credential")
              expect(
                yield* filesystem.readDirectory(location.credentialPath),
              ).toEqual(["marker.txt"]);
            expect(yield* filesystem.exists(location.endpointAddress)).toBe(
              false,
            );
            expect(
              yield* filesystem.exists(location.controlEndpointAddress),
            ).toBe(false);
            yield* expectTransportClosed(
              ready.endpoint.origin,
              ready.endpoint.operationPath,
            );
            expect(
              Exit.isFailure(
                yield* call((signal) =>
                  connectNodeApi({
                    runtimeRootOverride: options.runtimeRootOverride,
                    signal,
                  }),
                ).pipe(Effect.exit),
              ),
            ).toBe(true);
            // These release adapters log failures; unlike database cleanup they do not fence the lock.
            expect(yield* filesystem.exists(location.lockPath)).toBe(false);
            const telemetry = yield* readTelemetry(fixture);
            const records: unknown[] = telemetry
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line) as unknown);
            const diagnostic =
              kind === "descriptor"
                ? "maia.node.connection_descriptor_cleanup_failed"
                : "maia.node.credential_cleanup_failed";
            expect(records).toContainEqual(
              expect.objectContaining({
                level: "ERROR",
                message: [
                  diagnostic,
                  {
                    code:
                      kind === "descriptor"
                        ? "resource_cleanup_failed"
                        : "path_invalid",
                  },
                ],
                recordType: "log",
              }),
            );
            expect(telemetry.includes(credential)).toBe(false);
            expect(output.stderr.includes(credential)).toBe(false);
            expect(output.stdout.includes(credential)).toBe(false);
            expect(output.stderr).not.toContain("lock_retained");
            expect(telemetry).not.toContain(
              "maia.node.database_cleanup_failed",
            );
            yield* expectDatabaseReadable(
              join(location.runtimeDirectory, "maia.sqlite"),
            );
            yield* expectDiscoveryRestart(
              fixture,
              { credential, snapshot },
              kind,
            );
          }).pipe(
            Effect.timeout("8 seconds"),
            Effect.scoped,
            Effect.provide(NodeFileSystem.layer),
            Effect.provideService(Metric.MetricRegistry, new Map()),
          ),
        ),
      12_000,
    );
  },
);

describe.each(["shutdown", "interruption"] as const)(
  "source Node API database cleanup fencing on %s",
  (stop) => {
    it
      .skipIf(process.platform === "win32")
      .each(["clean", "hardlink"] as const)(
      "finishes with %s database finalization",
      (mode) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const {
              connection,
              filesystem,
              location,
              lockEntries,
              lockOwner,
              options,
              output,
              owner,
              ownerEntry,
              ready,
            } = yield* acquireFixture;
            const databasePath = join(location.runtimeDirectory, "maia.sqlite");
            if (mode === "hardlink")
              yield* filesystem.link(databasePath, `${databasePath}.alias`);
            if (stop === "shutdown") {
              expect(
                yield* call((signal) =>
                  connection.client.shutdown({
                    messageId: "cleanup_source_shutdown",
                    signal,
                  }),
                ),
              ).toEqual({ accepted: true, method: "node.shutdown" });
              yield* Fiber.join(owner);
            } else yield* Fiber.interrupt(owner);
            expect(
              yield* filesystem.exists(location.connectionDescriptorPath),
            ).toBe(false);
            expect(yield* filesystem.exists(location.credentialPath)).toBe(
              false,
            );
            expect(yield* filesystem.exists(location.endpointAddress)).toBe(
              false,
            );
            expect(
              yield* filesystem.exists(location.controlEndpointAddress),
            ).toBe(false);
            yield* expectTransportClosed(
              ready.endpoint.origin,
              ready.endpoint.operationPath,
            );
            yield* expectDatabaseReadable(databasePath);
            const telemetryPath = join(
              location.runtimeDirectory,
              "events.ndjson",
            );
            expect(
              Number((yield* filesystem.stat(telemetryPath)).size),
            ).toBeLessThan(4 * 1024 * 1024);
            const telemetry = yield* filesystem.readFileString(telemetryPath);
            const records: unknown[] = telemetry
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line) as unknown);
            if (mode === "clean") {
              expect(yield* filesystem.exists(location.lockPath)).toBe(false);
              expect(telemetry).not.toContain(
                "maia.node.database_cleanup_failed",
              );
              expect(output.stderr).not.toContain("lock_retained");
            } else {
              expect(
                yield* filesystem.readDirectory(location.lockPath),
              ).toEqual(lockEntries);
              expect(
                yield* filesystem.readFileString(
                  join(location.lockPath, ownerEntry),
                ),
              ).toBe(lockOwner);
              expect(records).toContainEqual(
                expect.objectContaining({
                  level: "ERROR",
                  message: [
                    "maia.node.database_cleanup_failed",
                    { code: "storage_corrupt" },
                  ],
                  recordType: "log",
                }),
              );
              // The existing shared gate uses this telemetry-named diagnostic even for DB failure.
              expect(output.stderr).toContain(
                "maia.node.lock_retained_for_unsettled_telemetry",
              );
              // Removing the test-injected alias must not release profile ownership.
              yield* filesystem.remove(`${databasePath}.alias`);
              const contenderReady = yield* Deferred.make<true>();
              const rejected = yield* runDesktopNode({
                ...options,
                io: {
                  stderr: () => {
                    return;
                  },
                  stdout: () => {
                    Deferred.doneUnsafe(contenderReady, Effect.succeed(true));
                  },
                },
              }).pipe(Effect.flip);
              expect(rejected).toMatchObject({ code: "already_running" });
              expect(yield* Deferred.isDone(contenderReady)).toBe(false);
              expect(
                yield* filesystem.readFileString(
                  join(location.lockPath, ownerEntry),
                ),
              ).toBe(lockOwner);
              expect(
                yield* filesystem.exists(location.connectionDescriptorPath),
              ).toBe(false);
              expect(yield* filesystem.exists(location.credentialPath)).toBe(
                false,
              );
            }
          }).pipe(
            Effect.timeout("8 seconds"),
            Effect.scoped,
            Effect.provide(NodeFileSystem.layer),
            Effect.provideService(Metric.MetricRegistry, new Map()),
          ),
        ),
      12_000,
    );
  },
);
