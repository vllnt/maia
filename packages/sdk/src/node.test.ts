import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/local-ipc";
import {
  LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
  LOCAL_NODE_FRAME_HEADER_BYTES,
  LOCAL_NODE_MAX_FRAME_CHUNKS,
  LOCAL_NODE_TOKEN_LENGTH,
  type LocalNodeAuthenticatedRequest,
  localNodeAuthenticatedRequestSchema,
  type LocalNodeEndpoint,
  MAIA_PROTOCOL_VERSION,
  MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES,
  MAX_LOCAL_NODE_FRAME_BYTES,
} from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "./index.js";
import { createLocalNodeTransportChannels } from "./local-transport-channels.js";
import { connectLocalNode, createLocalNodeTransport } from "./node.js";

type Fixture = {
  readonly credentialPath: string;
  readonly endpoint: LocalNodeEndpoint;
  readonly root: string;
  readonly token: string;
};

type ServerBehavior =
  "drop" | "fragmented" | "hold" | "oversized" | "terminal-read" | "trailing";

type FixtureServer = {
  readonly close: () => Promise<void>;
  readonly requests: readonly LocalNodeAuthenticatedRequest[];
  readonly requestsReady: Promise<boolean>;
  readonly setBehavior: (behavior?: ServerBehavior) => void;
  readonly waitForClosedConnections: (minimum: number) => Promise<boolean>;
  readonly waitForRequests: (minimum: number) => Promise<boolean>;
};

type CountWaiter = {
  readonly minimum: number;
  readonly resolve: (value: boolean) => void;
};

type FrameState = {
  chunks: number;
  frame: Buffer;
};

const EXPECTED_MAX_IN_FLIGHT_REQUESTS = 8;
const FIFO_REJECTION_BUDGET_MS = 1000;
const FIFO_SAFETY_RELEASE_MS = 2000;
const REQUEST_DEADLINE_LOWER_BOUND_MS = 4500;
const REQUEST_DEADLINE_PROOF_MS = 7500;
const SOCKET_CLOSE_PROOF_MS = 2000;

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
  milliseconds: number,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Fixture deadline expired."));
    }, milliseconds);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const waitForCount = (
  waiters: CountWaiter[],
  current: number,
  minimum: number,
): Promise<boolean> => {
  if (current >= minimum) return Promise.resolve(true);
  const waiter = Promise.withResolvers<boolean>();
  waiters.push({ minimum, resolve: waiter.resolve });
  return waiter.promise;
};

const notifyCount = (waiters: CountWaiter[], current: number): void => {
  const pending = waiters.splice(0);
  pending.forEach((waiter) => {
    if (current >= waiter.minimum) waiter.resolve(true);
    else waiters.push(waiter);
  });
};

type FrameResult =
  | { readonly state: "complete"; readonly value: unknown }
  | { readonly state: "incomplete" };

const createFixture = async (): Promise<Fixture> => {
  const root = await mkdtemp(join(tmpdir(), "maia-sdk-"));
  if (process.platform !== "win32") await chmod(root, 0o700);
  const token = randomBytes(32).toString("base64url");
  assert.equal(token.length, LOCAL_NODE_TOKEN_LENGTH);
  const credentialPath = join(root, "auth.token");
  await writeFile(credentialPath, `${token}\n`, { flag: "wx", mode: 0o600 });
  if (process.platform !== "win32") await chmod(credentialPath, 0o600);
  const address =
    process.platform === "win32"
      ? `\\\\.\\pipe\\maia-${randomBytes(8).toString("hex")}`
      : join(root, "node.sock");
  return {
    credentialPath,
    endpoint: {
      address,
      transport: process.platform === "win32" ? "windows-pipe" : "unix",
    },
    root,
    token,
  };
};

type DiscoveryFixture = {
  readonly location: LocalNodeProfileLocation;
  readonly root: string;
};

