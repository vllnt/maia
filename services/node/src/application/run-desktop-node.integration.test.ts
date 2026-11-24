import { createHash } from "node:crypto";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  approvalListResultSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  nodeApiConnectionDescriptorSchema,
  type NodeApiObservationFrame,
  nodeApiReadyRecordSchema,
  projectListResultSchema,
  type ReachConfirmParameters,
  type ReachPreviewParameters,
  type ReachPreviewResult,
  workspaceListResultSchema,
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
  Schedule,
  Schema,
  type Scope,
  Stream,
} from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { describe, expect, it } from "vitest";

import { claudeCodeRegistration } from "../harness/claude/index.js";
import { codexCliRegistration } from "../harness/codex/index.js";
import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../harness/conversation/index.js";
import { nodeDatabaseInternals } from "../storage/database/index.js";
import { commitCommand } from "../storage/journal/index.js";
import {
  keptTerminalDirectory,
  makeKeptTerminalRecords,
} from "../terminal/kept/index.js";
import {
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
} from "../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../testing/fake-executor-node.js";
import { FAKE_EXECUTOR_RUNTIME_NAME } from "../testing/fake-executors.js";
import { keptTerminalRecord } from "../testing/kept-terminal.js";
import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../testing/listeners.js";

import {
  type MakeExecutorRuntimes,
  runDesktopNode,
} from "./run-desktop-node.js";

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

const readDescriptorOrigin = (fixture: Effect.Success<typeof acquireFixture>) =>
  Effect.gen(function* () {
    const text = yield* fixture.filesystem.readFileString(
      fixture.location.connectionDescriptorPath,
    );
    return nodeApiConnectionDescriptorSchema.parse(JSON.parse(text)).endpoint
      .origin;
  });

it.skipIf(process.platform === "win32")(
  "serves from the same origin after a restart on the same state",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const previous = yield* acquireFixture;
        const before = yield* readDescriptorOrigin(previous);
        yield* call((signal) =>
          previous.connection.client.shutdown({
            messageId: "same_origin_stop",
            signal,
          }),
        );
        yield* Fiber.join(previous.owner);
        const fixture = yield* startFixture(
          previous.options.runtimeRootOverride,
        );
        expect(fixture.ready.instanceId).not.toBe(previous.ready.instanceId);
        expect(yield* readDescriptorOrigin(fixture)).toBe(before);
        expect(fixture.ready.endpoint.origin).toBe(before);
        yield* call((signal) =>
          fixture.connection.client.shutdown({
            messageId: "same_origin_finish",
            signal,
          }),
        );
        yield* Fiber.join(fixture.owner);
      }).pipe(
        Effect.timeout("8 seconds"),
        Effect.scoped,
        Effect.provide(NodeFileSystem.layer),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ),
  12_000,
);

it.skipIf(process.platform === "win32")(
  "removes the record of a Terminal its database does not hold before it is ready",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const previous = yield* acquireFixture;
        yield* call((signal) =>
          previous.connection.client.shutdown({
            messageId: "kept_record_stop",
            signal,
          }),
        );
        yield* Fiber.join(previous.owner);
        const records = yield* makeKeptTerminalRecords(
          keptTerminalDirectory(previous.location.runtimeDirectory),
        );
        yield* records.write(
          "terminal_stale",
          keptTerminalRecord("terminal_stale"),
        );
        expect(yield* records.ids).toEqual(["terminal_stale"]);

        const fixture = yield* startFixture(
          previous.options.runtimeRootOverride,
        );
        expect(yield* records.ids).toEqual([]);
        yield* call((signal) =>
          fixture.connection.client.shutdown({
            messageId: "kept_record_finish",
            signal,
          }),
        );
        yield* Fiber.join(fixture.owner);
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

// D-230: the default start listens on loopback alone; a stored reach setting
// adds one private-network listener that serves the same operations behind the
// operator's bearer. The tests bind 127.0.0.2, a second loopback-range address,
// on a port the test owns, and read Linux's socket tables.
const REACH_ADDRESS = "127.0.0.2";
type ReachChange = ReachPreviewParameters["change"];

// Stores a setting the way a confirmation does, between two Node starts.
const storeReach = (
  runtimeDirectory: string,
  bind: { readonly address: string; readonly port: number },
) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.sync(
        () => new DatabaseSync(join(runtimeDirectory, "maia.sqlite")),
      ),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    const stored = JSON.stringify({ bind });
    commitCommand(
      database,
      {
        actorId: "actor_reach_fixture",
        aggregateId: "reach",
        aggregateType: "node",
        commandId: "command_reach_fixture",
        eventPayloadJson: stored,
        eventType: "node.reach.changed",
        expectedRevision: 0n,
        method: "node.reach.confirm",
        requestDigest: createHash("sha256").update(stored).digest("hex"),
        resultJson: stored,
        targetId: "reach",
        targetType: "node",
      },
      "2026-09-05T00:00:00.000Z",
    );
  }).pipe(Effect.scoped);

