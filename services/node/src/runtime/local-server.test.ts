import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/local-ipc";
import type {
  InstalledHarnessListResult,
  LocalNodeStatusResult,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import { createLocalNodeClient } from "@maiaos/sdk";
import { createLocalNodeTransport } from "@maiaos/sdk/node";
import { Deferred, Effect, Logger, Metric } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { decodeSingleFrame, encodeFrame } from "./framing.js";
import {
  LocalServer,
  type LocalServerInput,
  writeFrame,
  writeHandledResponse,
  writeResponseFrame,
} from "./local-server.js";
import type { ResolvedProfilePaths } from "./profile-paths.js";

const roots = new Set<string>();

const fixtureStatus = (): LocalNodeStatusResult => ({
  instanceId: "instance_local_server_test",
  lifecycle: "ready",
  method: "node.status",
  pid: process.pid,
  processResources: {
    activeTrees: 0,
    admission: {
      availableTrees: 0,
      capacity: 0,
      queuedSpawns: 0,
      state: "unavailable",
      usedTrees: 0,
    },
    capability: {
      hardLimitEnforcement: "unavailable",
      metricSampling: "unavailable",
      mode: "unavailable",
      observedPressureTermination: "disabled",
      releaseQualified: false,
      sourceCandidate: false,
    },
    cleanupUnknownTrees: 0,
    fencedTrees: 0,
    nextStep: "verify_native_host",
    observations: {
      cpuTimeMilliseconds: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      fileDescriptorCount: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      ioReadBytes: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      ioWriteBytes: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      observedPeakRssBytes: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      processCount: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      rssBytes: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      treeCount: 0,
    },
    pressure: "warning",
    supervision: { trackedTrees: 0, watcherFibers: 0 },
  },
  profile: "default",
  startedAt: "2026-08-10T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v5",
    schemaVersion: 5,
  },
});

const makeFixture = async (): Promise<{
  readonly input: Omit<LocalServerInput, "executeControlRequest">;
  readonly paths: ResolvedProfilePaths;
}> => {
  const root = await mkdtemp(join(tmpdir(), "m-l-"));
  roots.add(root);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  await mkdir(location.runtimeDirectory, { mode: 0o700, recursive: true });
  const token = randomBytes(32).toString("base64url");
  await writeFile(location.credentialPath, `${token}\n`, { mode: 0o600 });
  const paths: ResolvedProfilePaths = {
    connectionDescriptorPath: location.connectionDescriptorPath,
    credentialPath: location.credentialPath,
    databasePath: join(location.runtimeDirectory, "maia.sqlite"),
    endpointAddress: location.endpointAddress,
    lockPath: location.lockPath,
    observabilityPath: join(location.runtimeDirectory, "events.ndjson"),
    profile: "default",
    runtimeDirectory: location.runtimeDirectory,
    stateDirectory: location.runtimeDirectory,
    transport: location.transport,
  };
  return {
    input: {
      localCredential: token,
      paths,
      requestForce: Effect.void,
      requestStop: Effect.void,
      status: () => Effect.succeed(fixtureStatus()),
    },
    paths,
  };
};

const connectStalledSocket = (address: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(address);
    const onError = (error: Error): void => {
      socket.off("connect", onConnect);
      reject(error);
    };
    const onConnect = (): void => {
      socket.off("error", onError);
      socket.on("error", () => socket.destroy());
      socket.resume();
      resolve(socket);
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });

const waitForSocketClose = (socket: Socket): Promise<void> =>
  socket.destroyed
    ? Promise.resolve()
    : new Promise((resolve) => socket.once("close", resolve));

const exchangeFrame = (address: string, value: unknown): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(address);
    let bytes = Buffer.alloc(0);
    socket.once("connect", () => socket.write(encodeFrame(value)));
    socket.on("data", (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      try {
        const decoded = decodeSingleFrame(bytes);
        if (decoded.state !== "complete") return;
        socket.destroy();
        resolve(decoded.value);
      } catch (error) {
        socket.destroy();
        reject(
          error instanceof Error
            ? error
            : new Error("Local response framing failed."),
        );
      }
    });
    socket.once("error", reject);
  });