const createDiscoveryFixture = async (): Promise<DiscoveryFixture> => {
  const root = await mkdtemp(join(tmpdir(), "m-d-"));
  if (process.platform !== "win32") await chmod(root, 0o700);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  await mkdir(location.runtimeDirectory, { mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(location.runtimeDirectory, 0o700);
  }
  return { location, root };
};

const prepareDiscoveryFixture = async (
  behavior?: ServerBehavior,
): Promise<{ readonly fixture: Fixture; readonly server: FixtureServer }> => {
  const discovery = await createDiscoveryFixture();
  const token = randomBytes(32).toString("base64url");
  const fixture: Fixture = {
    credentialPath: discovery.location.credentialPath,
    endpoint: {
      address: discovery.location.endpointAddress,
      transport: discovery.location.transport,
    },
    root: discovery.root,
    token,
  };
  await writeFile(fixture.credentialPath, `${token}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const server = await startServer(fixture, behavior);
  const descriptor = {
    credentialPath: fixture.credentialPath,
    endpoint: fixture.endpoint,
    instanceId: "fixture_instance_01",
    kind: "maia.node.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    startedAt: "2026-08-09T00:00:00.000Z",
  } as const;
  await writeFile(
    discovery.location.connectionDescriptorPath,
    `${JSON.stringify(descriptor)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return { fixture, server };
};

const encodeFrame = (value: unknown): Buffer => {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const frame = Buffer.alloc(
    LOCAL_NODE_FRAME_HEADER_BYTES + payload.byteLength,
  );
  frame.writeUInt32BE(payload.byteLength, 0);
  payload.copy(frame, LOCAL_NODE_FRAME_HEADER_BYTES);
  return frame;
};

const consumeFrame = (state: FrameState, chunk: Buffer): FrameResult => {
  state.chunks += 1;
  const nextBytes = state.frame.byteLength + chunk.byteLength;
  if (
    state.chunks > LOCAL_NODE_MAX_FRAME_CHUNKS ||
    nextBytes > MAX_LOCAL_NODE_FRAME_BYTES + LOCAL_NODE_FRAME_HEADER_BYTES
  ) {
    throw new Error("Fixture request exceeded its bounds.");
  }
  state.frame = Buffer.concat([state.frame, chunk], nextBytes);
  if (state.frame.byteLength < LOCAL_NODE_FRAME_HEADER_BYTES) {
    return { state: "incomplete" };
  }
  const payloadBytes = state.frame.readUInt32BE(0);
  const expectedBytes = LOCAL_NODE_FRAME_HEADER_BYTES + payloadBytes;
  if (payloadBytes > MAX_LOCAL_NODE_FRAME_BYTES) {
    throw new Error("Fixture request exceeded the frame bound.");
  }
  if (state.frame.byteLength < expectedBytes) {
    return { state: "incomplete" };
  }
  if (state.frame.byteLength !== expectedBytes) {
    throw new Error("Fixture request contained trailing bytes.");
  }
  return {
    state: "complete",
    value: JSON.parse(
      state.frame.subarray(LOCAL_NODE_FRAME_HEADER_BYTES).toString("utf8"),
    ) as unknown,
  };
};

const readFrame = (socket: Socket): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const state: FrameState = { chunks: 0, frame: Buffer.alloc(0) };
    const cleanup = (): void => {
      socket.off("close", onClose);
      socket.off("data", onData);
      socket.off("error", onError);
    };
    const onClose = (): void => {
      cleanup();
      reject(new Error("Fixture connection closed before a request arrived."));
    };
    const onData = (chunk: Buffer): void => {
      try {
        const result = consumeFrame(state, chunk);
        if (result.state === "incomplete") return;
        cleanup();
        resolve(result.value);
      } catch (error) {
        cleanup();
        reject(
          error instanceof Error
            ? error
            : new Error("Fixture request decoding failed."),
        );
      }
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    socket.once("close", onClose);
    socket.on("data", onData);
    socket.once("error", onError);
  });

const statusResponse = (request: LocalNodeAuthenticatedRequest) => ({
  correlationId: request.request.messageId,
  kind: "response" as const,
  messageId: "fixture_response_01",
  payload: {
    ok: true as const,
    result: {
      instanceId: "fixture_instance_01",
      lifecycle: "ready" as const,
      method: "node.status" as const,
      pid: process.pid,
      processResources: {
        activeTrees: 0,
        admission: {
          availableTrees: 128,
          capacity: 128,
          queuedSpawns: 0,
          state: "available" as const,
          usedTrees: 0,
        },
        capability: {
          hardLimitEnforcement: "unavailable" as const,
          metricSampling: "host_sampled" as const,
          mode: "macos_cooperative" as const,
          observedPressureTermination: "disabled" as const,
          releaseQualified: false as const,
          sourceCandidate: true as const,
        },
        cleanupUnknownTrees: 0,
        fencedTrees: 0,
        nextStep: "none" as const,
        observations: {
          cpuTimeMilliseconds: {
            availableTrees: 0,
            budget: "declared_per_tree_limit" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          fileDescriptorCount: {
            availableTrees: 0,
            budget: "unavailable_not_declared" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          ioReadBytes: {
            availableTrees: 0,
            budget: "unavailable_not_declared" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          ioWriteBytes: {
            availableTrees: 0,
            budget: "unavailable_not_declared" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          observedPeakRssBytes: {
            availableTrees: 0,
            budget: "declared_per_tree_limit" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          processCount: {
            availableTrees: 0,
            budget: "declared_per_tree_limit" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          rssBytes: {
            availableTrees: 0,
            budget: "declared_per_tree_limit" as const,
            state: "unavailable" as const,
            unavailableTrees: 0,
            warningTrees: 0,
          },
          treeCount: 0,
        },
        pressure: "healthy" as const,
        supervision: { trackedTrees: 0, watcherFibers: 0 },
      },
      profile: "default",
      startedAt: "2026-08-09T00:00:00.000Z",
      storage: {
        integrity: "ok" as const,
        journalMode: "wal" as const,
        schemaTag: "maia.node-storage/v2",
        schemaVersion: 2,
      },
    },
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const terminalReadResponse = (request: LocalNodeAuthenticatedRequest) => {
  const payload = request.request.payload;
  if (payload.method !== "terminal.read") {
    throw new Error("Terminal fixture received the wrong request method.");
  }
  return {
    correlationId: request.request.messageId,
    kind: "response" as const,
    messageId: "fixture_terminal_read_response_01",
    payload: {
      ok: true as const,
      result: {
        headChunkCursor: "0",
        items: [],
        method: "terminal.read" as const,
        terminalId: payload.parameters.terminalId,
      },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  };
};

const respond = (
  socket: Socket,
  request: LocalNodeAuthenticatedRequest,
  behavior?: ServerBehavior,
): void => {
  if (behavior === "hold") return;
  if (behavior === "drop") {
    socket.destroy();
    return;
  }
  if (behavior === "oversized") {
    const header = Buffer.alloc(LOCAL_NODE_FRAME_HEADER_BYTES);
    header.writeUInt32BE(MAX_LOCAL_NODE_FRAME_BYTES + 1);
    socket.end(header);
    return;
  }
  const frame = encodeFrame(
    behavior === "terminal-read"
      ? terminalReadResponse(request)
      : statusResponse(request),
  );
  if (behavior === "fragmented") {
    socket.write(frame.subarray(0, 2));
    socket.write(frame.subarray(2, 11));
    socket.end(frame.subarray(11));
    return;
  }
  socket.end(
    behavior === "trailing" ? Buffer.concat([frame, Buffer.of(0)]) : frame,
  );
};

const closeServer = async (
  server: Server,
  sockets: ReadonlySet<Socket>,
): Promise<void> => {
  sockets.forEach((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
};

const listen = async (server: Server, fixture: Fixture): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(fixture.endpoint.address);
  });
  if (fixture.endpoint.transport === "unix") {
    await chmod(fixture.endpoint.address, 0o600);
  }
};

const startServer = async (
  fixture: Fixture,
  behavior?: ServerBehavior,
  expectedRequests = 1,
): Promise<FixtureServer> => {
  const requests: LocalNodeAuthenticatedRequest[] = [];
  const sockets = new Set<Socket>();
  const closedWaiters: CountWaiter[] = [];
  const requestWaiters: CountWaiter[] = [];
  let closedConnections = 0;
  let currentBehavior = behavior;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      closedConnections += 1;
      notifyCount(closedWaiters, closedConnections);
    });
    void readFrame(socket)
      .then((value) => {
        const request = localNodeAuthenticatedRequestSchema.parse(value);
        requests.push(request);
        notifyCount(requestWaiters, requests.length);
        respond(socket, request, currentBehavior);
      })
      .catch(() => socket.destroy());
  });
  await listen(server, fixture);
  return {
    close: () => closeServer(server, sockets),
    requests,
    requestsReady: waitForCount(
      requestWaiters,
      requests.length,
      expectedRequests,
    ),
    setBehavior: (nextBehavior) => {
      currentBehavior = nextBehavior;
    },
    waitForClosedConnections: (minimum) =>
      waitForCount(closedWaiters, closedConnections, minimum),
    waitForRequests: (minimum) =>
      waitForCount(requestWaiters, requests.length, minimum),
  };
};

const createStatusClient = (fixture: Fixture) =>
  createLocalNodeClient(
    createLocalNodeTransport({
      credentialPath: fixture.credentialPath,
      endpoint: fixture.endpoint,
    }),
  );

const requestStatus = (
  fixture: Fixture,
  signal?: AbortSignal,
  messageId = "sdk_status_01",
) =>
  createStatusClient(fixture).status({
    messageId,
    signal,
  });

type CancellableRequestBatch = {
  readonly controllers: readonly AbortController[];
  readonly requests: readonly Promise<unknown>[];
};

const startCancellableRequestBatch = (
  client: ReturnType<typeof createStatusClient>,
  messagePrefix: string,
): CancellableRequestBatch => {
  const controllers = Array.from(
    { length: EXPECTED_MAX_IN_FLIGHT_REQUESTS },
    () => new AbortController(),
  );
  return {
    controllers,
    requests: controllers.map((controller, index) =>
      client.status({
        messageId: `${messagePrefix}_${String(index)}`,
        signal: controller.signal,
      }),
    ),
  };
};

const cancelAndAssertBatch = async (
  batch: CancellableRequestBatch,
): Promise<void> => {
  batch.controllers.forEach((controller) => {
    controller.abort();
  });
  const outcomes = await Promise.allSettled(batch.requests);
  assert.equal(
    outcomes.every(
      (outcome) =>
        outcome.status === "rejected" &&
        outcome.reason instanceof MaiaClientError &&
        outcome.reason.code === "cancelled",
    ),
    true,
  );
};

const assertClientFailure = async (
  request: Promise<unknown>,
  fixture: Fixture,
  code: MaiaClientError["code"],
): Promise<void> => {
  await assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, code);
    const rendered = `${String(error)} ${String(error.cause)}`;
    assert.equal(rendered.includes(fixture.credentialPath), false);
    assert.equal(rendered.includes(fixture.token), false);
    return true;
  });
};

const assertTransportFailure = (
  request: Promise<unknown>,
  fixture: Fixture,
): Promise<void> => assertClientFailure(request, fixture, "transport_failure");

const assertDiscoveryFailure = async (
  request: Promise<unknown>,
  root: string,
): Promise<void> => {
  await assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.equal(error.message, "The Maia local node could not be discovered.");
    assert.equal(
      `${String(error)} ${String(error.cause)}`.includes(root),
      false,
    );
    return true;
  });
};

const cleanupFixture = async (
  fixture: Fixture,
  server: FixtureServer,
): Promise<void> => {
  await server.close();
  await rm(fixture.root, { force: true, recursive: true });
};

const createFifo = async (path: string): Promise<void> => {
  const result = spawnSync("mkfifo", [path], {
    encoding: "utf8",
    maxBuffer: 64 * 1024,
    timeout: 2000,
  });
  assert.equal(result.error, undefined);
  assert.ok(!result.signal);
  assert.equal(result.status, 0, result.stderr);
  await chmod(path, 0o600);
};

void test("exchanges a validated authenticated request over real local IPC", async () => {
  const fixture = await createFixture();
  const server = await startServer(fixture, "fragmented");
  try {
    const result = await requestStatus(fixture);
    assert.equal(result.method, "node.status");
    assert.equal(result.lifecycle, "ready");
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0]?.authentication.token, fixture.token);
  } finally {
    await cleanupFixture(fixture, server);
  }
});

