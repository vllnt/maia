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
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  LOCAL_NODE_TOKEN_LENGTH,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  type ProtocolRequestEnvelope,
  type SessionAttachFrame,
  sessionAttachFrameSchema,
} from "@maiaos/protocol";
import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";
import { Deferred, Effect } from "effect";

import { classifyClientError, MaiaClientError } from "../index.js";
import { INSTANCE_ID } from "../testing/node-status.js";

import { discoveryFailureOf } from "./effect.js";
import {
  attachSession,
  connectNodeApi,
  createNodeApiTransport,
  type NodeApiObservationOptions,
  type SessionAttachOptions,
  subscribeNodeApiObservations,
} from "./index.js";
import {
  type Behavior,
  cleanup,
  createDiscoveryFixture,
  descriptor,
  type DiscoveryFixture,
  SOCKET_CLOSE_PROOF_MS,
  startHttpFixture,
  withDeadline,
} from "./testing/discovery-fixture.js";

const assertDiscoveryFailure = (request: Promise<unknown>): Promise<void> =>
  assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.match(
      error.message,
      /^The Maia Node API could not be discovered: The .+\.$/u,
    );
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

type DiscoveryFailureCase = {
  /** Breaks a working fixture in the one way the case names. */
  readonly arrange: (
    fixture: DiscoveryFixture,
    location: LocalNodeProfileLocation,
  ) => Promise<void>;
  /** How the fixture's Node answers the status request; it answers with its status by default. */
  readonly behavior?: Behavior;
  readonly name: string;
  /** The profile the discovery names; the fixture's own by default. */
  readonly profile?: string;
  readonly reason: string;
  readonly sentence: string;
};

const unchanged = (): Promise<void> => Promise.resolve();

const rewriteDescriptor = async (
  location: LocalNodeProfileLocation,
  content: string,
): Promise<void> => {
  await rm(location.connectionDescriptorPath);
  await writeFile(location.connectionDescriptorPath, content, {
    flag: "wx",
    mode: 0o600,
  });
};

/** Each cause of a failed discovery, with the reason and the sentence a client reads on the error's cause. */
const DISCOVERY_FAILURE_CASES: readonly DiscoveryFailureCase[] = [
  {
    arrange: (_fixture, location) =>
      rm(location.runtimeDirectory, { force: true, recursive: true }),
    name: "no folder, because no Node started",
    reason: "transport_failed",
    sentence: "No Maia Node is running for this profile.",
  },
  {
    arrange: (_fixture, location) => rm(location.connectionDescriptorPath),
    name: "no descriptor, because the Node stopped",
    reason: "transport_failed",
    sentence: "No Maia Node is running for this profile.",
  },
  {
    arrange: (_fixture, location) => chmod(location.runtimeDirectory, 0o755),
    name: "an unsafe folder",
    reason: "discovery_invalid",
    sentence: "The Maia Node API connection directory is unsafe.",
  },
  {
    arrange: (_fixture, location) => rewriteDescriptor(location, "{}\n"),
    name: "a bad descriptor",
    reason: "discovery_invalid",
    sentence: "The Maia Node API connection descriptor is invalid.",
  },
  {
    arrange: (fixture, location) =>
      rewriteDescriptor(
        location,
        `${JSON.stringify({
          ...descriptor(location.credentialPath, fixture.http.origin),
          instanceId: "another_node_api_instance",
        })}\n`,
      ),
    name: "an identity mismatch",
    reason: "discovery_invalid",
    sentence: "The discovered Maia local node identity did not match.",
  },
  {
    arrange: (_fixture, location) => chmod(location.credentialPath, 0o644),
    name: "an unsafe credential",
    reason: "credential_invalid",
    sentence: "The Maia local credential is not private.",
  },
  {
    arrange: unchanged,
    behavior: "incompatible",
    name: "a running Node that refuses the status request",
    reason: "node_refused",
    sentence: "The Maia Node for this profile refused the status request.",
  },
  {
    arrange: unchanged,
    behavior: "unauthenticated",
    name: "a Node that rejects the profile's credential",
    reason: "credential_invalid",
    sentence: "The Maia Node rejected this profile's local credential.",
  },
  {
    arrange: unchanged,
    name: "a profile that has no location",
    profile: "Not A Profile",
    reason: "profile_invalid",
    sentence: "The Maia local profile could not be resolved.",
  },
];

