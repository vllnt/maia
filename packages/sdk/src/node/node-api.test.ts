import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  LOCAL_NODE_TOKEN_LENGTH,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_BODY_BYTES,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";

import { MaiaClientError } from "../index.js";

import {
  connectNodeApi,
  createNodeApiTransport,
  type NodeApiObservationOptions,
  subscribeNodeApiObservations,
} from "./index.js";

const INSTANCE_ID = "fixture_node_api_instance";
const STARTED_AT = "2026-08-09T00:00:00.000Z";
const SOCKET_CLOSE_PROOF_MS = 2000;

type Behavior = "drop" | "hold" | "malformed" | "oversized" | "respond";

type CapturedRequest = {
  readonly authorization?: string;
  readonly cookie?: string;
  readonly origin?: string;
};

type HttpFixture = {
  readonly close: () => Promise<void>;
  readonly closed: Promise<boolean>;
  readonly origin: string;
  readonly requests: CapturedRequest[];
  readonly requestsReady: Promise<boolean>;
};

type DiscoveryFixture = {
  readonly http: HttpFixture;
  readonly root: string;
  readonly token: string;
};

const PROCESS_RESOURCES = {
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
    releaseQualified: false,
    sourceCandidate: true,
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
};

const statusResponse = (correlationId: string) => ({
  correlationId,
  kind: "response" as const,
  messageId: "fixture_node_api_response",
  payload: {
    ok: true as const,
    result: {
      instanceId: INSTANCE_ID,
      lifecycle: "ready" as const,
      method: "node.status" as const,
      pid: process.pid,
      processResources: PROCESS_RESOURCES,
      profile: "default",
      startedAt: STARTED_AT,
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

const responseForBody = (body: string): string => {
  const request = JSON.parse(body) as ProtocolRequestEnvelope<unknown>;
  return JSON.stringify(statusResponse(request.messageId));
};

const respondToRequest = (
  request: IncomingMessage,
  response: ServerResponse,
  behavior: "malformed" | "oversized" | "respond" = "respond",
): void => {
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    body += chunk;
  });
  request.once("end", () => {
    const encoded = behavior === "malformed" ? "{" : responseForBody(body);
    response.writeHead(200, [
      ["cache-control", "no-store"],
      [
        "content-length",
        behavior === "oversized"
          ? String(MAX_NODE_API_BODY_BYTES + 1)
          : String(Buffer.byteLength(encoded)),
      ],
      ["content-type", "application/json"],
    ]);
    response.end(encoded);
  });
};

const captureRequest = (request: IncomingMessage): CapturedRequest => ({
  ...(request.headers.authorization === undefined
    ? {}
    : { authorization: request.headers.authorization }),
  ...(request.headers.cookie === undefined
    ? {}
    : { cookie: request.headers.cookie }),
  ...(request.headers.origin === undefined
    ? {}
    : { origin: request.headers.origin }),
});

const listen = (server: Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });

const closeServer = (server: Server, sockets: Set<Socket>): Promise<void> =>
  new Promise((resolve, reject) => {
    sockets.forEach((socket) => socket.destroy());
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });

const startHttpFixture = async (behavior: Behavior): Promise<HttpFixture> => {
  const requests: CapturedRequest[] = [];
  const sockets = new Set<Socket>();
  const requestReady = Promise.withResolvers<boolean>();
  const closed = Promise.withResolvers<boolean>();
  const server = createServer((request, response) => {
    requests.push(captureRequest(request));
    requestReady.resolve(true);
    if (behavior === "drop") request.socket.destroy();
    else if (behavior !== "hold") respondToRequest(request, response, behavior);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      closed.resolve(true);
    });
  });
  const port = await listen(server);
  return {
    close: () => closeServer(server, sockets),
    closed: closed.promise,
    origin: `http://127.0.0.1:${String(port)}`,
    requests,
    requestsReady: requestReady.promise,
  };
};