void test("keeps invalid raw requests out of reserved control admission", () => {
  const selectChannel = createLocalNodeTransportChannels({
    controlEndpoint: { address: "/private/control.sock", transport: "unix" },
    credentialPath: "/private/auth.token",
    endpoint: { address: "/private/node.sock", transport: "unix" },
  });
  const lane = selectChannel({
    kind: "request",
    messageId: "sdk_invalid_control_request",
    payload: { method: "node.status", parameters: { unexpected: true } },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

  assert.equal(lane.channel, "ordinary");
});

void test("routes control and ordinary requests over distinct bounded endpoints", async () => {
  const fixture = await createFixture();
  const controlFixture: Fixture = {
    ...fixture,
    endpoint: {
      address:
        fixture.endpoint.transport === "windows-pipe"
          ? `${fixture.endpoint.address}-control`
          : join(fixture.root, "control.sock"),
      transport: fixture.endpoint.transport,
    },
  };
  const ordinaryServer = await startServer(fixture, "terminal-read");
  const controlServer = await startServer(controlFixture);
  const transport = createLocalNodeTransport({
    controlEndpoint: controlFixture.endpoint,
    credentialPath: fixture.credentialPath,
    endpoint: fixture.endpoint,
  });
  try {
    const client = createLocalNodeClient(transport);
    await client.status({
      messageId: "sdk_control_status",
    });
    const terminalId = "terminal_sdk_transport_01";
    const result = await client.readTerminal(
      { afterChunkCursor: "0", limit: 1, terminalId },
      { messageId: "sdk_ordinary_terminal_read" },
    );
    assert.deepEqual(result, {
      headChunkCursor: "0",
      items: [],
      method: "terminal.read",
      terminalId,
    });
    assert.equal(controlServer.requests.length, 1);
    assert.equal(
      controlServer.requests[0]?.request.payload.method,
      "node.status",
    );
    assert.equal(ordinaryServer.requests.length, 1);
    assert.equal(
      ordinaryServer.requests[0]?.request.payload.method,
      "terminal.read",
    );
    assert.equal(
      ordinaryServer.requests[0]?.authentication.token,
      fixture.token,
    );
  } finally {
    await Promise.all([controlServer.close(), ordinaryServer.close()]);
    await rm(fixture.root, { force: true, recursive: true });
  }
});

void test("keeps control admission independent from saturated ordinary transport", async () => {
  const fixture = await createFixture();
  const controlFixture: Fixture = {
    ...fixture,
    endpoint: {
      address:
        fixture.endpoint.transport === "windows-pipe"
          ? `${fixture.endpoint.address}-control`
          : join(fixture.root, "control.sock"),
      transport: fixture.endpoint.transport,
    },
  };
  const ordinaryServer = await startServer(
    fixture,
    "hold",
    EXPECTED_MAX_IN_FLIGHT_REQUESTS,
  );
  const controlServer = await startServer(controlFixture);
  const transport = createLocalNodeTransport({
    controlEndpoint: controlFixture.endpoint,
    credentialPath: fixture.credentialPath,
    endpoint: fixture.endpoint,
  });
  const controllers = Array.from(
    { length: EXPECTED_MAX_IN_FLIGHT_REQUESTS },
    () => new AbortController(),
  );
  const ordinaryRequests = controllers.map((controller, index) =>
    transport.request(
      {
        kind: "request",
        messageId: `sdk_ordinary_held_${String(index)}`,
        payload: {
          method: "project.list",
          parameters: { afterCursor: "0", limit: 1 },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      },
      { signal: controller.signal },
    ),
  );
  try {
    await withDeadline(ordinaryServer.requestsReady, SOCKET_CLOSE_PROOF_MS);
    const status = await createLocalNodeClient(transport).status({
      messageId: "sdk_control_while_ordinary_saturated",
    });
    assert.equal(status.method, "node.status");
    assert.equal(controlServer.requests.length, 1);
    assert.equal(
      ordinaryServer.requests.length,
      EXPECTED_MAX_IN_FLIGHT_REQUESTS,
    );
  } finally {
    controllers.forEach((controller) => {
      controller.abort();
    });
    await Promise.allSettled(ordinaryRequests);
    await Promise.all([controlServer.close(), ordinaryServer.close()]);
    await rm(fixture.root, { force: true, recursive: true });
  }
});

void test("rejects malformed and identity-mismatched discovery descriptors", async () => {
  const malformed = await createDiscoveryFixture();
  try {
    await writeFile(malformed.location.connectionDescriptorPath, "{}\n", {
      flag: "wx",
      mode: 0o600,
    });
    await assertDiscoveryFailure(
      connectLocalNode({ runtimeRootOverride: malformed.root }),
      malformed.root,
    );
  } finally {
    await rm(malformed.root, { force: true, recursive: true });
  }

  const mismatched = await createDiscoveryFixture();
  try {
    const descriptor = {
      credentialPath: join(mismatched.location.runtimeDirectory, "wrong.token"),
      endpoint: {
        address: mismatched.location.endpointAddress,
        transport: mismatched.location.transport,
      },
      instanceId: "fixture_discovery_mismatch",
      kind: "maia.node.connection",
      lifecycle: "ready",
      lifecycleOwner: "desktop",
      pid: process.pid,
      profile: "default",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      startedAt: "2026-08-09T00:00:00.000Z",
    };
    await writeFile(
      mismatched.location.connectionDescriptorPath,
      `${JSON.stringify(descriptor)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    await assertDiscoveryFailure(
      connectLocalNode({ runtimeRootOverride: mismatched.root }),
      mismatched.root,
    );
  } finally {
    await rm(mismatched.root, { force: true, recursive: true });
  }

  const controlMismatched = await createDiscoveryFixture();
  try {
    const descriptor = {
      controlEndpoint: {
        address: join(
          controlMismatched.location.runtimeDirectory,
          "wrong-control.sock",
        ),
        transport: controlMismatched.location.transport,
      },
      credentialPath: controlMismatched.location.credentialPath,
      descriptorVersion: LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
      endpoint: {
        address: controlMismatched.location.endpointAddress,
        transport: controlMismatched.location.transport,
      },
      instanceId: "fixture_control_endpoint_mismatch",
      kind: "maia.node.connection",
      lifecycle: "ready",
      lifecycleOwner: "desktop",
      pid: process.pid,
      profile: "default",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      startedAt: "2026-08-09T00:00:00.000Z",
    } as const;
    await writeFile(
      controlMismatched.location.connectionDescriptorPath,
      `${JSON.stringify(descriptor)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    await assertDiscoveryFailure(
      connectLocalNode({ runtimeRootOverride: controlMismatched.root }),
      controlMismatched.root,
    );
  } finally {
    await rm(controlMismatched.root, { force: true, recursive: true });
  }
});

void test(
  "rejects symbolic-link, FIFO, and oversized discovery descriptors before IPC",
  { skip: process.platform === "win32" },
  async () => {
    const linked = await createDiscoveryFixture();
    try {
      const target = join(linked.location.runtimeDirectory, "target.json");
      await writeFile(target, "{}\n", { flag: "wx", mode: 0o600 });
      await symlink(target, linked.location.connectionDescriptorPath);
      await assertDiscoveryFailure(
        connectLocalNode({ runtimeRootOverride: linked.root }),
        linked.root,
      );
    } finally {
      await rm(linked.root, { force: true, recursive: true });
    }

    const fifo = await createDiscoveryFixture();
    try {
      await createFifo(fifo.location.connectionDescriptorPath);
      const startedAt = performance.now();
      await assertDiscoveryFailure(
        connectLocalNode({ runtimeRootOverride: fifo.root }),
        fifo.root,
      );
      assert.ok(
        performance.now() - startedAt <= FIFO_REJECTION_BUDGET_MS,
        "FIFO descriptor rejection exceeded its bounded latency.",
      );
    } finally {
      await rm(fifo.root, { force: true, recursive: true });
    }

    const oversized = await createDiscoveryFixture();
    try {
      await writeFile(
        oversized.location.connectionDescriptorPath,
        "x".repeat(MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES + 1),
        { flag: "wx", mode: 0o600 },
      );
      await assertDiscoveryFailure(
        connectLocalNode({ runtimeRootOverride: oversized.root }),
        oversized.root,
      );
    } finally {
      await rm(oversized.root, { force: true, recursive: true });
    }
  },
);

void test("cancels discovery and closes the authenticated probe socket", async () => {
  const { fixture, server } = await prepareDiscoveryFixture("hold");
  const controller = new AbortController();
  const request = connectLocalNode({
    runtimeRootOverride: fixture.root,
    signal: controller.signal,
  });
  const rejection = assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "cancelled");
    assert.equal(error.message, "The Maia local node discovery was cancelled.");
    return true;
  });
  try {
    await withDeadline(server.requestsReady, SOCKET_CLOSE_PROOF_MS);
    controller.abort();
    await rejection;
    assert.equal(
      await withDeadline(
        server.waitForClosedConnections(1),
        SOCKET_CLOSE_PROOF_MS,
      ),
      true,
    );
  } finally {
    controller.abort();
    await Promise.allSettled([rejection]);
    await cleanupFixture(fixture, server);
  }
});

void test("surfaces a discovery outcome_unknown instead of collapsing it", async () => {
  const { fixture, server } = await prepareDiscoveryFixture("drop");
  try {
    await assert.rejects(
      connectLocalNode({ runtimeRootOverride: fixture.root }),
      (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, "outcome_unknown");
        return true;
      },
    );
  } finally {
    await cleanupFixture(fixture, server);
  }
});

void test("surfaces a discovery deadline instead of collapsing it", async () => {
  const { fixture, server } = await prepareDiscoveryFixture("hold");
  try {
    await assert.rejects(
      connectLocalNode({ runtimeRootOverride: fixture.root }),
      (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, "deadline_exceeded");
        assert.equal(
          error.message,
          "The Maia local discovery deadline expired.",
        );
        return true;
      },
    );
  } finally {
    await cleanupFixture(fixture, server);
  }
});