// Starts the Node, stops it, stores the setting and starts it again.
const startWithReach = (
  root: string,
  bind: { readonly address: string; readonly port: number },
) =>
  Effect.gen(function* () {
    const first = yield* startFixture(root);
    yield* Fiber.interrupt(first.owner);
    yield* storeReach(first.location.runtimeDirectory, bind);
    return yield* startFixture(root);
  });

const runReachTest = <TError>(
  program: (
    root: string,
  ) => Effect.Effect<void, TError, FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const filesystem = yield* FileSystem.FileSystem;
      yield* program(
        yield* filesystem.makeTempDirectoryScoped({ prefix: "m-rc-" }),
      );
    }).pipe(
      Effect.timeout("12 seconds"),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const STATUS_PAYLOAD = { method: "node.status", parameters: {} };

const reachStatusRequest = (
  origin: string,
  bearer?: string,
  payload: {
    readonly method: string;
    readonly parameters: object;
  } = STATUS_PAYLOAD,
) =>
  call((signal) =>
    fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "reach_status",
        payload,
        protocolVersion: MAIA_PROTOCOL_VERSION,
      }),
      headers: [
        ["content-type", "application/json"],
        ...(bearer === undefined
          ? []
          : [["authorization", `Bearer ${bearer}`] as [string, string]]),
      ],
      method: "POST",
      signal,
    }),
  );

// The operator's SDK client for a started Node, and the bearer it sends.
const operatorOf = ({
  filesystem,
  location,
  ready,
}: Effect.Success<ReturnType<typeof startFixture>>) =>
  Effect.gen(function* () {
    const credential = (yield* filesystem.readFileString(
      location.credentialPath,
    )).trim();
    return {
      client: createNodeApiClient({ credential, endpoint: ready.endpoint }),
      credential,
    };
  });

