import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import {
  capabilityListSchema,
  createProtocolEnvelopeSchema,
  createRequestEnvelopeSchema,
  createRuntimeSchema,
  createSuccessEnvelopeSchema,
  INSTALLED_HARNESS_LIST_SCHEMA_VERSION,
  installedHarnessListParametersSchema,
  installedHarnessListResultSchema,
  INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
  integrationApplyCodexParametersSchema,
  integrationApplyCodexResultSchema,
  integrationApplyPiRpcParametersSchema,
  integrationApplyPiRpcResultSchema,
  integrationPlanCodexParametersSchema,
  integrationPlanCodexResultSchema,
  integrationPlanPiRpcParametersSchema,
  integrationPlanPiRpcResultSchema,
  integrationRemoveCodexParametersSchema,
  integrationRemoveCodexResultSchema,
  integrationRemovePiRpcParametersSchema,
  integrationRemovePiRpcResultSchema,
  integrationStatusCodexParametersSchema,
  integrationStatusCodexResultSchema,
  integrationStatusPiRpcParametersSchema,
  integrationStatusPiRpcResultSchema,
  LOCAL_NODE_FRAME_HEADER_BYTES,
  LOCAL_NODE_MAX_FRAME_CHUNKS,
  LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES,
  LOCAL_NODE_TOKEN_LENGTH,
  localNodeAuthenticatedRequestSchema,
  localNodeConnectionDescriptorSchema,
  localNodeReadyRecordSchema,
  localNodeResponseEnvelopeSchema,
  localNodeTokenSchema,
  MAIA_CONFIG_SCHEMA_ID,
  MAIA_PROTOCOL_VERSION,
  maiaConfigDocumentSchema,
  MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES,
  MAX_LOCAL_NODE_FRAME_BYTES,
  MAX_RECEIPT_LIST_PAGE_SIZE,
  protocolErrorEnvelopeSchema,
  receiptGetResultSchema,
  receiptListParametersSchema,
  receiptListResultSchema,
  runtimeProbeParametersSchema,
  runtimeProbeResultSchema,
} from "./index.js";

const runtimeSchema = <TSchema extends Schema.ConstraintDecoder<unknown>>(
  schema: TSchema,
) =>
  createRuntimeSchema(
    Schema.decodeUnknownSync(schema, {
      errors: "all",
      onExcessProperty: "error",
    }),
  );

const requestEnvelope = {
  kind: "request",
  messageId: "message_01",
  payload: { action: "ping" },
  protocolVersion: MAIA_PROTOCOL_VERSION,
} as const;

test("validates versioned envelopes and rejects unknown metadata", () => {
  const requestSchema = createRequestEnvelopeSchema(
    runtimeSchema(Schema.Struct({ action: Schema.Literal("ping") })),
  );
  const eventSchema = createProtocolEnvelopeSchema(
    runtimeSchema(Schema.Struct({ state: Schema.Literal("ready") })),
  );

  assert.deepEqual(requestSchema.parse(requestEnvelope), requestEnvelope);
  assert.equal(
    eventSchema.parse({
      kind: "event",
      messageId: "event_01",
      payload: { state: "ready" },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }).kind,
    "event",
  );
  assert.throws(() =>
    requestSchema.parse({ ...requestEnvelope, unexpected: true }),
  );
  assert.throws(() =>
    requestSchema.parse({
      ...requestEnvelope,
      protocolVersion: "maia.protocol/v2",
    }),
  );
});

test("validates success and structured error response envelopes", () => {
  const successSchema = createSuccessEnvelopeSchema(
    runtimeSchema(Schema.Struct({ ready: Schema.Boolean })),
  );
  const metadata = {
    correlationId: "message_01",
    kind: "response",
    messageId: "message_02",
    protocolVersion: MAIA_PROTOCOL_VERSION,
  } as const;

  assert.equal(
    successSchema.parse({
      ...metadata,
      payload: { ok: true, result: { ready: true } },
    }).payload.result.ready,
    true,
  );
  assert.equal(
    protocolErrorEnvelopeSchema.parse({
      ...metadata,
      payload: {
        error: {
          code: "not_supported",
          message: "The requested behavior is not implemented.",
          retryable: false,
        },
        ok: false,
      },
    }).payload.error.code,
    "not_supported",
  );
  assert.throws(() =>
    protocolErrorEnvelopeSchema.parse({
      ...metadata,
      payload: {
        error: {
          code: "not_supported",
          message: "Invalid extra error data.",
          retryable: false,
          secret: "must-not-pass",
        },
        ok: false,
      },
    }),
  );
});

