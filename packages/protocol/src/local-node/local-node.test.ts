import { describe, expect, it } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";

import {
  nodeApiHttpRequestSchema,
  nodeApiHttpResponseSchema,
} from "./contract.js";
import {
  nodeApiConnectionDescriptorSchema,
  nodeApiEndpointSchema,
  nodeApiLoopbackEndpointSchema,
  nodeApiReadyRecordSchema,
} from "./endpoint.js";
import {
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
  LOCAL_NODE_REQUEST_METHODS,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_SCOPES,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_HTTP_METHOD,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_OPERATION_REGISTRY,
  NODE_API_SCHEMA_VERSION,
  NODE_API_SIGNED_CURSOR_BINDINGS,
  NODE_API_STREAM_OPERATION_IDS,
  nodeApiOperationExposure,
} from "./node-api/index.js";
import {
  nodeApiObservationFrameSchema,
  nodeApiObservationSubscribeSchema,
} from "./observation.js";

const token = "a".repeat(43);
const cursor = `scur_${"b".repeat(43)}`;
const scopeDigest = `sha256:${"c".repeat(64)}`;
const endpoint = {
  observationPath: NODE_API_OBSERVATION_PATH,
  operationPath: NODE_API_OPERATION_PATH,
  origin: "http://127.0.0.1:43123",
  transport: "http-websocket",
} as const;
const checkpoint = {
  coverage: "filtered",
  cursor,
  eventCursor: "8",
  instanceId: "instance_node_api",
  policyRevision: "3",
  principalId: "actor_local_user",
  scopeDigest,
} as const;
const streamFields = {
  correlationId: "request_observe",
  operationId: "observe.events",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  streamId: "stream_node_api",
} as const;