describe.skipIf(process.platform !== "linux")(
  "Node reach on a full start",
  () => {
    it("listens on loopback alone by default", async () => {
      const before = listeningAddresses();
      await runReachTest((root) =>
        Effect.gen(function* () {
          const { ready } = yield* startFixture(root);
          expect(listenersSince(before)).toEqual([
            `127.0.0.1:${new URL(ready.endpoint.origin).port}`,
          ]);
        }),
      );
      expect(listenersSince(before)).toEqual([]);
    }, 15_000);

    it("serves the operator's bearer on the reach address and refuses a request without credentials", async () => {
      const before = listeningAddresses();
      const port = await freePort(REACH_ADDRESS);
      const origin = `http://${REACH_ADDRESS}:${String(port)}`;
      await runReachTest((root) =>
        Effect.gen(function* () {
          const { filesystem, location, owner, ready } = yield* startWithReach(
            root,
            { address: REACH_ADDRESS, port },
          );
          expect(listenersSince(before)).toEqual(
            [
              `127.0.0.1:${new URL(ready.endpoint.origin).port}`,
              `${REACH_ADDRESS}:${String(port)}`,
            ].sort(),
          );
          const credential = (yield* filesystem.readFileString(
            location.credentialPath,
          )).trim();
          const admitted = yield* reachStatusRequest(origin, credential);
          expect(admitted.status).toBe(200);
          expect(yield* call(() => admitted.json())).toMatchObject({
            payload: { ok: true, result: { method: "node.status" } },
          });
          const anonymous = yield* reachStatusRequest(origin);
          expect(anonymous.status).toBe(401);
          expect(yield* call(() => anonymous.json())).toMatchObject({
            payload: { error: { code: "authentication_failed" }, ok: false },
          });
          expect(
            (yield* reachStatusRequest(origin, `${credential.slice(1)}x`))
              .status,
          ).toBe(401);
          yield* Fiber.interrupt(owner);
          expect(listenersSince(before)).toEqual([]);
        }),
      );
    }, 15_000);

    // The operator changes the reach through the SDK, and the listener follows
    // without a restart. The previous listener closes beside the response.
    it("applies a previewed and confirmed reach without a restart, refuses a forged or stale confirmation, and closes on disable", async () => {
      const before = listeningAddresses();
      const port = await freePort(REACH_ADDRESS);
      const origin = `http://${REACH_ADDRESS}:${String(port)}`;
      await runReachTest((root) =>
        Effect.gen(function* () {
          const node = yield* startFixture(root);
          const loopback = `127.0.0.1:${new URL(node.ready.endpoint.origin).port}`;
          const { client, credential } = yield* operatorOf(node);
          const preview = (change: ReachChange, commandId: string) =>
            call((signal) =>
              client.previewReach(
                { change, commandId },
                { messageId: `preview_${commandId}`, signal },
              ),
            );
          const confirm = (
            shown: ReachPreviewResult,
            overrides: Partial<ReachConfirmParameters> = {},
          ) =>
            call((signal) =>
              client.confirmReach(
                {
                  change: shown.change,
                  commandId: shown.commandId,
                  inputDigest: shown.inputDigest,
                  proof: shown.proof,
                  revision: shown.revision,
                  validUntil: shown.validUntil,
                  ...overrides,
                },
                { messageId: `confirm_${shown.commandId}`, signal },
              ),
            );
          const show = call((signal) =>
            client.showReach({ messageId: "show_reach", signal }),
          );
          const settlesTo = (expected: readonly string[]) =>
            Effect.suspend(() => {
              const now = listenersSince(before);
              return now.join(",") === expected.join(",")
                ? Effect.void
                : Effect.fail(now);
            }).pipe(
              Effect.retry({
                schedule: Schedule.spaced("25 millis"),
                times: 80,
              }),
            );
          const conflict = {
            cause: { remoteError: { code: "storage_conflict" } },
          };

          expect(yield* show).toMatchObject({ revision: "0", state: "off" });

          // A bind outside the policy fails while the input resolves, before storage or any listener.
          const outside = {
            cause: { remoteError: { code: "configuration_invalid" } },
          };
          expect(
            yield* preview(
              { bind: { address: "8.8.8.8", port } },
              "command_reach_public",
            ).pipe(Effect.flip),
          ).toMatchObject(outside);
          const enable = yield* preview(
            { bind: { address: REACH_ADDRESS, port } },
            "command_reach_enable",
          );
          // D-238: the preview of a bind names the cleartext transport in data.
          expect(enable).toMatchObject({
            revision: "0",
            transport: "cleartext-http",
          });

          // A confirmation without a matching preview changes nothing.
          expect(
            yield* confirm(enable, { proof: "x".repeat(43) }).pipe(Effect.flip),
          ).toMatchObject(conflict);
          expect(listenersSince(before)).toEqual([loopback]);

          expect(
            yield* confirm(enable, {
              change: { bind: { address: "0.0.0.0", port } },
            }).pipe(Effect.flip),
          ).toMatchObject(outside);
          expect(yield* show).toMatchObject({ revision: "0", state: "off" });

          const enabled = yield* confirm(enable);
          expect(enabled).toMatchObject({
            applied: { state: "listening" },
            replayed: false,
            revision: "1",
          });
          expect(listenersSince(before)).toEqual(
            [loopback, `${REACH_ADDRESS}:${String(port)}`].sort(),
          );
          expect(yield* show).toMatchObject({
            bind: { address: REACH_ADDRESS, port },
            revision: "1",
            state: "listening",
          });
          expect((yield* reachStatusRequest(origin, credential)).status).toBe(
            200,
          );
          expect((yield* reachStatusRequest(origin)).status).toBe(401);
          expect(yield* confirm(enable)).toMatchObject({
            applied: { state: "listening" },
            receiptId: enabled.receiptId,
            replayed: true,
          });

          // A request that crossed the private network can read reach, not change it.
          const overReach = (method: string, parameters: object) =>
            reachStatusRequest(origin, credential, { method, parameters });
          const request = { change: {}, commandId: "command_over_reach" };
          expect((yield* overReach("node.reach.preview", request)).status).toBe(
            403,
          );
          expect(
            (yield* overReach("node.reach.confirm", {
              ...request,
              inputDigest: "a".repeat(64),
              proof: "p".repeat(43),
              revision: "2",
              validUntil: "2026-11-19T10:00:30.000Z",
            })).status,
          ).toBe(403);
          expect(
            (yield* reachStatusRequest(origin, credential, {
              method: "node.reach.show",
              parameters: {},
            })).status,
          ).toBe(200);

          // A preview that another confirmation outdated no longer applies.
          const outdated = yield* preview({}, "command_reach_outdated");
          const disable = yield* preview({}, "command_reach_disable");
          expect(disable).not.toHaveProperty("transport");
          expect(yield* confirm(disable)).toMatchObject({
            applied: { state: "off" },
            revision: "2",
          });
          expect(yield* confirm(outdated).pipe(Effect.flip)).toMatchObject(
            conflict,
          );
          yield* settlesTo([loopback]);
          expect(yield* show).toMatchObject({ revision: "2", state: "off" });
          expect(
            yield* reachStatusRequest(origin, credential).pipe(Effect.flip),
          ).toBeInstanceOf(Error);
        }),
      );
    }, 20_000);

    it.each([
      ["the wildcard", "0.0.0.0"],
      ["a public address", "8.8.8.8"],
    ])(
      "keeps serving on loopback when the stored setting names %s",
      async (_label, address) => {
        const before = listeningAddresses();
        const port = await freePort(REACH_ADDRESS);
        await runReachTest((root) =>
          Effect.gen(function* () {
            const { ready } = yield* startWithReach(root, { address, port });
            expect(listenersSince(before)).toEqual([
              `127.0.0.1:${new URL(ready.endpoint.origin).port}`,
            ]);
          }),
        );
        expect(listenersSince(before)).toEqual([]);
      },
      15_000,
    );

    it("keeps serving on loopback when another process holds the stored port", async () => {
      const before = listeningAddresses();
      const port = await freePort(REACH_ADDRESS);
      await runReachTest((root) =>
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.callback<Server>((resume) => {
              const holder = createServer();
              holder.listen({ host: REACH_ADDRESS, port }, () => {
                resume(Effect.succeed(holder));
              });
            }),
            (holder) =>
              Effect.callback<true>((resume) => {
                holder.close(() => {
                  resume(Effect.succeed(true));
                });
              }),
          );
          const node = yield* startWithReach(root, {
            address: REACH_ADDRESS,
            port,
          });
          expect(listenersSince(before)).toEqual(
            [
              `127.0.0.1:${new URL(node.ready.endpoint.origin).port}`,
              `${REACH_ADDRESS}:${String(port)}`,
            ].sort(),
          );
          const { client } = yield* operatorOf(node);
          expect(
            yield* call((signal) =>
              client.showReach({ messageId: "show_reach", signal }),
            ),
          ).toMatchObject({
            bind: { address: REACH_ADDRESS, port },
            code: "transport_failed",
            state: "failed",
          });
        }),
      );
      expect(listenersSince(before)).toEqual([]);
    }, 15_000);
  },
);