test("preserves strict Effect Schema configuration boundaries", () => {
  const valid = {
    $schema: MAIA_CONFIG_SCHEMA_ID,
    connections: {
      primary: { endpoint: "https://api.example.test/v1" },
    },
    runtimes: {
      profiles: {
        local: { adapter: "codex-app-server" },
      },
    },
  } as const;

  assert.deepEqual(maiaConfigDocumentSchema.parse(valid), valid);
  assert.equal(maiaConfigDocumentSchema.safeParse(valid).success, true);
  assert.equal(
    maiaConfigDocumentSchema.parse({
      ...valid,
      connections: {
        primary: { endpoint: " https://api.example.test/v1 " },
      },
    }).connections?.primary?.endpoint,
    "https://api.example.test/v1",
  );
  assert.equal(
    maiaConfigDocumentSchema.safeParse({
      ...valid,
      connections: {
        ["invalid key"]: { endpoint: "https://api.example.test" },
      },
    }).success,
    false,
  );
  const invalidKeyFailure = maiaConfigDocumentSchema.safeParse({
    ...valid,
    connections: {
      ["also invalid"]: { endpoint: "https://api.example.test/also" },
      ["invalid key"]: { endpoint: "https://api.example.test/invalid" },
    },
  });
  assert.equal(invalidKeyFailure.success, false);
  if (!invalidKeyFailure.success) {
    assert.match(String(invalidKeyFailure.error), /\["invalid key"\]/u);
    assert.match(String(invalidKeyFailure.error), /\["also invalid"\]/u);
  }
  const hostileConnections = JSON.parse(
    '{"__proto__":{"endpoint":"https://api.example.test"}}',
  ) as unknown;
  assert.equal(
    maiaConfigDocumentSchema.safeParse({
      ...valid,
      connections: hostileConnections,
    }).success,
    false,
  );
  assert.equal(
    maiaConfigDocumentSchema.safeParse({
      ...valid,
      runtimes: {
        profiles: {
          ["invalid key"]: { adapter: "codex-app-server" },
        },
      },
    }).success,
    false,
  );
  assert.equal(
    maiaConfigDocumentSchema.safeParse({
      ...valid,
      connections: { primary: { endpoint: "not a URL" } },
    }).success,
    false,
  );
  assert.equal(
    maiaConfigDocumentSchema.safeParse({ ...valid, unexpected: true }).success,
    false,
  );
});

test("rejects malformed and conflicting capability descriptors", () => {
  const capabilities = [{ name: "runtime.probe", version: 1 }];

  assert.deepEqual(capabilityListSchema.parse(capabilities), capabilities);
  assert.throws(() =>
    capabilityListSchema.parse([
      ...capabilities,
      { name: "runtime.probe", version: 2 },
    ]),
  );
  const duplicateFailure = capabilityListSchema.safeParse([
    ...capabilities,
    { name: "runtime.probe", version: 2 },
    { name: "runtime.probe", version: 3 },
  ]);
  assert.equal(duplicateFailure.success, false);
  if (!duplicateFailure.success) {
    assert.match(String(duplicateFailure.error), /\[1\]\["name"\]/u);
    assert.match(String(duplicateFailure.error), /\[2\]\["name"\]/u);
  }
  assert.throws(() =>
    capabilityListSchema.parse([{ name: "Runtime Probe", version: 1 }]),
  );
  assert.throws(() =>
    capabilityListSchema.parse([{ name: "runtime.probe", version: 0 }]),
  );
  assert.throws(() =>
    capabilityListSchema.parse(
      Array.from({ length: 257 }, (_, index) => ({
        name: `runtime.capability_${String(index)}`,
        version: 1,
      })),
    ),
  );
});