const descriptor = (credentialPath: string, origin: string) => ({
  credentialPath,
  descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  endpoint: {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin,
    transport: "http-websocket" as const,
  },
  instanceId: INSTANCE_ID,
  kind: "maia.node-api.connection" as const,
  lifecycle: "ready" as const,
  lifecycleOwner: "desktop" as const,
  pid: process.pid,
  profile: "default",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  startedAt: STARTED_AT,
});

const createDiscoveryFixture = async (
  behavior: Behavior,
): Promise<DiscoveryFixture> => {
  const root = await mkdtemp(join(tmpdir(), "maia-node-api-sdk-"));
  if (process.platform !== "win32") await chmod(root, 0o700);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  await mkdir(location.runtimeDirectory, { mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  await writeFile(location.credentialPath, `${token}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const http = await startHttpFixture(behavior);
  await writeFile(
    location.connectionDescriptorPath,
    `${JSON.stringify(descriptor(location.credentialPath, http.origin))}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return { http, root, token };
};

const cleanup = async (fixture: DiscoveryFixture): Promise<void> => {
  await fixture.http.close();
  await rm(fixture.root, { force: true, recursive: true });
};

const withDeadline = async <TValue>(
  value: Promise<TValue>,
  milliseconds: number,
): Promise<TValue> => {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    timeout.reject(new Error("Fixture deadline expired."));
  }, milliseconds);
  try {
    return await Promise.race([value, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
};

const assertDiscoveryFailure = (request: Promise<unknown>): Promise<void> =>
  assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.equal(error.message, "The Maia Node API could not be discovered.");
    return true;
  });

void test("discovers the Node API and omits ambient browser credentials", async () => {
  const fixture = await createDiscoveryFixture("respond");
  try {
    const connection = await connectNodeApi({
      runtimeRootOverride: fixture.root,
    });
    assert.equal(connection.status.method, "node.status");
    assert.equal(connection.descriptor.endpoint.origin, fixture.http.origin);
    assert.deepEqual(fixture.http.requests, [
      { authorization: `Bearer ${fixture.token}` },
    ]);
  } finally {
    await cleanup(fixture);
  }
});

void test(
  "rejects non-private, hard-linked, and symbolic-link credentials before HTTP transport",
  { skip: process.platform === "win32" },
  async () => {
    const nonPrivate = await createDiscoveryFixture("respond");
    await chmod(
      resolveCurrentLocalNodeProfileLocation({
        profile: "default",
        runtimeRootOverride: nonPrivate.root,
      }).credentialPath,
      0o644,
    );
    try {
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: nonPrivate.root }),
      );
      assert.equal(nonPrivate.http.requests.length, 0);
    } finally {
      await cleanup(nonPrivate);
    }

    const hardLinked = await createDiscoveryFixture("respond");
    const hardLinkedLocation = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: hardLinked.root,
    });
    await link(
      hardLinkedLocation.credentialPath,
      join(hardLinked.root, "credential-link"),
    );
    try {
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: hardLinked.root }),
      );
      assert.equal(hardLinked.http.requests.length, 0);
    } finally {
      await cleanup(hardLinked);
    }

    const symbolicLinked = await createDiscoveryFixture("respond");
    const symbolicLinkedLocation = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: symbolicLinked.root,
    });
    const target = join(symbolicLinked.root, "credential-target");
    await writeFile(target, `${symbolicLinked.token}\n`, { mode: 0o600 });
    await rm(symbolicLinkedLocation.credentialPath);
    await symlink(target, symbolicLinkedLocation.credentialPath);
    try {
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: symbolicLinked.root }),
      );
      assert.equal(symbolicLinked.http.requests.length, 0);
    } finally {
      await cleanup(symbolicLinked);
    }
  },
);

void test("rejects an oversized discovery credential before HTTP transport", async () => {
  const fixture = await createDiscoveryFixture("respond");
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: fixture.root,
  });
  await writeFile(
    location.credentialPath,
    `${"A".repeat(LOCAL_NODE_TOKEN_LENGTH + 1)}\n`,
  );
  try {
    await assertDiscoveryFailure(
      connectNodeApi({ runtimeRootOverride: fixture.root }),
    );
    assert.equal(fixture.http.requests.length, 0);
  } finally {
    await cleanup(fixture);
  }
});