DISCOVERY_FAILURE_CASES.forEach((failure) => {
  void test(
    `a failed discovery gives its reason and its sentence: ${failure.name}`,
    { skip: process.platform === "win32" },
    async () => {
      const fixture = await createDiscoveryFixture(
        failure.behavior ?? "respond",
      );
      try {
        await failure.arrange(
          fixture,
          resolveCurrentLocalNodeProfileLocation({
            profile: "default",
            runtimeRootOverride: fixture.root,
          }),
        );
        await assert.rejects(
          connectNodeApi({
            ...(failure.profile === undefined
              ? {}
              : { profile: failure.profile }),
            runtimeRootOverride: fixture.root,
          }),
          (error: unknown) => {
            assert.ok(error instanceof MaiaClientError);
            assert.equal(error.code, "transport_failure");
            assert.deepEqual(discoveryFailureOf(error), {
              message: failure.sentence,
              reason: failure.reason,
            });
            return true;
          },
        );
      } finally {
        await cleanup(fixture);
      }
    },
  );
});

void test("an error that no failed discovery made has no discovery failure", () => {
  [
    new Error("connect refused"),
    new MaiaClientError(
      "deadline_exceeded",
      "The Maia local discovery deadline expired.",
    ),
    new MaiaClientError(
      "transport_failure",
      "The Maia Node API could not be discovered.",
      { cause: { message: "A sentence.", reason: "transport_failed" } },
    ),
  ].forEach((error) => {
    assert.equal(discoveryFailureOf(error), undefined);
  });
});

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

void test(
  "discovers a Node over a reach origin with the profile's credential and the same identity check",
  { skip: process.platform !== "linux" },
  async () => {
    const fixture = await createDiscoveryFixture("respond");
    const reach = await startHttpFixture("respond", "127.0.0.2");
    try {
      const connection = await connectNodeApi({
        origin: reach.origin,
        runtimeRootOverride: fixture.root,
      });
      assert.equal(connection.status.method, "node.status");
      assert.equal(connection.descriptor.endpoint.origin, reach.origin);
      assert.deepEqual(reach.requests, [
        { authorization: `Bearer ${fixture.token}` },
      ]);
      assert.deepEqual(fixture.http.requests, []);
    } finally {
      await reach.close();
      await cleanup(fixture);
    }
  },
);