test("validates the bounded desktop-local lifecycle contract", () => {
  const authenticatedRequest = {
    authentication: {
      scheme: "maia.local.bearer/v1",
      token: "A".repeat(LOCAL_NODE_TOKEN_LENGTH),
    },
    request: {
      kind: "request",
      messageId: "status_01",
      payload: { method: "node.status", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
  } as const;
  const ready = {
    endpoint: { address: "/tmp/maia/node.sock", transport: "unix" },
    instanceId: "instance_01",
    kind: "maia.node.ready",
    lifecycle: "ready",
    pid: 42,
    profile: "default",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    startedAt: "2026-08-08T00:00:00.000Z",
  } as const;

  assert.deepEqual(
    localNodeAuthenticatedRequestSchema.parse(authenticatedRequest),
    authenticatedRequest,
  );
  assert.equal(
    localNodeAuthenticatedRequestSchema.parse({
      ...authenticatedRequest,
      request: {
        ...authenticatedRequest.request,
        payload: { method: "node.shutdown", parameters: {} },
      },
    }).request.payload.method,
    "node.shutdown",
  );
  assert.deepEqual(localNodeReadyRecordSchema.parse(ready), ready);
  const descriptor = {
    ...ready,
    credentialPath: "/tmp/maia/auth.token",
    kind: "maia.node.connection",
    lifecycleOwner: "desktop",
  } as const;
  assert.deepEqual(
    localNodeConnectionDescriptorSchema.parse(descriptor),
    descriptor,
  );
  assert.equal(MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES, 8192);
  assert.equal(MAX_LOCAL_NODE_FRAME_BYTES, 1_048_576);
  assert.equal(LOCAL_NODE_FRAME_HEADER_BYTES, 4);
  assert.equal(LOCAL_NODE_MAX_FRAME_CHUNKS, 4096);
  assert.equal(LOCAL_NODE_TOKEN_LENGTH, 43);
  assert.equal(LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES, 100);
  assert.equal(
    localNodeTokenSchema.parse("A".repeat(LOCAL_NODE_TOKEN_LENGTH)).length,
    LOCAL_NODE_TOKEN_LENGTH,
  );
  assert.throws(() =>
    localNodeAuthenticatedRequestSchema.parse({
      ...authenticatedRequest,
      authentication: {
        ...authenticatedRequest.authentication,
        token: "too-short",
      },
    }),
  );
  const secret = "must-not-appear-in-validation-output";
  const secretFailure = localNodeAuthenticatedRequestSchema.safeParse({
    ...authenticatedRequest,
    authentication: {
      ...authenticatedRequest.authentication,
      token: secret,
    },
  });
  assert.equal(secretFailure.success, false);
  if (!secretFailure.success) {
    assert.doesNotMatch(String(secretFailure.error), new RegExp(secret, "u"));
  }
  ["node.status", "node.shutdown", "harness.installed.list", "context.show"]
    .flatMap((method) =>
      [[], "invalid", 1, { unexpected: true }].map((parameters) => ({
        method,
        parameters,
      })),
    )
    .forEach(({ method, parameters }) => {
      assert.throws(() =>
        localNodeAuthenticatedRequestSchema.parse({
          ...authenticatedRequest,
          request: {
            ...authenticatedRequest.request,
            payload: {
              method,
              parameters,
            },
          },
        }),
      );
    });
  assert.throws(() =>
    localNodeReadyRecordSchema.parse({
      ...ready,
      bearerToken: "must-not-pass",
    }),
  );
  assert.throws(() =>
    localNodeReadyRecordSchema.parse({
      ...ready,
      lifecycle: "failed",
    }),
  );
  assert.throws(() =>
    localNodeConnectionDescriptorSchema.parse({
      ...descriptor,
      credentialPath: "",
    }),
  );
  assert.throws(() =>
    localNodeConnectionDescriptorSchema.parse({
      ...descriptor,
      lifecycleOwner: "cli",
    }),
  );
});

test("exports the installed harness ordinary-read contract", () => {
  const request = {
    method: "harness.installed.list",
    parameters: {},
  } as const;
  const result = {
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
        reason: "platform_unsupported",
        selected: false,
        status: "unsupported",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Pi",
        harnessId: "pi",
        reason: "permission_denied",
        selected: false,
        status: "indeterminate",
      },
    ],
    method: "harness.installed.list",
    schemaVersion: INSTALLED_HARNESS_LIST_SCHEMA_VERSION,
  } as const;

  assert.deepEqual(
    installedHarnessListParametersSchema.parse({}),
    request.parameters,
  );
  assert.deepEqual(
    localNodeAuthenticatedRequestSchema.parse({
      authentication: {
        scheme: "maia.local.bearer/v1",
        token: "A".repeat(LOCAL_NODE_TOKEN_LENGTH),
      },
      request: {
        kind: "request",
        messageId: "harness_01",
        payload: request,
        protocolVersion: MAIA_PROTOCOL_VERSION,
      },
    }).request.payload,
    request,
  );
  assert.deepEqual(installedHarnessListResultSchema.parse(result), result);
  assert.equal(INSTALLED_HARNESS_LIST_SCHEMA_VERSION, 2);
  assert.equal(
    localNodeResponseEnvelopeSchema.parse({
      correlationId: "harness_01",
      kind: "response",
      messageId: "harness_02",
      payload: { ok: true, result },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }).payload.ok,
    true,
  );
  assert.throws(() =>
    installedHarnessListResultSchema.parse({
      ...result,
      items: [...result.items, result.items[3]],
    }),
  );
});