/**
 * A worker that asks the same question on every prompt it gets, the way a
 * resumed worker asks again for the action its note names.
 */
const askingExecutors: MakeExecutorRuntimes = (admission, services) => {
  const runtimeFor = (executor: "claude-code" | "codex-cli") =>
    makeConversationRuntimeService<ExecutorSessionActivationInput>(
      {
        executableVersion: "0.0.0-restart-test",
        openConversation: ({ activation }) =>
          Effect.succeed({
            binding: {
              runtimeSessionId: `${executor}_thread_${activation.sessionId}`,
              runtimeThreadId: `${executor}_thread_${activation.sessionId}`,
            },
            failure: Effect.never,
            prompt: (input) =>
              Effect.succeed({
                interrupt: Effect.void,
                requestId: input.requestId,
                settled: services.approvals
                  .ask({
                    executor,
                    forSessionOffered: false,
                    kind: "question",
                    reason: "The restart test worker needs a decision.",
                    sessionId: activation.sessionId,
                    summary: "Which database?",
                    turnId: input.turnId,
                    workspaceId: activation.workspaceId,
                  })
                  .pipe(
                    Effect.map((outcome) => ({
                      responseText: `${executor} was told: ${outcome.decision === "answer" ? outcome.answer : outcome.decision}`,
                    })),
                  ),
              }),
          }),
        runtimeName: FAKE_EXECUTOR_RUNTIME_NAME,
      },
      { admission, requestIdFor: (turnId) => `restart.${turnId}` },
    );
  return Effect.gen(function* () {
    return [
      codexCliRegistration(yield* runtimeFor("codex-cli")),
      claudeCodeRegistration(yield* runtimeFor("claude-code")),
    ];
  });
};