void test("rejects malformed, mismatched, and oversized Node API descriptors", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-node-api-invalid-"));
  if (process.platform !== "win32") await chmod(root, 0o700);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  await mkdir(location.runtimeDirectory, { mode: 0o700 });
  try {
    await writeFile(location.connectionDescriptorPath, "{}\n", {
      flag: "wx",
      mode: 0o600,
    });
    await assertDiscoveryFailure(connectNodeApi({ runtimeRootOverride: root }));
    await rm(location.connectionDescriptorPath);
    await writeFile(
      location.connectionDescriptorPath,
      "x".repeat(MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES + 1),
      { flag: "wx", mode: 0o600 },
    );
    await assertDiscoveryFailure(connectNodeApi({ runtimeRootOverride: root }));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test(
  "rejects a symbolic-link Node API descriptor before transport",
  { skip: process.platform === "win32" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-node-api-link-"));
    await chmod(root, 0o700);
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    await mkdir(location.runtimeDirectory, { mode: 0o700 });
    const target = join(location.runtimeDirectory, "descriptor-target.json");
    try {
      await writeFile(target, "{}\n", { flag: "wx", mode: 0o600 });
      await symlink(target, location.connectionDescriptorPath);
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: root }),
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);

void test("cancels Node API discovery and closes its HTTP request", async () => {
  const fixture = await createDiscoveryFixture("hold");
  const controller = new AbortController();
  const request = connectNodeApi({
    runtimeRootOverride: fixture.root,
    signal: controller.signal,
  });
  try {
    await withDeadline(fixture.http.requestsReady, SOCKET_CLOSE_PROOF_MS);
    controller.abort();
    await assert.rejects(request, (error: unknown) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "cancelled");
      assert.equal(error.message, "The Maia Node API discovery was cancelled.");
      return true;
    });
    assert.equal(
      await withDeadline(fixture.http.closed, SOCKET_CLOSE_PROOF_MS),
      true,
    );
  } finally {
    controller.abort();
    await Promise.allSettled([request]);
    await cleanup(fixture);
  }
});

void test("preserves an unknown outcome after Node API dispatch", async () => {
  const fixture = await createDiscoveryFixture("drop");
  try {
    await assert.rejects(
      connectNodeApi({ runtimeRootOverride: fixture.root }),
      (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, "outcome_unknown");
        return true;
      },
    );
  } finally {
    await cleanup(fixture);
  }
});

