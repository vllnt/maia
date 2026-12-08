import { createHash } from "node:crypto";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  botToolDefinitions,
  MAIA_PROTOCOL_VERSION,
  NODE_API_MCP_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  nodeApiConnectionDescriptorSchema,
  type NodeApiObservationFrame,
  nodeApiReadyRecordSchema,
  type PrincipalPreviewParameters,
  projectListResultSchema,
  type ReachConfirmParameters,
  type ReachPreviewParameters,
  type ReachPreviewResult,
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
  type Scope,
  Stream,
} from "effect";
import { describe, expect, it } from "vitest";

import { nodeDatabaseInternals } from "../storage/database/index.js";
import { commitCommand } from "../storage/journal/index.js";
import {
  keptTerminalDirectory,
  makeKeptTerminalRecords,
} from "../terminal/kept/index.js";
import { interactionTestPlatform } from "../testing/built-interaction.js";
import { startFakeExecutorNode } from "../testing/fake-executor-node.js";
import { keptTerminalRecord } from "../testing/kept-terminal.js";
import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../testing/listeners.js";
import {
  allApprovalIds,
  answerAsPerson,
  approvalEvents,
  askingExecutors,
  call,
  nextOpenRequest,
  openRequests,
  queueMessage,
  resumeTurns,
  sessionTurns,
  startAskingSession,
} from "../testing/restart-session.js";

import { runDesktopNode } from "./run-desktop-node.js";

// Exercise the existing source composition without enabling a process fixture.
// Desktop TCP migration and process exit remain unqualified.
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