test("exports the Codex integration authorization contracts", () => {
  const requests = [
    {
      method: "integration.plan.codex",
      parameters: integrationPlanCodexParametersSchema.parse({
        integration: "codex",
      }),
    },
    {
      method: "integration.apply.codex",
      parameters: integrationApplyCodexParametersSchema.parse({
        commandId: "command_apply",
        planId: "plan_codex_01",
      }),
    },
    {
      method: "integration.status.codex",
      parameters: integrationStatusCodexParametersSchema.parse({
        integration: "codex",
      }),
    },
    {
      method: "integration.remove.codex",
      parameters: integrationRemoveCodexParametersSchema.parse({
        commandId: "command_remove",
        integration: "codex",
      }),
    },
  ] as const;

  requests.forEach((request) => {
    assert.deepEqual(
      localNodeAuthenticatedRequestSchema.parse({
        authentication: {
          scheme: "maia.local.bearer/v1",
          token: "A".repeat(LOCAL_NODE_TOKEN_LENGTH),
        },
        request: {
          kind: "request",
          messageId: "integration_01",
          payload: request,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
      }).request.payload,
      request,
    );
  });
  assert.equal(INTEGRATION_AUTHORIZATION_SCHEMA_VERSION, 1);
  assert.equal(
    integrationStatusCodexResultSchema.parse({
      integration: "codex",
      items: [
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ],
      method: "integration.status.codex",
      releaseQualified: false,
      schemaVersion: 1,
    }).items.length,
    1,
  );
  assert.equal(
    integrationPlanCodexResultSchema.safeParse({ method: "wrong" }).success,
    false,
  );
  assert.equal(
    integrationApplyCodexResultSchema.safeParse({ method: "wrong" }).success,
    false,
  );
  assert.equal(
    integrationRemoveCodexResultSchema.safeParse({ method: "wrong" }).success,
    false,
  );
});

test("exports the probe-only Pi RPC public contract candidates", () => {
  const requests = [
    {
      method: "integration.plan.pi-rpc",
      parameters: integrationPlanPiRpcParametersSchema.parse({
        integration: "pi-rpc",
      }),
    },
    {
      method: "integration.apply.pi-rpc",
      parameters: integrationApplyPiRpcParametersSchema.parse({
        commandId: "command_apply_pi_rpc",
        planId: "plan_pi_rpc_01",
      }),
    },
    {
      method: "integration.status.pi-rpc",
      parameters: integrationStatusPiRpcParametersSchema.parse({
        integration: "pi-rpc",
      }),
    },
    {
      method: "integration.remove.pi-rpc",
      parameters: integrationRemovePiRpcParametersSchema.parse({
        commandId: "command_remove_pi_rpc",
        integration: "pi-rpc",
      }),
    },
  ] as const;

  requests.forEach((request) => {
    assert.deepEqual(
      localNodeAuthenticatedRequestSchema.parse({
        authentication: {
          scheme: "maia.local.bearer/v1",
          token: "A".repeat(LOCAL_NODE_TOKEN_LENGTH),
        },
        request: {
          kind: "request",
          messageId: "integration_pi_rpc_01",
          payload: request,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
      }).request.payload,
      request,
    );
  });
  assert.equal(
    integrationStatusPiRpcResultSchema.parse({
      integration: "pi-rpc",
      items: [
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ],
      method: "integration.status.pi-rpc",
      releaseQualified: false,
      schemaVersion: 1,
    }).items.length,
    1,
  );
  assert.equal(
    integrationPlanPiRpcResultSchema.safeParse({ method: "wrong" }).success,
    false,
  );
  assert.equal(
    integrationApplyPiRpcResultSchema.safeParse({ method: "wrong" }).success,
    false,
  );
  assert.equal(
    integrationRemovePiRpcResultSchema.safeParse({ method: "wrong" }).success,
    false,
  );
  assert.deepEqual(runtimeProbeParametersSchema.parse({ runtime: "pi-rpc" }), {
    runtime: "pi-rpc",
  });
  assert.equal(
    runtimeProbeResultSchema.safeParse({
      adapter: "pi-rpc",
      authority: {
        modelTurn: false,
        ownerKind: "pi-rpc-probe",
        prompt: false,
        scope: "request",
        session: false,
        tools: false,
        workspace: false,
      },
      method: "runtime.probe",
      operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
      reason: "integration_not_authorized",
      releaseQualified: false,
      runtime: "pi",
      schemaVersion: 1,
      status: "unavailable",
      transport: "stdio-jsonl",
    }).success,
    true,
  );
});

test("exports the receipt list ordinary-read contract", () => {
  const request = {
    method: "receipt.list",
    parameters: {
      actor: "actor_local_user",
      limit: MAX_RECEIPT_LIST_PAGE_SIZE,
      method: "run.inbox.ack",
    },
  } as const;
  const result = {
    items: [
      {
        commandId: "command_01",
        createdAt: "2026-08-15T12:00:00.000Z",
        method: "run.inbox.ack",
        receiptId: "receipt_01",
        state: "succeeded",
        target: { id: "mailbox_01", type: "orchestration-mailbox" },
      },
    ],
    method: "receipt.list",
    nextCursor: "cursor_01",
  } as const;

  assert.deepEqual(receiptListParametersSchema.parse(request.parameters), {
    actor: "actor_local_user",
    limit: 32,
    method: "run.inbox.ack",
  });
  assert.deepEqual(
    localNodeAuthenticatedRequestSchema.parse({
      authentication: {
        scheme: "maia.local.bearer/v1",
        token: "A".repeat(LOCAL_NODE_TOKEN_LENGTH),
      },
      request: {
        kind: "request",
        messageId: "receipt_list_01",
        payload: request,
        protocolVersion: MAIA_PROTOCOL_VERSION,
      },
    }).request.payload,
    request,
  );
  assert.deepEqual(receiptListResultSchema.parse(result), result);
  assert.equal(
    localNodeResponseEnvelopeSchema.parse({
      correlationId: "receipt_list_01",
      kind: "response",
      messageId: "receipt_list_02",
      payload: { ok: true, result },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }).payload.ok,
    true,
  );
  assert.deepEqual(
    receiptGetResultSchema.parse({
      method: "receipt.get",
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "1",
        commandId: "command_01",
        createdAt: "2026-08-15T12:00:00.000Z",
        eventCursor: "1",
        method: "run.inbox.ack",
        receiptId: "receipt_01",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "mailbox_01", type: "orchestration-mailbox" },
        updatedAt: "2026-08-15T12:00:00.000Z",
      },
      result: { method: "run.inbox.ack" },
    }).method,
    "receipt.get",
  );
  assert.throws(() =>
    receiptListResultSchema.parse({
      ...result,
      items: [{ ...result.items[0], result: { leaked: true } }],
    }),
  );
});