const createdSessions = Schema.Struct({
  items: Schema.Array(Schema.Struct({ sessionId: Schema.String })),
});

const cliEnvelope = Schema.Struct({
  result: Schema.Struct({ result: Schema.Unknown }),
});

/** The result of a CLI call that may print a request in full on stderr, as `approval list` does; `input` is what it reads on stdin. */
const cliResultOf = (
  root: string,
  argv: readonly string[],
  input?: string,
): Effect.Effect<unknown, unknown, ChildProcessSpawner> =>
  Effect.map(runInteractionTestCli(root, argv, input), (output) => {
    expect(output.code, argv.slice(0, 3).join(" ")).toBe(0);
    return Schema.decodeUnknownSync(cliEnvelope)(JSON.parse(output.stdout))
      .result.result;
  });

/** Reads the Node's database the way an operator would, through a second connection that cannot write. */
const readNodeDatabase = <TValue>(
  root: string,
  read: (database: DatabaseSync) => TValue,
): Effect.Effect<TValue> =>
  Effect.sync(() => {
    const reader = new DatabaseSync(
      join(
        resolveCurrentLocalNodeProfileLocation({
          profile: interactionTestProfile,
          runtimeRootOverride: root,
        }).runtimeDirectory,
        "maia.sqlite",
      ),
      { readOnly: true },
    );
    try {
      return read(reader);
    } finally {
      reader.close();
    }
  });

const approvalEvents = (root: string, approvalId: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ eventType: Schema.String })),
    )(
      database
        .prepare(
          `SELECT event_type AS eventType FROM domain_events
           WHERE aggregate_type = 'approval' AND aggregate_id = ?
           ORDER BY aggregate_sequence`,
        )
        .all(approvalId),
    ).map(({ eventType }) => eventType),
  );

const resumeTurns = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          responseText: Schema.NullOr(Schema.String),
          state: Schema.String,
        }),
      ),
    )(
      database
        .prepare(
          `SELECT response_text AS responseText, state FROM session_turns
           WHERE command_id LIKE 'auto-resume.%' ORDER BY sequence`,
        )
        .all(),
    ),
  );