describe.skipIf(process.platform !== "linux")(
  "a request a person has not answered, across a Node stop and start",
  () => {
    it("is kept, its cut turn queued until a person answers it, then asked again by the continued turn's worker, answered once and resolved once", async () => {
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
              // The start leaves the Session waiting for the person: the request stays open, the cut turn queued.
              expect(yield* openRequests(root, sessionId)).toEqual([asked]);
              expect(
                (yield* sessionTurns(root)).map(({ resumes, state }) => ({
                  resumes,
                  state,
                })),
              ).toEqual([{ resumes: 1, state: "queued" }]);

              // The answer releases the cut turn; its worker asks again and takes the answer.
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

    it("is kept when a message is queued behind its turn, which waits for the answer: then the cut turn continues first and takes it, and the message runs after it once as written", async () => {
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
              const settled = (index: number, state: string) =>
                sessionTurns(root).pipe(
                  Effect.flatMap((turns) =>
                    turns[index]?.state === state
                      ? Effect.void
                      : Effect.fail(
                          `turn ${String(index)} is not ${state} yet`,
                        ),
                  ),
                  Effect.eventually,
                );
              // The start leaves the Session waiting for the person: the cut turn and the message stay queued.
              expect(yield* openRequests(root, sessionId)).toEqual([asked]);
              expect(
                (yield* sessionTurns(root)).map(({ state, text }) => ({
                  state,
                  text,
                })),
              ).toEqual([
                { state: "queued", text: expect.any(String) },
                { state: "queued", text: queuedMessage },
              ]);
              // The answer releases the cut turn: it runs first, and its worker asks again and takes the answer.
              yield* answerAsPerson(root, asked, "SQLite");
              yield* settled(0, "completed");
              // The queued message runs next and asks anew.
              const askedAgain = yield* nextOpenRequest(root, sessionId);
              if (askedAgain === undefined)
                throw new Error("The queued message never asked.");
              yield* answerAsPerson(root, askedAgain, "PostgreSQL");
              yield* settled(1, "completed");
            }),
          );

          const turns = yield* sessionTurns(root);
          expect(turns.map(({ state }) => state)).toEqual([
            "completed",
            "completed",
          ]);
          expect(turns[0]).toMatchObject({
            responseText: "codex-cli was told: SQLite",
            resumes: 1,
          });
          expect(turns[1]).toMatchObject({
            commandId: "command_queued_behind",
            responseText: "codex-cli was told: PostgreSQL",
            text: queuedMessage,
          });
          expect(yield* resumeTurns(root)).toHaveLength(1);
          expect((yield* allApprovalIds(root))[0]).toBe(asked.approvalId);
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

const PROTOCOL_META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", "2026-07-28"],
]);

type McpCall = {
  readonly input?: object;
  readonly method: "tools/call" | "tools/list";
  readonly name?: string;
};

/** One stateless MCP call, as a remote client sends it, with the bot's token as the bearer. */
const mcpCall = (origin: string, bearer: string, message: McpCall) =>
  call((signal) =>
    fetch(`${origin}${NODE_API_MCP_PATH}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: message.method,
        params: {
          ...(message.name === undefined
            ? {}
            : { arguments: message.input ?? {}, name: message.name }),
          _meta: PROTOCOL_META,
        },
      }),
      headers: [
        ["accept", "application/json, text/event-stream"],
        ["authorization", `Bearer ${bearer}`],
        ["content-type", "application/json"],
        ["mcp-method", message.method],
        ["mcp-protocol-version", "2026-07-28"],
        ...(message.name === undefined
          ? []
          : [["mcp-name", message.name] as [string, string]]),
      ],
      method: "POST",
      signal,
    }),
  );

/** A person on the started Node previews and confirms a change to the bots, as the CLI does. */
const changeBots = (
  client: ReturnType<typeof createNodeApiClient>,
  change: PrincipalPreviewParameters["change"],
  commandId: string,
) =>
  call(async (signal) => {
    const shown = await client.previewPrincipal(
      { change, commandId },
      { messageId: `preview_${commandId}`, signal },
    );
    return client.confirmPrincipal(
      {
        change: shown.change,
        commandId: shown.commandId,
        inputDigest: shown.inputDigest,
        proof: shown.proof,
        revision: shown.revision,
        validUntil: shown.validUntil,
      },
      { messageId: `confirm_${commandId}`, signal },
    );
  });

describe("the bot MCP endpoint on a full start", () => {
  // The adapter's own tests use a fake operator executor. This one starts the
  // Node, so the endpoint reaches its real operator executor and its real
  // principal store through `accessServices`, the way a remote bot does.
  it("lists a reader's tools, runs project_list through the Node's own executor and store, and refuses a revoked token and the operator's credential", async () => {
    await runReachTest((root) =>
      Effect.gen(function* () {
        const node = yield* startFixture(root);
        const { origin } = node.ready.endpoint;
        const { client, credential } = yield* operatorOf(node);
        const added = yield* changeBots(
          client,
          { kind: "create", name: "front-desk", role: "reader" },
          "command_bot_wiring_add",
        );
        const token = added.token ?? "";
        expect(token).not.toBe("");

        const listed = yield* mcpCall(origin, token, { method: "tools/list" });
        expect(listed.status).toBe(200);
        const names = (
          (yield* call(() => listed.json())) as {
            readonly result: { readonly tools: readonly { name: string }[] };
          }
        ).result.tools.map(({ name }) => name);
        expect(names).toEqual(
          botToolDefinitions("reader").map(({ name }) => name),
        );

        const read = yield* mcpCall(origin, token, {
          input: { limit: 1 },
          method: "tools/call",
          name: "project_list",
        });
        expect(read.status).toBe(200);
        const { content } = (
          (yield* call(() => read.json())) as {
            readonly result: {
              readonly content: readonly { readonly text: string }[];
            };
          }
        ).result;
        // A fresh Node holds no Project: the answer comes from its store.
        expect(
          projectListResultSchema.parse(JSON.parse(content[0]?.text ?? "{}")),
        ).toMatchObject({ items: [], method: "project.list" });

        expect(
          (yield* mcpCall(origin, credential, { method: "tools/list" })).status,
        ).toBe(401);

        yield* changeBots(
          client,
          { kind: "revoke", principalId: added.principalId },
          "command_bot_wiring_revoke",
        );
        expect(
          (yield* mcpCall(origin, token, { method: "tools/list" })).status,
        ).toBe(401);
      }),
    );
  }, 20_000);
});