void test("refuses an origin outside the endpoint schema before any request", async () => {
  const fixture = await createDiscoveryFixture("respond");
  const reach = await startHttpFixture("respond");
  try {
    await Promise.all(
      [
        "http://8.8.8.8:8443",
        "http://0.0.0.0:8443",
        "http://169.254.1.1:8443",
        "http://10.0.0.5:1023",
        "http://node-a.example.com:8443",
        "https://10.0.0.5:8443",
        "",
      ].map((origin) =>
        assert.rejects(
          connectNodeApi({ origin, runtimeRootOverride: fixture.root }),
          (error: unknown) => {
            assert.ok(error instanceof MaiaClientError);
            assert.equal(error.code, "transport_failure");
            assert.equal(
              error.message,
              "The Maia Node API could not be discovered: The requested Maia Node origin is invalid.",
            );
            assert.equal(
              Reflect.get(error.cause as object, "reason"),
              "endpoint_invalid",
            );
            return true;
          },
        ),
      ),
    );
    assert.deepEqual(fixture.http.requests, []);
    assert.deepEqual(reach.requests, []);
  } finally {
    await reach.close();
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

type FakeSocketClose = { code?: number; reason?: string };

/**
 * A WebSocket the test drives. It resolves `listening` once the SDK has
 * installed all four listeners, `firstSent` on its first frame and
 * `firstClosed` when the SDK first closes it, so a test waits on the event,
 * not on event-loop turns.
 */
class FakeWebSocket {
  private readonly listeners = new Map<string, Set<FakeSocketListener>>();
  readonly closed: FakeSocketClose[] = [];
  readonly firstClosed = Deferred.makeUnsafe<FakeSocketClose>();
  readonly firstSent = Deferred.makeUnsafe<string>();
  readonly listening = Deferred.makeUnsafe<true>();
  readyState = 0;
  readonly sent: string[] = [];

  addEventListener(type: string, listener: FakeSocketListener): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
    if (this.listenersReady())
      Deferred.doneUnsafe(this.listening, Effect.succeed(true));
  }

  close(code?: number, reason?: string): void {
    const close = {
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    };
    this.closed.push(close);
    this.readyState = 3;
    Deferred.doneUnsafe(this.firstClosed, Effect.succeed(close));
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
    Deferred.doneUnsafe(this.firstSent, Effect.succeed(data));
  }

  private emit(type: string, event: FakeSocketEvent): void {
    this.listeners.get(type)?.forEach((listener) => {
      listener(event);
    });
  }
}

/** Waits for the fake socket's event. */
const awaitSocket = <TValue>(
  event: Deferred.Deferred<TValue>,
): Promise<TValue> => Effect.runPromise(Deferred.await(event));

const LOOPBACK_AT = {
  origin: "http://127.0.0.1:12345",
  url: "ws://127.0.0.1:12345/api/v1/observations",
};

const observationOptions = (
  socket: FakeWebSocket,
  signal?: AbortSignal,
  at = LOOPBACK_AT,
): NodeApiObservationOptions => ({
  credential: randomBytes(32).toString("base64url"),
  endpoint: {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin: at.origin,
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
    assert.equal(url, at.url);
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

void test("opens an HTTPS front's observations over TLS", async () => {
  const socket = new FakeWebSocket();
  const at = {
    origin: "https://node.example.ts.net",
    url: "wss://node.example.ts.net/api/v1/observations",
  };
  const iterator = subscribeNodeApiObservations(
    observationOptions(socket, undefined, at),
  )[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  socket.emitClose(1000, "done");
  await first;
});

void test("authenticates observations and preserves a terminal frame", async () => {
  const socket = new FakeWebSocket();
  const iterator = subscribeNodeApiObservations(observationOptions(socket))[
    Symbol.asyncIterator
  ]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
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

/** How each Node close of an observation reads (D-449 for 4401, 4403 and 4503). */
const CLOSES = [
  {
    classified: { code: "authentication_failed", kind: "denied" },
    code: 4401,
    error: "remote_error",
    message: "The Maia Node API observation authentication failed.",
    retryable: false,
  },
  {
    classified: { code: "authorization_failed", kind: "denied" },
    code: 4403,
    error: "remote_error",
    message: "The Maia Node API observation policy was revoked.",
    retryable: false,
  },
  {
    classified: { code: "transport_failure", kind: "offline" },
    code: 4503,
    error: "transport_failure",
    message: "The Maia Node API observation server stopped.",
    retryable: true,
  },
  {
    classified: { code: "invalid_response", kind: "invalid" },
    code: 4409,
    error: "invalid_response",
    message: "The Maia Node API observation requires a fresh snapshot.",
    retryable: false,
  },
  {
    classified: { code: "saturated", kind: "offline" },
    code: 4429,
    error: "saturated",
    message: "The Maia Node API observation consumer was saturated.",
    retryable: true,
  },
] as const;

CLOSES.forEach(({ classified, code, error, message, retryable }) => {
  void test(`an observation the Node closes with ${String(code)} fails as ${classified.kind}`, async () => {
    const socket = new FakeWebSocket();
    const observations = subscribeNodeApiObservations(
      observationOptions(socket),
    );
    const first = observations[Symbol.asyncIterator]().next();
    await awaitSocket(socket.listening);
    socket.open();
    socket.emitClose(code, "closed_by_node");
    const failure: unknown = await first.then(
      () => assert.fail("The observation should fail."),
      (error_: unknown) => error_,
    );
    assert.ok(failure instanceof MaiaClientError);
    assert.equal(failure.code, error);
    assert.equal(failure.message, message);
    assert.deepEqual(classifyClientError(failure, { mutation: false }), {
      _tag: "MaiaError",
      ...classified,
      retryable,
    });
  });
});

void test("fails observations on abnormal close and before pre-aborted open", async () => {
  const socket = new FakeWebSocket();
  const iterator = subscribeNodeApiObservations(observationOptions(socket))[
    Symbol.asyncIterator
  ]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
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

const attachOptions = (socket: FakeWebSocket): SessionAttachOptions => {
  const { subscribe: _subscribe, ...options } = observationOptions(socket);
  return {
    ...options,
    request: {
      kind: "subscribe",
      messageId: "attach_sdk_01",
      operationId: "session.attach",
      parameters: {
        after: { epoch: INSTANCE_ID, sequence: 4 },
        sessionId: "session_sdk",
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
    },
  };
};

const attachFrame = (
  body: Pick<SessionAttachFrame, "data" | "kind" | "terminal">,
): SessionAttachFrame =>
  sessionAttachFrameSchema.parse({
    correlationId: "attach_sdk_01",
    ...body,
    operationId: "session.attach",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    streamId: "stream_sdk_attach",
  });

void test("attaches to one Session and yields its frames until a terminal resync", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  const subscribe = JSON.parse(socket.sent[0] ?? "") as {
    readonly authentication?: { readonly token?: string };
    readonly operationId?: string;
    readonly parameters?: unknown;
  };
  assert.equal(typeof subscribe.authentication?.token, "string");
  assert.equal(subscribe.operationId, "session.attach");
  assert.deepEqual(subscribe.parameters, {
    after: { epoch: INSTANCE_ID, sequence: 4 },
    sessionId: "session_sdk",
  });
  const frames = [
    attachFrame({
      data: { epoch: INSTANCE_ID, mode: "replay", sessionId: "session_sdk" },
      kind: "attached",
      terminal: false,
    }),
    attachFrame({
      data: { openItems: [], sequence: 4 },
      kind: "synchronized",
      terminal: false,
    }),
    attachFrame({
      data: { reason: "backpressure", recovery: "reattach-after-cursor" },
      kind: "resync",
      terminal: true,
    }),
  ];
  frames.forEach((frame) => {
    socket.emitMessage(JSON.stringify(frame));
  });
  socket.emitClose(4429, "backpressure");
  const results: IteratorResult<SessionAttachFrame, undefined>[] = [
    await first,
    await iterator.next(),
    await iterator.next(),
  ];
  assert.deepEqual(
    results.map((result) => result.value),
    frames,
  );
  assert.deepEqual(await iterator.next(), { done: true, value: undefined });
});

void test("keeps an attachment through an item of a kind it does not know, and yields the records it knows", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  await awaitSocket(socket.firstSent);
  const known = {
    epoch: INSTANCE_ID,
    recordedAt: "2026-11-26T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sequence: 5,
    sessionId: "session_sdk",
    turnId: "turn_sdk",
    type: "turn.started",
  } as const;
  const batch = attachFrame({
    data: { records: [known] },
    kind: "records",
    terminal: false,
  });
  const unknown = {
    ...known,
    item: { kind: "hologram" },
    itemId: "item_6",
    sequence: 6,
    status: "completed",
    type: "item.completed",
  };
  socket.emitMessage(
    JSON.stringify({ ...batch, data: { records: [known, unknown] } }),
  );
  const read = await first;
  assert.deepEqual(read.value, batch);
  await iterator.return?.();
});

void test("rejects an attach frame of another subscription or operation", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  socket.emitMessage(JSON.stringify(observationResetFrame()));
  await assert.rejects(first, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    return true;
  });
  await awaitSocket(socket.firstClosed);
  assert.equal(socket.closed[0]?.code, 4400);
});

void test("a consumer that falls 256 frames behind fails the stream as saturated and closes 4429, never dropping a frame silently", async () => {
  const socket = new FakeWebSocket();
  const iterator = attachSession(attachOptions(socket))[Symbol.asyncIterator]();
  const first = iterator.next();
  await awaitSocket(socket.listening);
  socket.open();
  const synchronized = JSON.stringify(
    attachFrame({
      data: { openItems: [], sequence: 4 },
      kind: "synchronized",
      terminal: false,
    }),
  );
  socket.emitMessage(synchronized);
  await first;
  Array.from({ length: 257 }).forEach(() => {
    socket.emitMessage(synchronized);
  });
  assert.deepEqual(await awaitSocket(socket.firstClosed), { code: 4429 });
  /** Reads to the end, counting the frames still delivered before it. */
  const read = async (
    count: number,
  ): Promise<{ readonly count: number; readonly error?: unknown }> => {
    const next = await iterator.next().then(
      (result) => result,
      (error: unknown) => ({ error }),
    );
    if ("error" in next) return { count, error: next.error };
    return next.done === true ? { count } : read(count + 1);
  };
  const ended = await read(0);
  assert.ok(ended.error instanceof MaiaClientError);
  assert.equal(ended.error.code, "transport_failure");
  assert.equal(
    ended.error.message,
    "The Maia Node API observation buffer is saturated.",
  );
  assert.ok(ended.count <= 256);
});