const writeThenDisconnect = (address: string, value: unknown): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(address);
    socket.once("connect", () => {
      socket.write(encodeFrame(value), () => {
        socket.destroy();
        resolve();
      });
    });
    socket.once("error", reject);
  });

const projectListResult: LocalNodeSuccessResult = {
  items: [],
  method: "project.list",
};

const receiptListAuthenticatedRequest = (
  messageId: string,
  token: string,
  parameters: Record<string, unknown>,
) => ({
  authentication: {
    scheme: "maia.local.bearer/v1",
    token,
  },
  request: {
    kind: "request",
    messageId,
    payload: {
      method: "receipt.list",
      parameters,
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  },
});

const exchangeReceiptList = (
  address: string,
  input: {
    readonly messageId: string;
    readonly parameters: Record<string, unknown>;
    readonly token: string;
  },
) =>
  exchangeFrame(
    address,
    receiptListAuthenticatedRequest(
      input.messageId,
      input.token,
      input.parameters,
    ),
  ).then((response) => localNodeResponseEnvelopeSchema.parse(response));

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

describe("LocalServer admission", () => {
  it("routes authenticated installed inventory as a correlated ordinary non-mutation", async () => {
    const fixture = await makeFixture();
    const previousTestMode = process.env.MAIA_NODE_TEST_MODE;
    const previousDrop = process.env.MAIA_NODE_TEST_DROP_MUTATION_RESPONSE;
    process.env.MAIA_NODE_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_DROP_MUTATION_RESPONSE = "1";
    const calls: {
      readonly commandId: string;
      readonly method: string;
    }[] = [];
    const result: InstalledHarnessListResult = {
      items: [
        {
          authorized: false,
          detected: true,
          displayName: "Codex",
          harnessId: "codex",
          selected: false,
          status: "detected",
        },
        {
          authorized: false,
          detected: false,
          displayName: "Cursor",
          harnessId: "cursor",
          reason: "executable_not_found",
          selected: false,
          status: "not_detected",
        },
        {
          authorized: false,
          detected: false,
          displayName: "Grok",
          harnessId: "grok",
          reason: "executable_not_found",
          selected: false,
          status: "not_detected",
        },
        {
          authorized: false,
          detected: false,
          displayName: "Mistral Vibe",
          harnessId: "mistral-vibe",
          reason: "executable_not_found",
          selected: false,
          status: "not_detected",
        },
        {
          authorized: false,
          detected: false,
          displayName: "Pi",
          harnessId: "pi",
          reason: "executable_not_found",
          selected: false,
          status: "not_detected",
        },
      ],
      method: "harness.installed.list",
      schemaVersion: 2,
    };
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const server = yield* LocalServer;
            yield* server.listen({
              ...fixture.input,
              executeControlRequest: (request, commandId) => {
                calls.push({ commandId, method: request.method });
                return Effect.succeed(result);
              },
            });
            const messageId = "inventory_ipc_correlation_01";
            const response = localNodeResponseEnvelopeSchema.parse(
              yield* Effect.promise(() =>
                exchangeFrame(fixture.paths.endpointAddress, {
                  authentication: {
                    scheme: "maia.local.bearer/v1",
                    token: fixture.input.localCredential,
                  },
                  request: {
                    kind: "request",
                    messageId,
                    payload: {
                      method: "harness.installed.list",
                      parameters: {},
                    },
                    protocolVersion: MAIA_PROTOCOL_VERSION,
                  },
                }),
              ),
            );
            expect(response.correlationId).toBe(messageId);
            expect(response.payload).toEqual({ ok: true, result });

            const invalid = localNodeResponseEnvelopeSchema.parse(
              yield* Effect.promise(() =>
                exchangeFrame(fixture.paths.endpointAddress, {
                  authentication: {
                    scheme: "maia.local.bearer/v1",
                    token: fixture.input.localCredential,
                  },
                  request: {
                    kind: "request",
                    messageId: "inventory_ipc_excess_01",
                    payload: {
                      method: "harness.installed.list",
                      parameters: { executable: "/must-not-be-accepted" },
                    },
                    protocolVersion: MAIA_PROTOCOL_VERSION,
                  },
                }),
              ),
            );
            expect(invalid.payload).toMatchObject({
              error: { code: "frame_invalid" },
              ok: false,
            });
          }),
        ).pipe(Effect.provide(LocalServer.layer)),
      );
      expect(calls).toEqual([
        {
          commandId: "inventory_ipc_correlation_01",
          method: "harness.installed.list",
        },
      ]);
      await expect(
        access(
          join(
            fixture.paths.runtimeDirectory,
            "mutation-response-drop.barrier",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (previousTestMode === undefined)
        delete process.env.MAIA_NODE_TEST_MODE;
      else process.env.MAIA_NODE_TEST_MODE = previousTestMode;
      if (previousDrop === undefined)
        delete process.env.MAIA_NODE_TEST_DROP_MUTATION_RESPONSE;
      else process.env.MAIA_NODE_TEST_DROP_MUTATION_RESPONSE = previousDrop;
    }
  });

  it("interrupts installed inventory when the authenticated peer disconnects", async () => {
    const fixture = await makeFixture();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const started = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const server = yield* LocalServer;
          yield* server.listen({
            ...fixture.input,
            executeControlRequest: () =>
              Deferred.succeed(started, true).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
              ),
          });
          yield* Effect.promise(() =>
            writeThenDisconnect(fixture.paths.endpointAddress, {
              authentication: {
                scheme: "maia.local.bearer/v1",
                token: fixture.input.localCredential,
              },
              request: {
                kind: "request",
                messageId: "inventory_ipc_disconnect_01",
                payload: {
                  method: "harness.installed.list",
                  parameters: {},
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              },
            }),
          );
          yield* Deferred.await(started);
          expect(
            yield* Deferred.await(interrupted).pipe(Effect.timeout("1 second")),
          ).toBe(true);
        }),
      ).pipe(Effect.provide(LocalServer.layer)),
    );
  });

  it("reports a late EPIPE after the response callback without escaping", async () => {
    const socket = new Socket();
    Object.assign(socket, {
      end: (_chunk: Uint8Array, callback: () => void): Socket => {
        callback();
        queueMicrotask(() => {
          socket.emit(
            "error",
            Object.assign(new Error("broken pipe"), { code: "EPIPE" }),
          );
          socket.emit("close");
        });
        return socket;
      },
    });

    await expect(
      Effect.runPromise(writeResponseFrame(socket, { ok: true })),
    ).rejects.toMatchObject({ code: "transport_failed", retryable: false });
    await new Promise((resolve) => setImmediate(resolve));

    expect(socket.listenerCount("error")).toBe(0);
    expect(socket.listenerCount("close")).toBe(0);
  });

  it("records handled response-write loss without rejecting the request", async () => {
    const socket = new Socket();
    Object.assign(socket, {
      end: (_chunk: Uint8Array, callback: () => void): Socket => {
        callback();
        queueMicrotask(() => {
          socket.emit(
            "error",
            Object.assign(new Error("broken pipe"), { code: "EPIPE" }),
          );
          socket.emit("close");
        });
        return socket;
      },
    });
    const logMessages: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logMessages.push(message);
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* writeHandledResponse(socket, { ok: true });
        const snapshots = yield* Metric.snapshot;
        const losses = snapshots.find(
          ({ id }) => id === "maia_node_response_transport_losses_total",
        );
        const rejected = snapshots.find(
          ({ id }) => id === "maia_node_rejected_requests_total",
        );
        expect(losses?.type).toBe("Frequency");
        if (losses?.type !== "Frequency") {
          return yield* Effect.die("missing response-transport-loss metric");
        }
        expect(losses.state.occurrences.get("transport_failed")).toBe(1);
        expect(rejected).toBeUndefined();
      }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    );

    expect(logMessages).toEqual([
      [
        "maia.node.ipc_response_transport_failed",
        new Map<string, unknown>([["code", "transport_failed"]]),
      ],
    ]);
    expect(JSON.stringify(logMessages)).not.toMatch(/auth|token|bearer/iu);
  });

  it("absorbs a later EPIPE after deferred response-write success", async () => {
    const socket = new Socket();
    Object.assign(socket, {
      end: (_chunk: Uint8Array, callback: () => void): Socket => {
        callback();
        return socket;
      },
    });
    const uncaught: Error[] = [];
    const onUncaught = (error: Error): void => {
      uncaught.push(error);
    };
    process.on("uncaughtException", onUncaught);
    try {
      await expect(
        Effect.runPromise(writeResponseFrame(socket, { ok: true })),
      ).resolves.toBe(true);
      expect(socket.listenerCount("error")).toBeGreaterThan(0);
      socket.emit(
        "error",
        Object.assign(new Error("broken pipe"), { code: "EPIPE" }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(uncaught).toEqual([]);
      socket.emit("close");
      expect(socket.listenerCount("error")).toBe(0);
      expect(socket.listenerCount("close")).toBe(0);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("fails request-path write immediately when the peer closes", async () => {
    const socket = new Socket();
    Object.assign(socket, {
      end: (): Socket => {
        queueMicrotask(() => {
          socket.emit("close");
        });
        return socket;
      },
    });
    const startedAt = performance.now();

    const result = await Effect.runPromise(
      Effect.result(writeFrame(socket, { ok: true })),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed", retryable: true },
    });
    expect(performance.now() - startedAt).toBeLessThan(200);
  });

  it("records a handled stalled response write as transport loss, not rejection", async () => {
    const socket = {
      destroy: () => socket,
      destroyed: false,
      end: () => socket,
      off: () => socket,
      on: () => socket,
      once: () => socket,
    } as unknown as Socket;
    const logMessages: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logMessages.push(message);
    });
    const startedAt = performance.now();

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* writeHandledResponse(socket, { ok: true });
        const snapshots = yield* Metric.snapshot;
        const losses = snapshots.find(
          ({ id }) => id === "maia_node_response_transport_losses_total",
        );
        const rejected = snapshots.find(
          ({ id }) => id === "maia_node_rejected_requests_total",
        );
        expect(losses?.type).toBe("Frequency");
        if (losses?.type !== "Frequency") {
          return yield* Effect.die("missing response-transport-loss metric");
        }
        expect(losses.state.occurrences.get("deadline_exceeded")).toBe(1);
        expect(rejected).toBeUndefined();
      }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    );

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(900);
    expect(performance.now() - startedAt).toBeLessThan(2000);
    expect(logMessages).toEqual([
      [
        "maia.node.ipc_response_transport_failed",
        new Map<string, unknown>([["code", "deadline_exceeded"]]),
      ],
    ]);
  });

  it("bounds stalled response-write admission", async () => {
    const socket = {
      destroy: () => socket,
      end: () => socket,
      off: () => socket,
      on: () => socket,
      once: () => socket,
    } as unknown as Socket;
    const startedAt = performance.now();

    const result = await Effect.runPromise(
      Effect.result(writeFrame(socket, { ok: true })),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "deadline_exceeded", retryable: true },
    });
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(900);
    expect(performance.now() - startedAt).toBeLessThan(2000);
  });

  it(
    "keeps authenticated control available behind eight stalled ordinary sockets",
    { timeout: 10_000 },
    async () => {
      const fixture = await makeFixture();
      const hostileSockets: Socket[] = [];
      let controlCompletedAt = Number.POSITIVE_INFINITY;
      let forceRequested = false;
      const startedAt = performance.now();

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const stopped = yield* Deferred.make<true>();
            const server = yield* LocalServer;
            yield* server.listen({
              ...fixture.input,
              executeControlRequest: () => Effect.succeed(projectListResult),
              requestForce: Effect.sync(() => {
                forceRequested = true;
              }),
              requestStop: Deferred.succeed(stopped, true),
            });
            hostileSockets.push(
              ...(yield* Effect.promise(() =>
                Promise.all(
                  Array.from({ length: 8 }, () =>
                    connectStalledSocket(fixture.paths.endpointAddress),
                  ),
                ),
              )),
            );
            expect(hostileSockets.every((socket) => !socket.destroyed)).toBe(
              true,
            );
            const client = createLocalNodeClient(
              createLocalNodeTransport({
                controlEndpoint: {
                  address: join(fixture.paths.runtimeDirectory, "control.sock"),
                  transport: fixture.paths.transport,
                },
                credentialPath: fixture.paths.credentialPath,
                endpoint: {
                  address: fixture.paths.endpointAddress,
                  transport: fixture.paths.transport,
                },
              }),
            );

            const status = yield* Effect.promise(() =>
              client.status({ messageId: "hostile_control_status" }),
            );
            expect(status.method).toBe("node.status");
            const shutdown = yield* Effect.promise(() =>
              client.shutdown({ messageId: "hostile_control_shutdown" }),
            );
            expect(shutdown).toEqual({
              accepted: true,
              method: "node.shutdown",
            });
            controlCompletedAt = performance.now();
            yield* Deferred.await(stopped);
          }),
        ).pipe(Effect.provide(LocalServer.layer)),
      );

      expect(hostileSockets).toHaveLength(8);
      await Promise.all(hostileSockets.map(waitForSocketClose));
      expect(hostileSockets.every((socket) => socket.destroyed)).toBe(true);
      expect(controlCompletedAt - startedAt).toBeLessThan(1000);
      expect(forceRequested).toBe(false);
      expect(performance.now() - startedAt).toBeLessThan(8000);
    },
  );

  it("reserves control capacity while ordinary work is saturated", async () => {
    const fixture = await makeFixture();
    const started = Promise.withResolvers<true>();
    let active = 0;
    let maximumActive = 0;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const release = yield* Deferred.make<true>();
          const server = yield* LocalServer;
          yield* server.listen({
            ...fixture.input,
            executeControlRequest: () =>
              Effect.gen(function* () {
                active += 1;
                maximumActive = Math.max(maximumActive, active);
                if (active === 6) started.resolve(true);
                yield* Deferred.await(release);
                active -= 1;
                return projectListResult;
              }),
          });
          const client = createLocalNodeClient(
            createLocalNodeTransport({
              controlEndpoint: {
                address: join(fixture.paths.runtimeDirectory, "control.sock"),
                transport: fixture.paths.transport,
              },
              credentialPath: fixture.paths.credentialPath,
              endpoint: {
                address: fixture.paths.endpointAddress,
                transport: fixture.paths.transport,
              },
            }),
          );
          const ordinaryOnlyClient = createLocalNodeClient(
            createLocalNodeTransport({
              credentialPath: fixture.paths.credentialPath,
              endpoint: {
                address: fixture.paths.endpointAddress,
                transport: fixture.paths.transport,
              },
            }),
          );
          const legacyStatus = yield* Effect.promise(() =>
            ordinaryOnlyClient.status({ messageId: "legacy_direct_status" }),
          );
          expect(legacyStatus.method).toBe("node.status");
          const controlOnlyClient = createLocalNodeClient(
            createLocalNodeTransport({
              credentialPath: fixture.paths.credentialPath,
              endpoint: {
                address: join(fixture.paths.runtimeDirectory, "control.sock"),
                transport: fixture.paths.transport,
              },
            }),
          );
          const misdirected = yield* Effect.promise(() =>
            controlOnlyClient
              .listProjects(
                { afterCursor: "0", limit: 1 },
                { messageId: "misdirected_ordinary" },
              )
              .then(
                () => false,
                (error: unknown) => error,
              ),
          );
          expect(misdirected).toMatchObject({
            remoteError: { code: "frame_invalid", retryable: false },
          });
          const held = Array.from({ length: 6 }, (_, index) =>
            client.listProjects(
              { afterCursor: "0", limit: 1 },
              { messageId: `ordinary_held_${String(index)}` },
            ),
          );

          yield* Effect.promise(() => started.promise);
          const status = yield* Effect.promise(() =>
            client.status({ messageId: "reserved_status" }),
          );
          expect(status.method).toBe("node.status");
          const shutdown = yield* Effect.promise(() =>
            client.shutdown({ messageId: "reserved_shutdown" }),
          );
          expect(shutdown).toEqual({ accepted: true, method: "node.shutdown" });
          const saturated = yield* Effect.promise(() =>
            client
              .listProjects(
                { afterCursor: "0", limit: 1 },
                { messageId: "ordinary_saturated" },
              )
              .then(
                () => false,
                (error: unknown) => error,
              ),
          );
          expect(active).toBe(6);
          expect(maximumActive).toBe(6);

          yield* Deferred.succeed(release, true);
          yield* Effect.promise(() => Promise.all(held));
          expect(active).toBe(0);
          expect(saturated).toMatchObject({
            remoteError: { code: "saturated", retryable: true },
          });
        }),
      ).pipe(Effect.provide(LocalServer.layer)),
    );
  });

  it("admits authenticated receipt.list and rejects auth, control-misdirect, and unknown methods", async () => {
    const fixture = await makeFixture();
    const calls: string[] = [];
    const result = {
      items: [
        {
          commandId: "command_01",
          createdAt: "2026-08-15T12:00:00.000Z",
          method: "project.register",
          receiptId: "receipt_01",
          state: "succeeded",
          target: { id: "project_01", type: "project" },
        },
      ],
      method: "receipt.list",
    } as const;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const server = yield* LocalServer;
          yield* server.listen({
            ...fixture.input,
            executeControlRequest: (request) => {
              calls.push(request.method);
              return Effect.succeed(result);
            },
          });
          const ordinary = fixture.paths.endpointAddress;
          const token = fixture.input.localCredential;
          const success = yield* Effect.promise(() =>
            exchangeReceiptList(ordinary, {
              messageId: "receipt_list_ipc_ok",
              parameters: { limit: 8, method: "project.register" },
              token,
            }),
          );
          expect(success.correlationId).toBe("receipt_list_ipc_ok");
          expect(success.payload).toEqual({ ok: true, result });
          const unauthorized = yield* Effect.promise(() =>
            exchangeReceiptList(ordinary, {
              messageId: "receipt_list_ipc_auth",
              parameters: { limit: 8 },
              token: "x".repeat(43),
            }),
          );
          expect(unauthorized.payload).toMatchObject({
            error: { code: "authentication_failed" },
            ok: false,
          });
          const misdirected = yield* Effect.promise(() =>
            exchangeReceiptList(
              join(fixture.paths.runtimeDirectory, "control.sock"),
              {
                messageId: "receipt_list_ipc_control",
                parameters: { limit: 8 },
                token,
              },
            ),
          );
          expect(misdirected.payload).toMatchObject({
            error: { code: "frame_invalid" },
            ok: false,
          });
          const unknownMethod = yield* Effect.promise(() =>
            exchangeReceiptList(ordinary, {
              messageId: "receipt_list_ipc_foo_bar",
              parameters: { limit: 8, method: "foo.bar" },
              token,
            }),
          );
          const notAMethod = yield* Effect.promise(() =>
            exchangeReceiptList(ordinary, {
              messageId: "receipt_list_ipc_not_a_method",
              parameters: { limit: 8, method: "not.a.method" },
              token,
            }),
          );
          const nonReceiptMethod = yield* Effect.promise(() =>
            exchangeReceiptList(ordinary, {
              messageId: "receipt_list_ipc_node_status",
              parameters: { limit: 8, method: "node.status" },
              token,
            }),
          );
          expect(unknownMethod.payload).toMatchObject({
            error: { code: "frame_invalid" },
            ok: false,
          });
          expect(notAMethod.payload).toMatchObject({
            error: { code: "frame_invalid" },
            ok: false,
          });
          expect(nonReceiptMethod.payload).toMatchObject({
            error: { code: "frame_invalid" },
            ok: false,
          });
        }),
      ).pipe(Effect.provide(LocalServer.layer)),
    );
    expect(calls).toEqual(["receipt.list"]);
  });

  it("passes auxiliary credentials to an attached Session mailbox method and wipes them after execution", async () => {
    const fixture = await makeFixture();
    const rawCredential = randomBytes(32);
    let observed: Uint8Array | undefined;
    let observedMethod: string | undefined;
    const result: LocalNodeSuccessResult = {
      actorId: "actor_local_user",
      allowedActions: ["context.show"],
      attachmentUsed: true,
      contextRevision: "1",
      expiresAt: "2026-08-21T13:15:00.000Z",
      issuedAt: "2026-08-21T13:00:00.000Z",
      method: "context.show",
      principal: { id: "session_local_server", kind: "session" },
      related: {
        sessionId: "session_local_server",
        workspaceId: "workspace_local_server",
      },
      schemaVersion: "maia.invocation-context/v1",
    };
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const server = yield* LocalServer;
          yield* server.listen({
            ...fixture.input,
            executeControlRequest: (request, _commandId, credential) => {
              observed = credential;
              observedMethod = request.method;
              return Effect.succeed(result);
            },
          });
          const response = localNodeResponseEnvelopeSchema.parse(
            yield* Effect.promise(() =>
              exchangeFrame(fixture.paths.endpointAddress, {
                authentication: {
                  scheme: "maia.local.bearer/v1",
                  token: fixture.input.localCredential,
                },
                invocationAuthentication: {
                  credential: rawCredential.toString("base64url"),
                  scheme: "maia.invocation-attachment/v1",
                },
                request: {
                  kind: "request",
                  messageId: "request_attached_session_inbox",
                  payload: { method: "session.inbox.check", parameters: {} },
                  protocolVersion: MAIA_PROTOCOL_VERSION,
                },
              }),
            ),
          );
          expect(response.payload).toEqual({ ok: true, result });
        }),
      ).pipe(Effect.provide(LocalServer.layer)),
    );
    expect(observedMethod).toBe("session.inbox.check");
    expect(observed).toBeDefined();
    expect(observed === undefined ? [] : [...observed]).toEqual(
      Array.from({ length: 32 }, () => 0),
    );
  });

  it("rejects auxiliary authentication before non-context execution", async () => {
    const fixture = await makeFixture();
    let calls = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const server = yield* LocalServer;
          yield* server.listen({
            ...fixture.input,
            executeControlRequest: () => {
              calls += 1;
              return Effect.succeed(projectListResult);
            },
          });
          const response = localNodeResponseEnvelopeSchema.parse(
            yield* Effect.promise(() =>
              exchangeFrame(fixture.paths.endpointAddress, {
                authentication: {
                  scheme: "maia.local.bearer/v1",
                  token: fixture.input.localCredential,
                },
                invocationAuthentication: {
                  credential: randomBytes(32).toString("base64url"),
                  scheme: "maia.invocation-attachment/v1",
                },
                request: {
                  kind: "request",
                  messageId: "request_attached_wrong_method",
                  payload: {
                    method: "harness.installed.list",
                    parameters: {},
                  },
                  protocolVersion: MAIA_PROTOCOL_VERSION,
                },
              }),
            ),
          );
          expect(response.payload).toMatchObject({
            error: { code: "authentication_failed" },
            ok: false,
          });
          const invalidPrimary = localNodeResponseEnvelopeSchema.parse(
            yield* Effect.promise(() =>
              exchangeFrame(fixture.paths.endpointAddress, {
                authentication: {
                  scheme: "maia.local.bearer/v1",
                  token: randomBytes(32).toString("base64url"),
                },
                invocationAuthentication: {
                  credential: randomBytes(32).toString("base64url"),
                  scheme: "maia.invocation-attachment/v1",
                },
                request: {
                  kind: "request",
                  messageId: "request_attached_invalid_primary",
                  payload: { method: "context.show", parameters: {} },
                  protocolVersion: MAIA_PROTOCOL_VERSION,
                },
              }),
            ),
          );
          expect(invalidPrimary.payload).toMatchObject({
            error: { code: "authentication_failed" },
            ok: false,
          });
        }),
      ).pipe(Effect.provide(LocalServer.layer)),
    );
    expect(calls).toBe(0);
  });
});