/** The turns of the Node's one Session in order: the message, how each ended and what the worker answered. */
const sessionTurns = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          commandId: Schema.String,
          responseText: Schema.NullOr(Schema.String),
          state: Schema.String,
          text: Schema.String,
        }),
      ),
    )(
      database
        .prepare(
          `SELECT command_id AS commandId, response_text AS responseText, state, input_text AS text
           FROM session_turns ORDER BY sequence`,
        )
        .all(),
    ),
  );

/** Every request the Node ever held, open or closed. */
const allApprovalIds = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ approvalId: Schema.String })),
    )(
      database
        .prepare(
          "SELECT approval_id AS approvalId FROM session_approvals ORDER BY created_at, approval_id",
        )
        .all(),
    ).map(({ approvalId }) => approvalId),
  );

/** Lists a Session's open requests as a person; the call also prints each in full on stderr. */
const openRequests = (root: string, sessionId: string) =>
  Effect.map(
    cliResultOf(root, ["session", "approval", "list", "--session", sessionId]),
    (result) => approvalListResultSchema.parse(result).items,
  );

const sessionShown = Schema.Struct({
  session: Schema.Struct({ revision: Schema.String }),
});

/** A person's second message to a Session that is busy: it queues behind the turn that runs. */
const queueMessage = (root: string, sessionId: string, text: string) =>
  Effect.gen(function* () {
    const { session } = Schema.decodeUnknownSync(sessionShown)(
      yield* cliResultOf(root, ["session", "show", sessionId]),
    );
    return yield* cliResultOf(
      root,
      [
        "session",
        "turn",
        "send",
        "--session",
        sessionId,
        "--prompt-stdin",
        "--expected-revision",
        session.revision,
        "--command-id",
        "command_queued_behind",
      ],
      text,
    );
  });

/** What a person does first on a started Node: set up, start a Session whose worker asks, and wait for the request. */
const startAskingSession = (root: string) =>
  Effect.gen(function* () {
    yield* setUpAsPerson(root, 4);
    const [project] = projectListResultSchema.parse(
      yield* cliResultOf(root, ["project", "list"]),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      yield* cliResultOf(root, [
        "workspace",
        "list",
        "--project",
        project?.id ?? "",
      ]),
    ).items;
    const [created] = Schema.decodeUnknownSync(createdSessions)(
      yield* cliResultOf(root, [
        "session",
        "create",
        "--workspace",
        workspace?.id ?? "",
        "--harness",
        "codex-cli",
        "--text",
        "Pick a database.",
      ]),
    ).items;
    const sessionId = created?.sessionId ?? "";
    const [asked] = yield* openRequests(root, sessionId).pipe(
      Effect.flatMap((items) =>
        items.length === 0
          ? Effect.fail("not asked yet")
          : Effect.succeed(items),
      ),
      Effect.eventually,
    );
    return { asked, sessionId };
  });

/**
 * A person's answer as Desktop sends it, through the SDK with the operator's
 * credential: the CLI asks a person at a terminal, which a test has none of.
 */
const answerAsPerson = (
  root: string,
  asked: { readonly approvalId: string; readonly requestDigest: string },
  answer: string,
) =>
  call(async (signal) => {
    const { client } = await connectNodeApi({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      signal,
    });
    return client.respondToApproval(
      {
        answer,
        approvalId: asked.approvalId,
        commandId: "command_answer_kept",
        decision: "answer",
        requestDigest: asked.requestDigest,
      },
      { messageId: "message_answer_kept", signal },
    );
  });