const subscribe = {
  authentication: { scheme: "maia.node.bearer/v1", token },
  kind: "subscribe",
  messageId: "request_observe",
  operationId: "observe.events",
  parameters: {
    maxBatchRecords: 16,
    scopes: [
      { instanceId: "instance_node_api", kind: "node" },
      {
        aggregateId: "session_node_api",
        aggregateType: "session",
        kind: "aggregate",
      },
    ],
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
} as const;

describe("Node API operation exposure", () => {
  it("projects every unary operation to one HTTP route and each stream operation to WebSocket", () => {
    expect(NODE_API_STREAM_OPERATION_IDS).toEqual([
      "events.watch",
      "observe.events",
      "session.attach",
    ]);
    expect(NODE_API_OPERATION_REGISTRY).toHaveLength(
      LOCAL_NODE_REQUEST_METHODS.length + 3,
    );
    expect(
      NODE_API_OPERATION_REGISTRY.map(({ operationId }) => operationId),
    ).toEqual([
      ...LOCAL_NODE_REQUEST_METHODS,
      "events.watch",
      "observe.events",
      "session.attach",
    ]);
    expect(
      new Set(NODE_API_OPERATION_REGISTRY.map(({ operationId }) => operationId))
        .size,
    ).toBe(NODE_API_OPERATION_REGISTRY.length);
    expect(
      NODE_API_OPERATION_REGISTRY.filter(
        (exposure) => exposure.transport === "http",
      ).every(
        (exposure) =>
          exposure.httpMethod === NODE_API_HTTP_METHOD &&
          exposure.path === NODE_API_OPERATION_PATH,
      ),
    ).toBe(true);
    expect(nodeApiOperationExposure("session.attach")).toEqual({
      operationId: "session.attach",
      path: NODE_API_OBSERVATION_PATH,
      transport: "websocket",
    });
    expect(nodeApiOperationExposure("observe.events")).toEqual({
      operationId: "observe.events",
      path: NODE_API_OBSERVATION_PATH,
      transport: "websocket",
    });
  });

  it("preserves lifecycle-control admission without a second route catalog", () => {
    expect(
      LOCAL_NODE_CONTROL_REQUEST_METHODS.map((operationId) =>
        nodeApiOperationExposure(operationId),
      ),
    ).toEqual(
      LOCAL_NODE_CONTROL_REQUEST_METHODS.map((operationId) => ({
        channel: "control",
        httpMethod: "POST",
        operationId,
        path: NODE_API_OPERATION_PATH,
        transport: "http",
      })),
    );
    expect(nodeApiOperationExposure("project.list")).toMatchObject({
      channel: "ordinary",
      transport: "http",
    });
  });
});

describe("Node API loopback discovery", () => {
  it("accepts one exact dynamic IPv4-loopback endpoint and descriptor", () => {
    expect(nodeApiEndpointSchema.parse(endpoint)).toEqual(endpoint);
    const descriptor = {
      credentialPath: "/tmp/maia/auth.token",
      descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
      endpoint,
      instanceId: "instance_node_api",
      kind: "maia.node-api.connection",
      lifecycle: "ready",
      lifecycleOwner: "desktop",
      pid: 123,
      profile: "default",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
      startedAt: "2026-09-04T00:00:00.000Z",
    } as const;
    expect(nodeApiConnectionDescriptorSchema.parse(descriptor)).toEqual(
      descriptor,
    );
  });

  it.each([
    "http://localhost:43123",
    "http://0.0.0.0:43123",
    "http://[::1]:43123",
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:43123/operations",
    "http://127.0.0.1:43123?profile=default",
    "https://127.0.0.1:43123",
  ])("rejects unsafe or non-canonical discovery origin %s", (origin) => {
    expect(
      nodeApiEndpointSchema.safeParse({ ...endpoint, origin }).success,
    ).toBe(false);
  });

  it("rejects descriptor and endpoint extensions", () => {
    expect(
      nodeApiEndpointSchema.safeParse({ ...endpoint, credential: token })
        .success,
    ).toBe(false);
    expect(
      nodeApiConnectionDescriptorSchema.safeParse({
        credentialPath: "/tmp/maia/auth.token",
        descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
        endpoint,
        instanceId: "instance_node_api",
        kind: "maia.node-api.connection",
        lifecycle: "ready",
        lifecycleOwner: "desktop",
        nodeId: "node_forged",
        pid: 123,
        profile: "default",
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
        startedAt: "2026-09-04T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });
});

const through = (origin: string) => ({ ...endpoint, origin });

describe("Node API reach origin", () => {
  const instance = {
    instanceId: "instance_node_api",
    pid: 123,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    startedAt: "2026-09-04T00:00:00.000Z",
  } as const;
  it.each([
    "http://127.0.0.2:43123",
    "http://10.1.2.3:8443",
    "http://100.64.0.7:7788",
    "http://172.16.0.1:65535",
    "http://192.168.1.20:1024",
  ])("lets a client connect to the private origin %s", (origin) => {
    expect(nodeApiEndpointSchema.parse(through(origin))).toEqual(
      through(origin),
    );
  });

  it.each([
    ["a public address", "http://8.8.8.8:8443"],
    ["the wildcard address", "http://0.0.0.0:8443"],
    ["a link-local address", "http://169.254.1.1:8443"],
    ["a port below 1024", "http://10.1.2.3:1023"],
    ["port zero", "http://10.1.2.3:0"],
    ["a port above 65535", "http://10.1.2.3:65536"],
    ["an octet above 255", "http://10.1.2.256:8443"],
    ["an octet with a leading zero", "http://10.01.2.3:8443"],
    ["a name", "http://node-a.example.com:8443"],
    ["TLS", "https://10.1.2.3:8443"],
    ["a path", "http://10.1.2.3:8443/operations"],
    ["a user", "http://user@10.1.2.3:8443"],
    ["no port", "http://10.1.2.3"],
  ])("refuses %s as a reach origin", (_label, origin) => {
    expect(nodeApiEndpointSchema.safeParse(through(origin)).success).toBe(
      false,
    );
  });

  it.each([
    "https://node.example.com",
    "https://node-a.example.internal:8443",
    "https://xn--node-9za.example.com:1",
    "https://a.b",
  ])("lets a client connect to the HTTPS front %s", (origin) => {
    expect(nodeApiEndpointSchema.parse(through(origin))).toEqual(
      through(origin),
    );
  });

  it.each([
    ["a single label", "https://localhost:8443"],
    ["an IP literal", "https://192.0.2.10"],
    ["an IPv6 literal", "https://[::1]:8443"],
    ["upper case", "https://Node.example.com"],
    ["a trailing dot", "https://node.example.com."],
    ["the default port spelled out", "https://node.example.com:443"],
    ["a port above 65535", "https://node.example.com:65536"],
    ["a leading-zero port", "https://node.example.com:0443"],
    ["a wildcard", "https://*.example.com"],
    ["a label ending in a hyphen", "https://node-.example.com"],
    ["a path", "https://node.example.com/"],
    ["a query", "https://node.example.com?x=1"],
    ["a user", "https://user@node.example.com"],
    ["cleartext to a name", "http://node.example.com:8443"],
    ["a name over 253 bytes", `https://${"abcdefghi.".repeat(25)}node.net`],
    ["a port of non-ASCII digits", "https://node.example.com:٤٤٣"],
    ["a trailing line break", "https://node.example.com\n"],
    ["a port after a trailing line break", "https://node.example.com:8443\n"],
  ])("refuses %s as an HTTPS front", (_label, origin) => {
    expect(nodeApiEndpointSchema.safeParse(through(origin)).success).toBe(
      false,
    );
  });

  it("keeps the files a Node writes on loopback", () => {
    expect(
      nodeApiLoopbackEndpointSchema.safeParse(
        through("https://node.example.com"),
      ).success,
    ).toBe(false);
    const reach = through("http://127.0.0.2:43123");
    expect(nodeApiLoopbackEndpointSchema.safeParse(reach).success).toBe(false);
    expect(nodeApiLoopbackEndpointSchema.safeParse(endpoint).success).toBe(
      true,
    );
    expect(
      nodeApiReadyRecordSchema.safeParse({
        ...instance,
        endpoint: reach,
        kind: "maia.node-api.ready",
        lifecycle: "ready",
      }).success,
    ).toBe(false);
    expect(
      nodeApiConnectionDescriptorSchema.safeParse({
        ...instance,
        credentialPath: "/tmp/maia/auth.token",
        descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
        endpoint: reach,
        kind: "maia.node-api.connection",
        lifecycle: "ready",
        lifecycleOwner: "desktop",
      }).success,
    ).toBe(false);
  });
});

describe("Node API HTTP wire contract", () => {
  it("uses the existing operation envelope without embedding transport authentication", () => {
    const request = {
      kind: "request",
      messageId: "request_status",
      payload: { method: "node.status", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as const;
    expect(nodeApiHttpRequestSchema.parse(request)).toEqual(request);
    expect(
      nodeApiHttpRequestSchema.safeParse({
        ...request,
        authentication: { scheme: "maia.node.bearer/v1", token },
      }).success,
    ).toBe(false);
  });

  it("retains the protocol error envelope across HTTP", () => {
    const response = {
      correlationId: "request_status",
      kind: "response",
      messageId: "response_status",
      payload: {
        error: {
          code: "authentication_failed",
          message: "Authentication failed.",
          retryable: false,
        },
        ok: false,
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as const;
    expect(nodeApiHttpResponseSchema.parse(response)).toEqual(response);
  });
});

describe("Node API observation stream contract", () => {
  it("accepts an authenticated bounded exact-scope subscription", () => {
    expect(nodeApiObservationSubscribeSchema.parse(subscribe)).toEqual(
      subscribe,
    );
    expect(NODE_API_SIGNED_CURSOR_BINDINGS).toEqual([
      "instanceId",
      "principalId",
      "policyRevision",
      "scopeDigest",
      "eventCursor",
    ]);
  });

  it("rejects empty, duplicate, wildcard, and over-limit scopes", () => {
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        parameters: { ...subscribe.parameters, scopes: [] },
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        parameters: {
          ...subscribe.parameters,
          scopes: [
            subscribe.parameters.scopes[0],
            subscribe.parameters.scopes[0],
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        parameters: {
          ...subscribe.parameters,
          scopes: [
            { aggregateId: "*", aggregateType: "session", kind: "aggregate" },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        parameters: {
          ...subscribe.parameters,
          scopes: Array.from(
            { length: MAX_NODE_API_OBSERVATION_SCOPES + 1 },
            (_, index) => ({
              aggregateId: `session_${String(index)}`,
              aggregateType: "session",
              kind: "aggregate",
            }),
          ),
        },
      }).success,
    ).toBe(false);
  });

  it("rejects malformed cursors, oversized batches, and extra authentication fields", () => {
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        parameters: { ...subscribe.parameters, afterCursor: "8" },
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        parameters: {
          ...subscribe.parameters,
          maxBatchRecords: MAX_NODE_API_OBSERVATION_BATCH_RECORDS + 1,
        },
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationSubscribeSchema.safeParse({
        ...subscribe,
        authentication: {
          ...subscribe.authentication,
          principalId: "actor_forged",
        },
      }).success,
    ).toBe(false);
  });

  it("accepts snapshot, event, heartbeat, gap, reset, error, and summary frames", () => {
    const record = {
      aggregateId: "session_node_api",
      aggregateRevision: "4",
      aggregateType: "session",
      eventCursor: "8",
      eventType: "session.updated",
      recordedAt: "2026-09-04T00:00:00.000Z",
      schemaVersion: "maia.node-observation/v1",
    } as const;
    const frames = [
      {
        ...streamFields,
        checkpoint,
        data: {
          aggregates: [
            {
              aggregateId: "session_node_api",
              aggregateType: "session",
              revision: "4",
            },
          ],
        },
        kind: "snapshot",
        sequence: "0",
        terminal: false,
      },
      {
        ...streamFields,
        checkpoint,
        data: { records: [record] },
        kind: "event",
        sequence: "1",
        terminal: false,
      },
      {
        ...streamFields,
        checkpoint,
        data: {},
        kind: "heartbeat",
        sequence: "2",
        terminal: false,
      },
      {
        ...streamFields,
        checkpoint,
        data: {
          headEventCursor: "12",
          oldestAvailableEventCursor: "9",
          reason: "backpressure",
          recovery: "resubscribe-without-cursor",
        },
        kind: "gap",
        sequence: "3",
        terminal: true,
      },
      {
        ...streamFields,
        data: {
          current: {
            instanceId: checkpoint.instanceId,
            policyRevision: checkpoint.policyRevision,
            principalId: checkpoint.principalId,
            scopeDigest,
          },
          reason: "policy_revoked",
          recovery: "reauthenticate-and-resnapshot",
        },
        kind: "reset",
        sequence: "4",
        terminal: true,
      },
      {
        ...streamFields,
        data: {
          error: {
            code: "saturated",
            message: "Observation capacity is exhausted.",
            retryable: true,
          },
        },
        kind: "error",
        sequence: "5",
        terminal: true,
      },
      {
        ...streamFields,
        checkpoint,
        data: { reason: "server_shutdown" },
        kind: "summary",
        sequence: "6",
        terminal: true,
      },
    ] as const;
    expect(
      frames.map((frame) => nodeApiObservationFrameSchema.parse(frame)),
    ).toEqual(frames);
  });

  it("fails closed when terminality or frame data does not match its kind", () => {
    expect(
      nodeApiObservationFrameSchema.safeParse({
        ...streamFields,
        checkpoint,
        data: {},
        kind: "heartbeat",
        sequence: "1",
        terminal: true,
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationFrameSchema.safeParse({
        ...streamFields,
        checkpoint,
        data: { records: [] },
        kind: "event",
        sequence: "1",
        terminal: false,
      }).success,
    ).toBe(false);
    expect(
      nodeApiObservationFrameSchema.safeParse({
        ...streamFields,
        checkpoint: { ...checkpoint, scopeDigest: "sha256:forged" },
        data: {},
        kind: "heartbeat",
        sequence: "1",
        terminal: false,
      }).success,
    ).toBe(false);
  });
});