void test("fails closed with an unknown outcome on oversized and malformed responses", async () => {
  const oversizedFixture = await createFixture();
  const oversizedServer = await startServer(oversizedFixture, "oversized");
  try {
    await assertClientFailure(
      requestStatus(oversizedFixture),
      oversizedFixture,
      "outcome_unknown",
    );
  } finally {
    await cleanupFixture(oversizedFixture, oversizedServer);
  }
  const trailingFixture = await createFixture();
  const trailingServer = await startServer(trailingFixture, "trailing");
  try {
    await assertClientFailure(
      requestStatus(trailingFixture),
      trailingFixture,
      "outcome_unknown",
    );
  } finally {
    await cleanupFixture(trailingFixture, trailingServer);
  }
});

void test(
  "rejects non-private and hard-linked credential files before connecting",
  { skip: process.platform === "win32" },
  async () => {
    const privateFixture = await createFixture();
    const privateServer = await startServer(privateFixture);
    await chmod(privateFixture.credentialPath, 0o644);
    try {
      await assertTransportFailure(
        requestStatus(privateFixture),
        privateFixture,
      );
      assert.equal(privateServer.requests.length, 0);
    } finally {
      await cleanupFixture(privateFixture, privateServer);
    }

    const linkedFixture = await createFixture();
    const linkedServer = await startServer(linkedFixture);
    await link(
      linkedFixture.credentialPath,
      join(linkedFixture.root, "linked"),
    );
    try {
      await assertTransportFailure(requestStatus(linkedFixture), linkedFixture);
      assert.equal(linkedServer.requests.length, 0);
    } finally {
      await cleanupFixture(linkedFixture, linkedServer);
    }
  },
);