describe.skipIf(process.platform !== "linux")(
  "a request a person has not answered, across a Node stop and start",
  () => {
    it("is kept, asked again by the resumed worker, answered once and resolved once", async () => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const filesystem = yield* FileSystem.FileSystem;
          const root = yield* filesystem.makeTempDirectoryScoped({
            directory: "/tmp",
            prefix: "maia-kept-approval-",
          });

          const before = yield* Effect.scoped(
            Effect.gen(function* () {
              yield* startFakeExecutorNode(root, askingExecutors);
              return yield* startAskingSession(root);
            }),
          );
          const { asked, sessionId } = before;
          if (asked === undefined) throw new Error("The worker never asked.");
          expect(asked.status).toBe("pending");
          expect(yield* approvalEvents(root, asked.approvalId)).toEqual([
            "approval.requested",
          ]);

          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* startFakeExecutorNode(root, askingExecutors);
              expect(yield* openRequests(root, sessionId)).toEqual([asked]);
              yield* resumeTurns(root).pipe(
                Effect.flatMap((turns) =>
                  turns.some(({ state }) => state === "running")
                    ? Effect.void
                    : Effect.fail("not asked again yet"),
                ),
                Effect.eventually,
              );
              expect(yield* openRequests(root, sessionId)).toEqual([asked]);

              yield* answerAsPerson(root, asked, "SQLite");
              yield* resumeTurns(root).pipe(
                Effect.flatMap((turns) =>
                  turns.some(({ state }) => state === "completed")
                    ? Effect.succeed(turns)
                    : Effect.fail("not finished yet"),
                ),
                Effect.eventually,
              );
            }),
          );

          expect(yield* resumeTurns(root)).toEqual([
            { responseText: "codex-cli was told: SQLite", state: "completed" },
          ]);
          expect(yield* approvalEvents(root, asked.approvalId)).toEqual([
            "approval.requested",
            "approval.resolved",
          ]);
        }).pipe(
          Effect.timeout("80 seconds"),
          Effect.scoped,
          Effect.provide(interactionTestPlatform),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      );
    }, 90_000);

    it("is kept when a message is queued behind its turn, which runs once as written and is connected to it", async () => {
      const queuedMessage = "Also name the migration tool.";
      await Effect.runPromise(
        Effect.gen(function* () {
          const filesystem = yield* FileSystem.FileSystem;
          const root = yield* filesystem.makeTempDirectoryScoped({
            directory: "/tmp",
            prefix: "maia-kept-approval-queued-",
          });

          const before = yield* Effect.scoped(
            Effect.gen(function* () {
              yield* startFakeExecutorNode(root, askingExecutors);
              const started = yield* startAskingSession(root);
              yield* queueMessage(root, started.sessionId, queuedMessage);
              const turns = yield* sessionTurns(root);
              expect(turns).toHaveLength(2);
              expect(turns[1]).toMatchObject({
                state: "queued",
                text: queuedMessage,
              });
              return started;
            }),
          );
          const { asked, sessionId } = before;
          if (asked === undefined) throw new Error("The worker never asked.");
          expect(asked.status).toBe("pending");

          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* startFakeExecutorNode(root, askingExecutors);
              yield* sessionTurns(root).pipe(
                Effect.flatMap((turns) =>
                  turns[1]?.state === "running"
                    ? Effect.void
                    : Effect.fail("the queued message has not started yet"),
                ),
                Effect.eventually,
              );
              expect(yield* openRequests(root, sessionId)).toEqual([asked]);

              yield* answerAsPerson(root, asked, "SQLite");
              yield* sessionTurns(root).pipe(
                Effect.flatMap((turns) =>
                  turns[1]?.state === "completed"
                    ? Effect.void
                    : Effect.fail("the queued message has not finished yet"),
                ),
                Effect.eventually,
              );
            }),
          );

          const turns = yield* sessionTurns(root);
          expect(turns.map(({ state }) => state)).toEqual([
            "outcome-unknown",
            "completed",
          ]);
          expect(turns[1]).toMatchObject({
            commandId: "command_queued_behind",
            responseText: "codex-cli was told: SQLite",
            text: queuedMessage,
          });
          expect(yield* resumeTurns(root)).toEqual([]);
          expect(yield* allApprovalIds(root)).toEqual([asked.approvalId]);
          expect(yield* approvalEvents(root, asked.approvalId)).toEqual([
            "approval.requested",
            "approval.resolved",
          ]);
        }).pipe(
          Effect.timeout("80 seconds"),
          Effect.scoped,
          Effect.provide(interactionTestPlatform),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      );
    }, 90_000);
  },
);