const statusRequest = (
  messageId: string,
): ProtocolRequestEnvelope<unknown> => ({
  kind: "request",
  messageId,
  payload: { method: "node.status", parameters: {} },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

(["malformed", "oversized"] as const).forEach((behavior) => {
  void test(`preserves an unknown outcome for a ${behavior} post-dispatch response`, async () => {
    const fixture = await createDiscoveryFixture(behavior);
    try {
      const transport = createNodeApiTransport({
        credential: fixture.token,
        endpoint: {
          observationPath: NODE_API_OBSERVATION_PATH,
          operationPath: NODE_API_OPERATION_PATH,
          origin: fixture.http.origin,
          transport: "http-websocket",
        },
      });
      await assert.rejects(
        transport.request(statusRequest(`node_api_${behavior}_response`)),
        (error: unknown) => {
          assert.ok(error instanceof MaiaClientError);
          assert.equal(error.code, "outcome_unknown");
          return true;
        },
      );
    } finally {
      await cleanup(fixture);
    }
  });
});

type FakeSocketEvent = {
  readonly code?: number;
  readonly data?: unknown;
  readonly reason?: string;
};

type FakeSocketListener = (event: FakeSocketEvent) => void;

class FakeWebSocket {
  private readonly listeners = new Map<string, Set<FakeSocketListener>>();
  readonly closed: { code?: number; reason?: string }[] = [];
  readyState = 0;
  readonly sent: string[] = [];

  addEventListener(type: string, listener: FakeSocketListener): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  close(code?: number, reason?: string): void {
    this.closed.push({
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    });
    this.readyState = 3;
  }

  emitClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  emitMessage(data: unknown): void {
    this.emit("message", { data });
  }

  listenersReady(): boolean {
    return ["close", "error", "message", "open"].every(
      (type) => (this.listeners.get(type)?.size ?? 0) > 0,
    );
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  removeEventListener(type: string, listener: FakeSocketListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  private emit(type: string, event: FakeSocketEvent): void {
    this.listeners.get(type)?.forEach((listener) => {
      listener(event);
    });
  }
}

const waitUntil = (predicate: () => boolean, attempts = 20): Promise<void> => {
  if (predicate()) return Promise.resolve();
  if (attempts <= 0) return Promise.reject(new Error("Fixture wait expired."));
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  }).then(() => waitUntil(predicate, attempts - 1));
};

const observationOptions = (
  socket: FakeWebSocket,
  signal?: AbortSignal,
): NodeApiObservationOptions => ({
  credential: randomBytes(32).toString("base64url"),
  endpoint: {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin: "http://127.0.0.1:12345",
    transport: "http-websocket" as const,
  },
  ...(signal === undefined ? {} : { signal }),
  subscribe: {
    kind: "subscribe" as const,
    messageId: "observation_sdk_01",
    operationId: "observe.events" as const,
    parameters: {
      maxBatchRecords: 8,
      scopes: [{ instanceId: INSTANCE_ID, kind: "node" as const }],
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
  },
  webSocketFactory: (url: string, protocols: readonly string[]) => {
    assert.equal(url, "ws://127.0.0.1:12345/api/v1/observations");
    assert.deepEqual(protocols, [NODE_API_WEBSOCKET_PROTOCOL]);
    return socket;
  },
});

const observationResetFrame = (): NodeApiObservationFrame => ({
  correlationId: "observation_sdk_01",
  data: {
    current: {
      instanceId: INSTANCE_ID,
      policyRevision: "0",
      principalId: "principal_local",
      scopeDigest: `sha256:${"a".repeat(64)}`,
    },
    reason: "cursor_invalid",
    recovery: "reauthenticate-and-resnapshot",
  },
  kind: "reset",
  operationId: "observe.events",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  sequence: "0",
  streamId: "stream_sdk_01",
  terminal: true,
});

void test("authenticates observations and preserves a terminal frame", async () => {
  const socket = new FakeWebSocket();
  const iterator = subscribeNodeApiObservations(observationOptions(socket))[
    Symbol.asyncIterator
  ]();
  const first = iterator.next();
  await waitUntil(() => socket.listenersReady());
  socket.open();
  await waitUntil(() => socket.sent.length === 1);
  const subscribe = JSON.parse(socket.sent[0] ?? "") as {
    readonly authentication?: { readonly token?: string };
  };
  assert.equal(typeof subscribe.authentication?.token, "string");
  socket.emitMessage(JSON.stringify(observationResetFrame()));
  socket.emitClose(4409, "cursor_invalid");
  assert.deepEqual(await first, {
    done: false,
    value: observationResetFrame(),
  });
  assert.deepEqual(await iterator.next(), { done: true, value: undefined });
});

void test("fails observations on abnormal close and before pre-aborted open", async () => {
  const socket = new FakeWebSocket();
  const iterator = subscribeNodeApiObservations(observationOptions(socket))[
    Symbol.asyncIterator
  ]();
  const first = iterator.next();
  await waitUntil(() => socket.listenersReady());
  socket.open();
  socket.emitClose(1006, "transport_lost");
  await assert.rejects(first, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    return true;
  });

  const aborted = new AbortController();
  aborted.abort();
  let opened = false;
  const neverOpened = subscribeNodeApiObservations({
    ...observationOptions(new FakeWebSocket(), aborted.signal),
    webSocketFactory: () => {
      opened = true;
      return new FakeWebSocket();
    },
  })[Symbol.asyncIterator]();
  await assert.rejects(neverOpened.next(), (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "cancelled");
    return true;
  });
  assert.equal(opened, false);
});