void test(
  "rejects a symbolic-link credential without disclosing its target",
  { skip: process.platform === "win32" },
  async () => {
    const fixture = await createFixture();
    const server = await startServer(fixture);
    const target = join(fixture.root, "credential-target");
    await writeFile(target, `${fixture.token}\n`, { mode: 0o600 });
    await rm(fixture.credentialPath);
    await symlink(target, fixture.credentialPath);
    try {
      await assertTransportFailure(requestStatus(fixture), fixture);
      assert.equal(server.requests.length, 0);
    } finally {
      await cleanupFixture(fixture, server);
    }
  },
);

void test(
  "rejects a no-writer FIFO promptly and recovers on the same transport",
  { skip: process.platform === "win32", timeout: 5000 },
  async () => {
    const fixture = await createFixture();
    const server = await startServer(fixture);
    await rm(fixture.credentialPath);
    await createFifo(fixture.credentialPath);
    const client = createStatusClient(fixture);
    let safetyRelease = Promise.resolve();
    let safetyReleaseFailed = false;
    const safetyTimer = setTimeout(() => {
      safetyRelease = open(
        fixture.credentialPath,
        constants.O_WRONLY | constants.O_NONBLOCK,
      )
        .then((handle) => handle.close())
        .catch(() => {
          safetyReleaseFailed = true;
        });
    }, FIFO_SAFETY_RELEASE_MS);
    try {
      const startedAt = performance.now();
      await assertTransportFailure(
        client.status({ messageId: "sdk_fifo_rejected" }),
        fixture,
      );
      assert.ok(
        performance.now() - startedAt <= FIFO_REJECTION_BUDGET_MS,
        "FIFO credential rejection exceeded its bounded latency.",
      );
      assert.equal(server.requests.length, 0);

      await rm(fixture.credentialPath);
      await writeFile(fixture.credentialPath, `${fixture.token}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      const result = await client.status({ messageId: "sdk_fifo_recovery" });
      assert.equal(result.method, "node.status");
      assert.equal(server.requests.length, 1);
    } finally {
      clearTimeout(safetyTimer);
      await safetyRelease;
      await cleanupFixture(fixture, server);
      assert.equal(safetyReleaseFailed, false);
    }
  },
);

void test("rejects an oversized credential before connecting", async () => {
  const fixture = await createFixture();
  const server = await startServer(fixture);
  await writeFile(
    fixture.credentialPath,
    `${"A".repeat(LOCAL_NODE_TOKEN_LENGTH + 1)}\n`,
  );
  try {
    await assertTransportFailure(requestStatus(fixture), fixture);
    assert.equal(server.requests.length, 0);
  } finally {
    await cleanupFixture(fixture, server);
  }
});

void test(
  "rejects a non-private Unix socket before transmitting the credential",
  { skip: process.platform === "win32" },
  async () => {
    const fixture = await createFixture();
    const server = await startServer(fixture);
    await chmod(fixture.endpoint.address, 0o666);
    try {
      await assertTransportFailure(requestStatus(fixture), fixture);
      assert.equal(server.requests.length, 0);
    } finally {
      await cleanupFixture(fixture, server);
    }
  },
);

void test(
  "fails fast above per-transport admission and recovers every interrupted permit",
  { timeout: 5000 },
  async () => {
    const fixture = await createFixture();
    const server = await startServer(
      fixture,
      "hold",
      EXPECTED_MAX_IN_FLIGHT_REQUESTS,
    );
    const transport = createLocalNodeTransport({
      credentialPath: fixture.credentialPath,
      endpoint: fixture.endpoint,
    });
    const client = createLocalNodeClient(transport);
    const admitted = startCancellableRequestBatch(client, "sdk_saturation");
    let recovery: CancellableRequestBatch | undefined;
    try {
      await server.requestsReady;
      await assertClientFailure(
        client.status({
          messageId: "sdk_saturation_excess",
        }),
        fixture,
        "saturated",
      );
      await cancelAndAssertBatch(admitted);
      await withDeadline(
        server.waitForClosedConnections(EXPECTED_MAX_IN_FLIGHT_REQUESTS),
        SOCKET_CLOSE_PROOF_MS,
      );

      recovery = startCancellableRequestBatch(
        client,
        "sdk_saturation_capacity_recovery",
      );
      await withDeadline(
        server.waitForRequests(EXPECTED_MAX_IN_FLIGHT_REQUESTS * 2),
        SOCKET_CLOSE_PROOF_MS,
      );
      await cancelAndAssertBatch(recovery);
      await withDeadline(
        server.waitForClosedConnections(EXPECTED_MAX_IN_FLIGHT_REQUESTS * 2),
        SOCKET_CLOSE_PROOF_MS,
      );

      server.setBehavior();
      const final = await client.status({
        messageId: "sdk_saturation_final",
      });
      assert.equal(final.method, "node.status");
      assert.equal(
        server.requests.length,
        EXPECTED_MAX_IN_FLIGHT_REQUESTS * 2 + 1,
      );
    } finally {
      try {
        await cancelAndAssertBatch(admitted);
        if (recovery !== undefined) await cancelAndAssertBatch(recovery);
      } finally {
        await cleanupFixture(fixture, server);
      }
    }
  },
);

void test(
  "expires a held request, closes its socket, and recovers full permit capacity",
  { timeout: 10_000 },
  async () => {
    const fixture = await createFixture();
    const server = await startServer(fixture, "hold");
    const client = createStatusClient(fixture);
    let recovery: CancellableRequestBatch | undefined;
    try {
      const startedAt = performance.now();
      await withDeadline(
        assertClientFailure(
          client.status({ messageId: "sdk_deadline_expired" }),
          fixture,
          "outcome_unknown",
        ),
        REQUEST_DEADLINE_PROOF_MS,
      );
      assert.ok(
        performance.now() - startedAt >= REQUEST_DEADLINE_LOWER_BOUND_MS,
        "Held request failed before the configured request deadline.",
      );
      await withDeadline(
        server.waitForClosedConnections(1),
        SOCKET_CLOSE_PROOF_MS,
      );

      recovery = startCancellableRequestBatch(
        client,
        "sdk_deadline_capacity_recovery",
      );
      await withDeadline(
        server.waitForRequests(EXPECTED_MAX_IN_FLIGHT_REQUESTS + 1),
        SOCKET_CLOSE_PROOF_MS,
      );
      await cancelAndAssertBatch(recovery);
      await withDeadline(
        server.waitForClosedConnections(EXPECTED_MAX_IN_FLIGHT_REQUESTS + 1),
        SOCKET_CLOSE_PROOF_MS,
      );

      server.setBehavior();
      const final = await client.status({
        messageId: "sdk_deadline_final",
      });
      assert.equal(final.method, "node.status");
      assert.equal(server.requests.length, EXPECTED_MAX_IN_FLIGHT_REQUESTS + 2);
    } finally {
      try {
        if (recovery !== undefined) await cancelAndAssertBatch(recovery);
      } finally {
        await cleanupFixture(fixture, server);
      }
    }
  },
);