test("validates status, shutdown, and structured local errors", () => {
  const metadata = {
    correlationId: "status_01",
    kind: "response",
    messageId: "response_01",
    protocolVersion: MAIA_PROTOCOL_VERSION,
  } as const;

  assert.equal(
    localNodeResponseEnvelopeSchema.parse({
      ...metadata,
      payload: {
        ok: true,
        result: {
          instanceId: "instance_01",
          lifecycle: "ready",
          method: "node.status",
          pid: 42,
          processResources: {
            activeTrees: 0,
            admission: {
              availableTrees: 128,
              capacity: 128,
              queuedSpawns: 0,
              state: "available",
              usedTrees: 0,
            },
            capability: {
              hardLimitEnforcement: "unavailable",
              metricSampling: "host_sampled",
              mode: "macos_cooperative",
              observedPressureTermination: "disabled",
              releaseQualified: false,
              sourceCandidate: true,
            },
            cleanupUnknownTrees: 0,
            fencedTrees: 0,
            nextStep: "none",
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
            pressure: "healthy",
            supervision: { trackedTrees: 0, watcherFibers: 0 },
          },
          profile: "default",
          startedAt: "2026-08-08T00:00:00.000Z",
          storage: {
            integrity: "ok",
            journalMode: "wal",
            schemaTag: "maia.node-storage/v2",
            schemaVersion: 2,
          },
        },
      },
    }).payload.ok,
    true,
  );
  assert.equal(
    localNodeResponseEnvelopeSchema.parse({
      ...metadata,
      payload: {
        error: {
          code: "authentication_failed",
          message: "Local authentication failed.",
          retryable: false,
        },
        ok: false,
      },
    }).payload.ok,
    false,
  );
});
