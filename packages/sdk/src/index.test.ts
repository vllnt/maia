import assert from "node:assert/strict";
import test from "node:test";

import * as Schema from "effect/Schema";

import {
  type CancellationSignal,
  createLocalNodeClient,
  createMaiaClient,
  createRuntimeSchema,
  type LocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  type MaiaTransport,
  type ReceiptListCursor,
  type ReceiptListItem,
  type ReceiptListParameters,
  type ReceiptListResult,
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

const inputSchema = runtimeSchema(
  Schema.Struct({ action: Schema.Literal("ping") }),
);
const outputSchema = runtimeSchema(Schema.Struct({ ready: Schema.Boolean }));

const request = {
  inputSchema: { parse: inputSchema.parse },
  messageId: "request_01",
  outputSchema: { parse: outputSchema.parse },
  payload: { action: "ping" },
} as const;

const liveTerminalCapability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

const liveTerminal = {
  capability: liveTerminalCapability,
  chunkHead: "1",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: "2026-08-12T08:00:00.000Z",
  eventHead: "2",
  generation: 1,
  id: "terminal_live_sdk_01",
  mutationHead: "9",
  projectId: "project_01",
  revision: "9",
  schemaVersion: "maia.terminal-session/v1alpha1",
  state: "running",
  updatedAt: "2026-08-12T08:00:00.000Z",
  viewport: { columns: 100, rows: 40 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

const liveReceiptBase = {
  actorId: "actor_local_user",
  capability: liveTerminalCapability,
  delivery: "new",
  recordedAt: liveTerminal.updatedAt,
  schemaVersion: "maia.terminal-mutation/v1alpha1",
  terminalGeneration: liveTerminal.generation,
  terminalId: liveTerminal.id,
  terminalRevision: liveTerminal.revision,
} as const;

const liveRequestOptions = (method: string) => ({
  messageId: `request_${method}`,
});

const desktopTerminalClientMethods = [
  "acquireTerminalController",
  "closeTerminal",
  "createTerminal",
  "listTerminalEvents",
  "listTerminals",
  "readTerminal",
  "releaseTerminalController",
  "requestTerminalController",
  "resizeTerminal",
  "showTerminal",
  "showTerminalControllerRequest",
  "signalTerminal",
  "writeTerminalInput",
] as const satisfies readonly (keyof LocalNodeClient)[];

void test("validates a request and response through an in-memory transport", async () => {
  let capturedMessageId: string | undefined;
  const transport: MaiaTransport = {
    request(envelope) {
      capturedMessageId = envelope.messageId;

      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_01",
        payload: { ok: true, result: { ready: true } },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  };
  const client = createMaiaClient(transport);

  assert.deepEqual(await client.request(request), { ready: true });
  assert.equal(capturedMessageId, "request_01");
});

void test("validates input and identifiers before calling transport", async () => {
  let callCount = 0;
  const client = createMaiaClient({
    request() {
      callCount += 1;
      return Promise.reject(new Error("must not be called"));
    },
  });

  await assert.rejects(
    client.request({ ...request, payload: { action: "invalid" } as never }),
    isClientError("invalid_request"),
  );
  await assert.rejects(
    client.request({ ...request, messageId: "invalid message id" }),
    isClientError("invalid_request"),
  );
  assert.equal(callCount, 0);
});

void test("rejects malformed, mismatched, and invalid in-memory responses", async () => {
  const malformedClient = createMaiaClient({
    request() {
      return Promise.resolve({ ready: true });
    },
  });
  const mismatchedClient = createMaiaClient({
    request() {
      return Promise.resolve({
        correlationId: "another_request",
        kind: "response",
        messageId: "response_02",
        payload: { ok: true, result: { ready: true } },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const invalidOutputClient = createMaiaClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_03",
        payload: { ok: true, result: { ready: "yes" } },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(
    malformedClient.request(request),
    isClientError("invalid_response"),
  );
  await assert.rejects(
    mismatchedClient.request(request),
    isClientError("correlation_mismatch"),
  );
  await assert.rejects(
    invalidOutputClient.request(request),
    isClientError("invalid_response"),
  );
});

void test("surfaces a structured error from an in-memory transport", async () => {
  const client = createMaiaClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_04",
        payload: {
          error: {
            code: "not_supported",
            message: "This operation is not implemented.",
            retryable: false,
          },
          ok: false,
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(client.request(request), (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "remote_error");
    assert.equal(error.remoteError?.code, "not_supported");
    return true;
  });
});

(["deadline_exceeded", "outcome_unknown", "saturated"] as const).forEach(
  (code) => {
    void test(`preserves the ${code} local-node category`, async () => {
      const client = createMaiaClient({
        request(envelope) {
          return Promise.resolve({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: `response_${code}`,
            payload: {
              error: {
                code,
                message: "The bounded operation did not complete.",
                retryable: code !== "outcome_unknown",
              },
              ok: false,
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          });
        },
      });

      await assert.rejects(client.request(request), (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, code);
        assert.equal(error.remoteError?.code, code);
        return true;
      });
    });
  },
);

void test("wraps failures and forwards cancellation to in-memory transport", async () => {
  const signal: CancellationSignal = new AbortController().signal;
  let capturedSignal: CancellationSignal | undefined;
  const client = createMaiaClient({
    request(_envelope, options) {
      capturedSignal = options?.signal;
      return Promise.reject(new Error("offline"));
    },
  });

  await assert.rejects(
    client.request({ ...request, signal }),
    isClientError("transport_failure"),
  );
  assert.equal(capturedSignal, signal);
});

void test("fails cancelled requests before invoking the transport", async () => {
  const controller = new AbortController();
  controller.abort();
  let callCount = 0;
  const client = createMaiaClient({
    request() {
      callCount += 1;
      return Promise.reject(new Error("must not be called"));
    },
  });

  await assert.rejects(
    client.request({ ...request, signal: controller.signal }),
    isClientError("cancelled"),
  );
  assert.equal(callCount, 0);
});

void test("routes typed project and workspace queries through the neutral client", async () => {
  const methods: string[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      const result =
        payload.method === "project.list"
          ? { items: [], method: "project.list" }
          : {
              checkouts: [],
              method: "workspace.show",
              workspace: {
                createdAt: "2026-08-09T20:00:00.000Z",
                id: "workspace_01",
                kind: "local-main",
                name: "main",
                projectId: "project_01",
                revision: "1",
                schemaVersion: 1,
                state: "ready",
                updatedAt: "2026-08-09T20:00:00.000Z",
              },
            };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.doesNotReject(
    client.listProjects(
      { afterCursor: "0", limit: 20 },
      { messageId: "request_project_list" },
    ),
  );
  await assert.doesNotReject(
    client.showWorkspace(
      { workspaceId: "workspace_01" },
      { messageId: "request_workspace_show" },
    ),
  );
  assert.deepEqual(methods, ["project.list", "workspace.show"]);
});

void test("routes typed multi-project Workspace operations", async () => {
  const methods: string[] = [];
  const recordedAt = "2026-08-09T20:00:00.000Z";
  const workspace = {
    createdAt: recordedAt,
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision: "2",
    schemaVersion: 1,
    state: "ready",
    updatedAt: recordedAt,
  } as const;
  const context = {
    contextRevision: "2",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "2",
      focus: { projectId: "project_02", repositoryId: "repository_02" },
      members: [
        {
          projectId: "project_01",
          projectRevision: "1",
          repositoryId: "repository_01",
          repositoryRevision: "1",
        },
        {
          projectId: "project_02",
          projectRevision: "1",
          repositoryId: "repository_02",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: workspace.id,
      workspaceRevision: workspace.revision,
    },
    updatedAt: recordedAt,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  } as const;
  const receipt = (method: string) => ({
    actorId: "actor_local_user",
    aggregateRevision: workspace.revision,
    commandId: "command_01",
    createdAt: recordedAt,
    eventCursor: "2",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: workspace.id, type: "workspace" },
    updatedAt: recordedAt,
  });
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      let result: unknown = { context, method: payload.method, workspace };
      if (payload.method === "workspace.membership.attach") {
        result = {
          context,
          delivery: "new",
          membership: {
            projectId: "project_02",
            repositoryId: "repository_02",
            workspaceId: workspace.id,
          },
          method: payload.method,
          receipt: receipt(payload.method),
          workspace,
        };
      }
      if (payload.method === "workspace.select") {
        result = {
          context,
          delivery: "new",
          method: payload.method,
          receipt: receipt(payload.method),
          workspace,
        };
      }
      if (envelope.messageId === "request_bad_attach") {
        result = {
          ...(result as Record<string, unknown>),
          receipt: { ...receipt(payload.method), commandId: "command_other" },
        };
      }
      if (envelope.messageId === "request_bad_select") {
        result = {
          ...(result as Record<string, unknown>),
          context: {
            ...context,
            systemPromptInput: {
              ...context.systemPromptInput,
              focus: {
                projectId: "project_01",
                repositoryId: "repository_01",
              },
            },
          },
        };
      }
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await client.attachWorkspaceMembership(
    {
      commandId: "command_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    { messageId: "request_workspace_attach" },
  );
  await client.selectWorkspace(
    {
      commandId: "command_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
    { messageId: "request_workspace_select" },
  );
  await client.showWorkspaceContext(
    {},
    { messageId: "request_workspace_context" },
  );
  assert.deepEqual(methods, [
    "workspace.membership.attach",
    "workspace.select",
    "workspace.context.show",
  ]);
  const mutation = {
    commandId: "command_01",
    expectedContextRevision: "1",
    expectedWorkspaceRevision: "1",
    projectId: "project_02",
    repositoryId: "repository_02",
    workspaceId: "workspace_01",
  } as const;
  await assert.rejects(
    client.attachWorkspaceMembership(mutation, {
      messageId: "request_bad_attach",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    client.selectWorkspace(mutation, { messageId: "request_bad_select" }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("creates one exact-loopback monitor bootstrap through the neutral client", async () => {
  let requestMethod = "";
  const result = {
    expiresAt: "2026-08-17T12:01:00.000Z",
    instanceId: "instance_monitor",
    method: "monitor.bootstrap.create",
    url: `http://127.0.0.1:43123/#bootstrap=${"a".repeat(43)}`,
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      requestMethod = (envelope.payload as { readonly method: string }).method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_monitor",
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  assert.deepEqual(
    await client.createMonitorBootstrap({ messageId: "request_monitor" }),
    result,
  );
  assert.equal(requestMethod, "monitor.bootstrap.create");
});

void test("routes the unavailable execution catalog and workspace selection", async () => {
  const methods: string[] = [];
  const workspace = {
    createdAt: "2026-08-17T12:00:00.000Z",
    id: "workspace_01",
    kind: "local-main",
    name: "main",
    projectId: "project_01",
    revision: "2",
    schemaVersion: 1,
    state: "ready",
    updatedAt: "2026-08-17T12:00:00.000Z",
  } as const;
  const selection = {
    id: "execution_profile_local_host",
    kind: "profile",
  } as const;
  const resolution = {
    reason: "local_provider_unbound",
    selectedProfileId: "execution_profile_local_host",
    selection,
    source: "workspace",
    status: "unavailable",
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      const result = (() => {
        if (payload.method === "execution.catalog.get") {
          return {
            defaultPolicyId: "placement_policy_local_default",
            method: "execution.catalog.get",
            policies: [
              {
                builtIn: true,
                id: "placement_policy_local_default",
                name: "Local default",
                profileIds: ["execution_profile_local_host"],
                revision: "1",
                schemaVersion: "maia.execution/v1alpha1",
              },
            ],
            profiles: [
              {
                builtIn: true,
                id: "execution_profile_local_host",
                name: "Local host",
                providerId: "provider_local_host",
                revision: "1",
                schemaVersion: "maia.execution/v1alpha1",
              },
            ],
            providers: [
              {
                binding: "unavailable",
                builtIn: true,
                deploymentMode: "agentless",
                id: "provider_local_host",
                kind: "local-host",
                reason: "local_provider_unbound",
                releaseQualified: false,
                revision: "1",
                schemaVersion: "maia.execution/v1alpha1",
                trust: "trusted_host",
                unsupportedCapabilities: ["isolation", "ports", "snapshots"],
              },
            ],
          };
        }
        if (payload.method === "execution.file.read") {
          return {
            delivery: "new",
            method: "execution.file.read",
            operation: {
              commandId: "command_execution_file_read",
              id: "operation_execution_file_read",
              instanceId: "exec_01",
              instanceRevision: "2",
              revision: "1",
              schemaVersion: "maia.execution/v1alpha1",
              state: "prepared",
            },
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "2",
              commandId: "command_execution_file_read",
              createdAt: workspace.updatedAt,
              eventCursor: "2",
              method: "execution.file.read",
              receiptId: "receipt_execution_file_read",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: "exec_01", type: "execution_instance" },
              updatedAt: workspace.updatedAt,
            },
          };
        }
        if (payload.method === "execution.command.run") {
          return {
            delivery: "new",
            method: "execution.command.run",
            operation: {
              cleanup: "pending",
              commandId: "command_execution_run",
              id: "operation_execution_run",
              instanceId: "exec_01",
              instanceRevision: "2",
              revision: "1",
              schemaVersion: "maia.execution/v1alpha1",
              state: "prepared",
            },
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "2",
              commandId: "command_execution_run",
              createdAt: workspace.updatedAt,
              eventCursor: "2",
              method: "execution.command.run",
              receiptId: "receipt_execution_run",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: "exec_01", type: "execution_instance" },
              updatedAt: workspace.updatedAt,
            },
          };
        }
        if (payload.method === "workspace.execution.show") {
          return {
            binding: {
              selection,
              workspaceId: workspace.id,
              workspaceRevision: workspace.revision,
            },
            instance: {
              id: "exec_01",
              profileId: "execution_profile_local_host",
              providerId: "provider_local_host",
              revision: "1",
              schemaVersion: "maia.execution/v1alpha1",
              state: "folder-bound",
              workspaceId: workspace.id,
            },
            method: "workspace.execution.show",
            resolution,
            workspace,
          };
        }
        return {
          binding: {
            selection,
            workspaceId: workspace.id,
            workspaceRevision: workspace.revision,
          },
          delivery: "new",
          method: "workspace.execution.configure",
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "2",
            commandId: "command_execution_01",
            createdAt: workspace.updatedAt,
            eventCursor: "2",
            method: "workspace.execution.configure",
            receiptId: "receipt_execution_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: workspace.id, type: "workspace" },
            updatedAt: workspace.updatedAt,
          },
          resolution,
          workspace,
        };
      })();
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await client.readExecutionCatalog({}, { messageId: "request_catalog" });
  await client.readExecutionFile(
    {
      commandId: "command_execution_file_read",
      expectedRevision: "1",
      instanceId: "exec_01",
      relativePath: "README.md",
    },
    { messageId: "request_read_execution_file" },
  );
  await client.runExecutionCommand(
    {
      argv: ["--version"],
      commandId: "command_execution_run",
      executable: "/usr/bin/true",
      expectedRevision: "1",
      instanceId: "exec_01",
    },
    { messageId: "request_run_execution" },
  );
  await client.showWorkspaceExecution(
    { workspaceId: workspace.id },
    { messageId: "request_show_execution" },
  );
  await client.configureWorkspaceExecution(
    {
      commandId: "command_execution_01",
      expectedRevision: "1",
      operation: "set",
      selection,
      workspaceId: workspace.id,
    },
    { messageId: "request_configure_execution" },
  );
  assert.deepEqual(methods, [
    "execution.catalog.get",
    "execution.file.read",
    "execution.command.run",
    "workspace.execution.show",
    "workspace.execution.configure",
  ]);
});

void test("routes typed session ledger queries through the neutral client", async () => {
  const methods: string[] = [];
  const resultByMethod = new Map<string, unknown>([
    [
      "session.create",
      {
        delivery: "new",
        method: "session.create",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "1",
          commandId: "command_create_pi_01",
          createdAt: "2026-08-10T08:00:00.000Z",
          eventCursor: "1",
          method: "session.create",
          receiptId: "receipt_create_pi_01",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: "session_pi_01", type: "session" },
          updatedAt: "2026-08-10T08:00:00.000Z",
        },
        session: {
          createdAt: "2026-08-10T08:00:00.000Z",
          id: "session_pi_01",
          profile: "pi-rpc",
          projectId: "project_01",
          revision: "1",
          runtime: "pi",
          schemaVersion: 3,
          state: "idle",
          updatedAt: "2026-08-10T08:00:00.000Z",
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
      },
    ],
    [
      "session.events.list",
      {
        headSessionCursor: "1",
        items: [],
        method: "session.events.list",
        sessionId: "session_01",
      },
    ],
    ["session.list", { items: [], method: "session.list" }],
    [
      "session.start",
      {
        delivery: "new",
        method: "session.start",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "2",
          commandId: "command_start_01",
          createdAt: "2026-08-10T08:00:00.000Z",
          eventCursor: "2",
          method: "session.start",
          receiptId: "receipt_start_01",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: "session_01", type: "session" },
          updatedAt: "2026-08-10T08:00:00.000Z",
        },
        session: {
          createdAt: "2026-08-10T08:00:00.000Z",
          id: "session_01",
          profile: "codex",
          projectId: "project_01",
          revision: "2",
          runtime: "codex",
          schemaVersion: 3,
          state: "starting",
          updatedAt: "2026-08-10T08:00:00.000Z",
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
      },
    ],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      const result = resultByMethod.get(payload.method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_session_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.doesNotReject(
    client.createSession(
      {
        commandId: "command_create_pi_01",
        expectedRevision: "0",
        profile: "pi-rpc",
        runtime: "pi",
        workspaceId: "workspace_01",
      },
      { messageId: "request_session_create_pi" },
    ),
  );
  await assert.doesNotReject(
    client.listSessions(
      { afterCursor: "0", limit: 20, projectId: "project_01" },
      { messageId: "request_session_list" },
    ),
  );
  await assert.doesNotReject(
    client.listSessionEvents(
      {
        afterSessionCursor: "0",
        limit: 20,
        sessionId: "session_01",
      },
      { messageId: "request_session_events" },
    ),
  );
  await assert.doesNotReject(
    client.startSession(
      {
        commandId: "command_start_01",
        expectedRevision: "1",
        sessionId: "session_01",
      },
      { messageId: "request_session_start" },
    ),
  );
  assert.deepEqual(methods, [
    "session.create",
    "session.list",
    "session.events.list",
    "session.start",
  ]);
});

void test("routes typed turn commands and queries through the neutral client", async () => {
  const methods: string[] = [];
  const queuedTurn = {
    createdAt: "2026-08-10T08:00:00.000Z",
    id: "turn_01",
    input: { text: "Inspect the repository.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_01",
    sessionRevision: "3",
    state: "queued",
    updatedAt: "2026-08-10T08:00:00.000Z",
  } as const;
  const turnReceipt = {
    actorId: "actor_local_user",
    aggregateRevision: "3",
    commandId: "command_turn_01",
    createdAt: "2026-08-10T08:00:00.000Z",
    eventCursor: "3",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_01", type: "turn" },
    updatedAt: "2026-08-10T08:00:00.000Z",
  } as const;
  const resultByMethod = new Map<string, unknown>([
    [
      "turn.interrupt",
      {
        delivery: "new",
        method: "turn.interrupt",
        receipt: { ...turnReceipt, eventCursor: "8", method: "turn.interrupt" },
        turn: { ...queuedTurn, revision: "5", state: "running" },
      },
    ],
    [
      "turn.send",
      {
        delivery: "new",
        method: "turn.send",
        receipt: turnReceipt,
        turn: queuedTurn,
      },
    ],
    ["turn.show", { method: "turn.show", turn: queuedTurn }],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_turn_${String(methods.length)}`,
        payload: { ok: true, result: resultByMethod.get(payload.method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.doesNotReject(
    client.sendTurn(
      {
        commandId: "command_turn_01",
        expectedRevision: "2",
        input: queuedTurn.input,
        sessionId: queuedTurn.sessionId,
      },
      { messageId: "request_turn_send" },
    ),
  );
  await assert.doesNotReject(
    client.showTurn(
      { turnId: queuedTurn.id },
      { messageId: "request_turn_show" },
    ),
  );
  await assert.doesNotReject(
    client.interruptTurn(
      {
        commandId: "command_turn_01",
        expectedRevision: "3",
        turnId: queuedTurn.id,
      },
      { messageId: "request_turn_interrupt" },
    ),
  );
  assert.deepEqual(methods, ["turn.send", "turn.show", "turn.interrupt"]);
});

void test("rejects a turn.interrupt result that smuggles private fields", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_turn_interrupt_hostile",
        payload: {
          ok: true,
          result: {
            delivery: "new",
            method: "turn.interrupt",
            nativeRequired: true,
            phase: "prepared",
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "1",
              commandId: "command_turn_01",
              createdAt: "2026-08-10T08:00:00.000Z",
              eventCursor: "8",
              method: "turn.interrupt",
              receiptId: "receipt_turn_01",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: "turn_01", type: "turn" },
              updatedAt: "2026-08-10T08:00:00.000Z",
            },
            runtimeTurnId: "codex_turn_01",
            threadId: "thread_01",
            turn: {
              createdAt: "2026-08-10T08:00:00.000Z",
              id: "turn_01",
              input: { text: "Inspect the repository.", type: "text" },
              revision: "5",
              schemaVersion: 1,
              sessionId: "session_01",
              sessionRevision: "4",
              state: "running",
              updatedAt: "2026-08-10T08:00:00.000Z",
            },
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(
    client.interruptTurn(
      {
        commandId: "command_turn_01",
        expectedRevision: "3",
        turnId: "turn_01",
      },
      { messageId: "request_turn_interrupt_hostile" },
    ),
    isClientError("invalid_response"),
  );
});

void test("routes the durable unavailable terminal contract", async () => {
  const methods: string[] = [];
  const terminal = {
    chunkHead: "0",
    createdAt: "2026-08-11T18:00:00.000Z",
    id: "terminal_01",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 1,
    state: "unavailable",
    unavailability: {
      code: "terminal_containment_unsupported",
      platform: "darwin",
    },
    updatedAt: "2026-08-11T18:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const resultByMethod = new Map<string, unknown>([
    [
      "terminal.create",
      {
        accepted: false,
        delivery: "new",
        method: "terminal.create",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "1",
          commandId: "command_terminal_01",
          createdAt: terminal.createdAt,
          eventCursor: "1",
          method: "terminal.create",
          receiptId: "receipt_terminal_01",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: terminal.id, type: "terminal" },
          updatedAt: terminal.updatedAt,
        },
        terminal,
      },
    ],
    [
      "terminal.events.list",
      {
        headTerminalCursor: "1",
        items: [],
        method: "terminal.events.list",
        terminalId: terminal.id,
      },
    ],
    ["terminal.list", { items: [terminal], method: "terminal.list" }],
    [
      "terminal.read",
      {
        headChunkCursor: "0",
        items: [],
        method: "terminal.read",
        terminalId: terminal.id,
      },
    ],
    ["terminal.show", { method: "terminal.show", terminal }],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      methods.push(payload.method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_terminal_${String(methods.length)}`,
        payload: { ok: true, result: resultByMethod.get(payload.method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await client.createTerminal(
    {
      commandId: "command_terminal_01",
      expectedRevision: "0",
      workspaceId: terminal.workspaceId,
    },
    { messageId: "request_terminal_create" },
  );
  await client.listTerminals(
    { afterCursor: "0", limit: 1, workspaceId: terminal.workspaceId },
    { messageId: "request_terminal_list" },
  );
  await client.listTerminalEvents(
    { afterTerminalCursor: "0", limit: 1, terminalId: terminal.id },
    { messageId: "request_terminal_events" },
  );
  await client.readTerminal(
    { afterChunkCursor: "0", limit: 1, terminalId: terminal.id },
    { messageId: "request_terminal_read" },
  );
  await client.showTerminal(
    { terminalId: terminal.id },
    { messageId: "request_terminal_show" },
  );
  assert.deepEqual(methods, [
    "terminal.create",
    "terminal.list",
    "terminal.events.list",
    "terminal.read",
    "terminal.show",
  ]);
});

void test("exposes exactly the bounded Desktop terminal client surface", () => {
  const client = createLocalNodeClient({
    request: () => Promise.reject(new Error("must not be called")),
  });
  const actual = Object.keys(client).filter(
    (method) =>
      method.includes("Terminal") &&
      method !== "settleOrchestrationDispatchTerminal",
  );

  assert.deepEqual(actual.sort(), [...desktopTerminalClientMethods].sort());
});

void test("routes every active live terminal method through exact wire decoders", async () => {
  const controllerRequest = {
    capability: liveTerminalCapability,
    expiresAt: "2026-08-12T08:00:30.000Z",
    id: "controller_request_sdk_01",
    requestedAt: liveTerminal.createdAt,
    state: "ready",
    terminalGeneration: 1,
    terminalId: liveTerminal.id,
  } as const;
  const lease = {
    capability: liveTerminalCapability,
    epoch: "1",
    expiresAt: controllerRequest.expiresAt,
    id: "controller_sdk_01",
    revision: "1",
    state: "active",
    terminalGeneration: 1,
    terminalId: liveTerminal.id,
  } as const;
  const controllerReceipt = (
    method:
      | "terminal.controller.acquire"
      | "terminal.controller.release"
      | "terminal.controller.request",
    operation:
      "controller.acquire" | "controller.release" | "controller.request",
    sequence: number,
  ) => ({
    ...liveReceiptBase,
    commandId: `command_sdk_${String(sequence)}`,
    method,
    mutationSequence: sequence,
    nativeAcknowledgement: { fact: "not_applicable" },
    operation,
    receiptId: `receipt_sdk_${String(sequence)}`,
  });
  const resultByMethod = new Map<string, unknown>([
    [
      "terminal.controller.acquire",
      {
        lease,
        method: "terminal.controller.acquire",
        outcome: "acknowledged",
        receipt: controllerReceipt(
          "terminal.controller.acquire",
          "controller.acquire",
          3,
        ),
      },
    ],
    [
      "terminal.controller.release",
      {
        lease: { ...lease, state: "released" },
        method: "terminal.controller.release",
        outcome: "acknowledged",
        receipt: controllerReceipt(
          "terminal.controller.release",
          "controller.release",
          4,
        ),
      },
    ],
    [
      "terminal.controller.request",
      {
        controllerRequest,
        method: "terminal.controller.request",
        outcome: "acknowledged",
        receipt: controllerReceipt(
          "terminal.controller.request",
          "controller.request",
          2,
        ),
      },
    ],
    [
      "terminal.controller.request.show",
      { controllerRequest, method: "terminal.controller.request.show" },
    ],
    [
      "terminal.create",
      {
        accepted: true,
        delivery: "new",
        method: "terminal.create",
        outcome: "acknowledged",
        receipt: {
          ...liveReceiptBase,
          commandId: "command_sdk_create",
          method: "terminal.create",
          mutationSequence: 1,
          nativeAcknowledgement: { fact: "generation_started" },
          nativeOperationSequence: 1,
          operation: "create",
          receiptId: "receipt_sdk_create",
        },
        terminal: liveTerminal,
      },
    ],
    [
      "terminal.input.write",
      {
        acceptedBytes: 4,
        inputId: "input_sdk_01",
        inputSequence: 1,
        method: "terminal.input.write",
        outcome: "acknowledged",
        receipt: {
          ...liveReceiptBase,
          commandId: "command_sdk_write",
          method: "terminal.input.write",
          mutationSequence: 5,
          nativeAcknowledgement: {
            acceptedBytes: 4,
            byteLength: 4,
            fact: "pty_master_all_bytes_accepted",
            inputId: "input_sdk_01",
            inputSequence: 1,
            sha256:
              "dda7bd73040d5a2e2f6b9be13f8d28c1414ec95ac69c850518b322b5cd1c885a",
          },
          nativeOperationSequence: 2,
          operation: "write",
          receiptId: "receipt_sdk_write",
        },
        terminal: liveTerminal,
      },
    ],
    [
      "terminal.session.close",
      {
        method: "terminal.session.close",
        outcome: "acknowledged",
        receipt: {
          ...liveReceiptBase,
          commandId: "command_sdk_close",
          method: "terminal.session.close",
          mutationSequence: 8,
          nativeAcknowledgement: {
            fact: "known_identity_members_complete",
            unknownSurvivorExclusion: "unavailable",
          },
          nativeOperationSequence: 5,
          operation: "close",
          receiptId: "receipt_sdk_close",
        },
        terminal: {
          ...liveTerminal,
          cleanup: {
            semantic: "known_identity_members_complete",
            state: "known_identity_members_complete",
            unknownSurvivorExclusion: "unavailable",
          },
          exit: { code: 0, observedAt: liveTerminal.updatedAt },
          state: "exited",
        },
      },
    ],
    [
      "terminal.session.resize",
      {
        method: "terminal.session.resize",
        outcome: "acknowledged",
        receipt: {
          ...liveReceiptBase,
          commandId: "command_sdk_resize",
          method: "terminal.session.resize",
          mutationSequence: 6,
          nativeAcknowledgement: {
            columns: 100,
            fact: "tiocswinsz_succeeded",
            rows: 40,
          },
          nativeOperationSequence: 3,
          operation: "resize",
          receiptId: "receipt_sdk_resize",
        },
        terminal: liveTerminal,
      },
    ],
    [
      "terminal.session.signal",
      {
        method: "terminal.session.signal",
        outcome: "acknowledged",
        receipt: {
          ...liveReceiptBase,
          commandId: "command_sdk_signal",
          method: "terminal.session.signal",
          mutationSequence: 7,
          nativeAcknowledgement: {
            fact: "tiocsig_succeeded",
            signal: "interrupt",
          },
          nativeOperationSequence: 4,
          operation: "signal",
          receiptId: "receipt_sdk_signal",
        },
        terminal: liveTerminal,
      },
    ],
  ]);
  const payloads: {
    readonly method: string;
    readonly parameters: unknown;
  }[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      payloads.push(payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_live_terminal_${String(payloads.length)}`,
        payload: { ok: true, result: resultByMethod.get(payload.method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const fence = {
    commandId: "command_sdk_fence",
    controller: {
      epoch: lease.epoch,
      expiresAt: lease.expiresAt,
      id: lease.id,
      revision: lease.revision,
      terminalGeneration: 1,
      terminalId: liveTerminal.id,
    },
    expectedTerminalRevision: liveTerminal.revision,
    terminalId: liveTerminal.id,
  } as const;
  await client.createTerminal(
    {
      columns: 80,
      commandId: "command_sdk_create",
      expectedRevision: "0",
      mode: "interactive",
      rows: 24,
      workspaceId: liveTerminal.workspaceId,
    },
    liveRequestOptions("create"),
  );
  await client.requestTerminalController(
    {
      commandId: "command_sdk_2",
      requestedLeaseDurationMs: 30_000,
      terminalGeneration: 1,
      terminalId: liveTerminal.id,
    },
    liveRequestOptions("request"),
  );
  await client.showTerminalControllerRequest(
    {
      controllerRequestId: controllerRequest.id,
      terminalGeneration: 1,
      terminalId: liveTerminal.id,
    },
    liveRequestOptions("request_show"),
  );
  await client.acquireTerminalController(
    {
      commandId: "command_sdk_3",
      controllerRequestId: controllerRequest.id,
      expectedTerminalRevision: liveTerminal.revision,
      terminalGeneration: 1,
      terminalId: liveTerminal.id,
    },
    liveRequestOptions("acquire"),
  );
  await client.releaseTerminalController(
    { ...fence, commandId: "command_sdk_4" },
    liveRequestOptions("release"),
  );
  await client.writeTerminalInput(
    {
      ...fence,
      bytesBase64: Buffer.from("pwd\n").toString("base64"),
      commandId: "command_sdk_write",
      inputId: "input_sdk_01",
      inputSequence: 1,
    },
    liveRequestOptions("write"),
  );
  await client.resizeTerminal(
    { ...fence, columns: 100, commandId: "command_sdk_resize", rows: 40 },
    liveRequestOptions("resize"),
  );
  await client.signalTerminal(
    { ...fence, commandId: "command_sdk_signal", signal: "interrupt" },
    liveRequestOptions("signal"),
  );
  await client.closeTerminal(
    { ...fence, commandId: "command_sdk_close" },
    liveRequestOptions("close"),
  );
  assert.deepEqual(
    payloads.map(({ method }) => method),
    [
      "terminal.create",
      "terminal.controller.request",
      "terminal.controller.request.show",
      "terminal.controller.acquire",
      "terminal.controller.release",
      "terminal.input.write",
      "terminal.session.resize",
      "terminal.session.signal",
      "terminal.session.close",
    ],
  );
  assert.deepEqual(payloads[5]?.parameters, {
    ...fence,
    bytesBase64: "cHdkCg==",
    commandId: "command_sdk_write",
    inputId: "input_sdk_01",
    inputSequence: 1,
  });
});

void test("rejects a cross-terminal live controller response", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_cross_terminal",
        payload: {
          ok: true,
          result: {
            controllerRequest: {
              capability: liveTerminalCapability,
              expiresAt: liveTerminal.updatedAt,
              id: "controller_request_cross_terminal",
              requestedAt: liveTerminal.createdAt,
              state: "ready",
              terminalGeneration: 1,
              terminalId: "terminal_other",
            },
            method: "terminal.controller.request",
            outcome: "acknowledged",
            receipt: {
              ...liveReceiptBase,
              commandId: "command_cross_terminal",
              method: "terminal.controller.request",
              mutationSequence: 2,
              nativeAcknowledgement: { fact: "not_applicable" },
              operation: "controller.request",
              receiptId: "receipt_cross_terminal",
            },
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  await assert.rejects(
    client.requestTerminalController(
      {
        commandId: "command_cross_terminal",
        requestedLeaseDurationMs: 30_000,
        terminalGeneration: 1,
        terminalId: liveTerminal.id,
      },
      { messageId: "request_cross_terminal" },
    ),
    isClientError("invalid_response"),
  );
});

void test("routes and validates a typed runtime probe", async () => {
  let observedMethod = "";
  const client = createLocalNodeClient({
    request(envelope) {
      observedMethod = (envelope.payload as { readonly method: string }).method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_runtime_probe",
        payload: {
          ok: true,
          result: {
            adapter: "codex-app-server",
            executableVersion: "0.147.0",
            handshakeMilliseconds: 21,
            method: "runtime.probe",
            platform: { family: "unix", os: "macos" },
            runtime: "codex",
            schemaVersion: 1,
            status: "ready",
            transport: "stdio-jsonl",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const result = await client.probeRuntime(
    { runtime: "codex" },
    { messageId: "request_runtime_probe" },
  );

  assert.equal(observedMethod, "runtime.probe");
  assert.equal(result.status, "ready");
});

void test("routes typed Codex integration status through the neutral client", async () => {
  let observedMethod = "";
  let observedParameters: unknown;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observedMethod = payload.method;
      observedParameters = payload.parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_integration_status",
        payload: {
          ok: true,
          result: {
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
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const result = await client.statusCodexIntegration(
    { integration: "codex" },
    { messageId: "request_integration_status" },
  );

  assert.equal(observedMethod, "integration.status.codex");
  assert.deepEqual(observedParameters, { integration: "codex" });
  assert.equal(result.items[0]?.authorizationAvailable, false);
});

void test("routes the closed installed-harness inventory through the neutral client", async () => {
  let observedMethod = "";
  let observedParameters: unknown;
  const items = [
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
  ] as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observedMethod = payload.method;
      observedParameters = payload.parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_installed_harness_list",
        payload: {
          ok: true,
          result: {
            items,
            method: "harness.installed.list",
            schemaVersion: 2,
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const result = await client.listInstalledHarnesses(
    {},
    { messageId: "request_installed_harness_list" },
  );

  assert.equal(observedMethod, "harness.installed.list");
  assert.deepEqual(observedParameters, {});
  assert.deepEqual(result.items, items);
  assert.equal(result.method, "harness.installed.list");
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.items.length, 5);
  assert.deepEqual(
    result.items.map((item) => item.harnessId),
    ["codex", "cursor", "grok", "mistral-vibe", "pi"],
  );
  assert.deepEqual(
    result.items.map((item) => ({
      authorized: item.authorized,
      selected: item.selected,
    })),
    [
      { authorized: false, selected: false },
      { authorized: false, selected: false },
      { authorized: false, selected: false },
      { authorized: false, selected: false },
      { authorized: false, selected: false },
    ],
  );
});

void test("rejects installed-harness inventory that adds a row or authorization", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_installed_harness_list_invalid",
        payload: {
          ok: true,
          result: {
            items: [
              {
                authorized: true,
                detected: true,
                displayName: "Codex",
                harnessId: "codex",
                selected: true,
                status: "detected",
              },
            ],
            method: "harness.installed.list",
            schemaVersion: 2,
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(
    client.listInstalledHarnesses(
      {},
      { messageId: "request_installed_harness_list_invalid" },
    ),
    isClientError("invalid_response"),
  );
});

void test("lists bounded credential-free provider pool summaries", async () => {
  let observedMethod: string | undefined;
  let observedParameters: unknown;
  const pools = [
    {
      availableCredentialCount: 2,
      credentialCount: 3,
      default: true,
      model: "openai-codex/gpt-5.5",
      poolId: "pool_openai_codex",
      providerId: "openai-codex",
    },
  ] as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observedMethod = payload.method;
      observedParameters = payload.parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_provider_pool_list",
        payload: {
          ok: true,
          result: {
            method: "provider.pool.list",
            pools,
            releaseQualified: false,
            schemaVersion: "maia.provider/v1",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const result = await client.listProviderPools(
    {},
    { messageId: "request_provider_pool_list" },
  );

  assert.equal(observedMethod, "provider.pool.list");
  assert.deepEqual(observedParameters, {});
  assert.deepEqual(result.pools, pools);
  assert.equal(result.releaseQualified, false);
});

void test("rejects provider pool responses that leak credential metadata", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_provider_pool_list_invalid",
        payload: {
          ok: true,
          result: {
            method: "provider.pool.list",
            pools: [
              {
                accountId: "account_private",
                availableCredentialCount: 1,
                credentialCount: 1,
                default: true,
                model: "openai-codex/gpt-5.5",
                poolId: "pool_openai_codex",
                providerId: "openai-codex",
              },
            ],
            releaseQualified: false,
            schemaVersion: "maia.provider/v1",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  await assert.rejects(
    client.listProviderPools(
      {},
      { messageId: "request_provider_pool_list_invalid" },
    ),
    isClientError("invalid_response"),
  );
});

void test("routes a bounded orchestration Run list through the neutral client", async () => {
  let observedMethod: string | undefined;
  const listedRun = {
    coordinator: { actorId: "actor_local_user", epoch: 1 },
    createdAt: "2026-08-11T20:00:00.000Z",
    dispatchTaskId: "task_dispatch",
    id: "run_01",
    revision: "1",
    rootTaskId: "task_root",
    schemaVersion: "maia.orchestration/v1",
    state: "active",
    terminalId: "terminal_01",
    updatedAt: "2026-08-11T20:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      observedMethod = payload.method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_run_list",
        payload: {
          ok: true,
          result: { items: [listedRun], method: "run.list", nextCursor: "2" },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.listOrchestrationRuns(
    { afterCursor: "0", limit: 2, workspaceId: "workspace_01" },
    { messageId: "request_run_list" },
  );
  assert.equal(observedMethod, "run.list");
  assert.equal(result.items[0]?.id, "run_01");
  assert.equal(result.nextCursor, "2");
});

void test("routes a bounded receipt list through the neutral client", async () => {
  let observedMethod: string | undefined;
  let observedParameters: unknown;
  const listedReceipt = {
    commandId: "command_01",
    createdAt: "2026-08-15T12:00:00.000Z",
    method: "run.inbox.ack",
    receiptId: "receipt_01",
    state: "succeeded",
    target: { id: "mailbox_01", type: "orchestration-mailbox" },
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observedMethod = payload.method;
      observedParameters = payload.parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_receipt_list",
        payload: {
          ok: true,
          result: {
            items: [listedReceipt],
            method: "receipt.list",
            nextCursor: "cursor_02",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.listReceipts(
    {
      actor: "actor_local_user",
      limit: 8,
      method: "run.inbox.ack",
    },
    { messageId: "request_receipt_list" },
  );
  assert.equal(observedMethod, "receipt.list");
  assert.deepEqual(observedParameters, {
    actor: "actor_local_user",
    limit: 8,
    method: "run.inbox.ack",
  });
  assert.equal(result.method, "receipt.list");
  assert.equal(result.items[0]?.commandId, "command_01");
  assert.equal(result.nextCursor, "cursor_02");
  assert.equal("result" in (result.items[0] ?? {}), false);
});

void test("rejects invalid receipt list input before invoking the transport", async () => {
  let callCount = 0;
  const client = createLocalNodeClient({
    request() {
      callCount += 1;
      return Promise.reject(new Error("must not be called"));
    },
  });
  await assert.rejects(
    client.listReceipts(
      { limit: 0 },
      {
        messageId: "request_receipt_list_zero",
      },
    ),
    isClientError("invalid_request"),
  );
  await assert.rejects(
    client.listReceipts(
      { limit: 33 },
      {
        messageId: "request_receipt_list_oversize",
      },
    ),
    isClientError("invalid_request"),
  );
  const excessParameters = { includeResult: true, limit: 8 };
  await assert.rejects(
    client.listReceipts(excessParameters, {
      messageId: "request_receipt_list_excess",
    }),
    isClientError("invalid_request"),
  );
  await assert.rejects(
    client.listReceipts({ limit: 8, method: "run.*" } as never, {
      messageId: "request_receipt_list_glob",
    }),
    isClientError("invalid_request"),
  );
  await assert.rejects(
    client.listReceipts({ limit: 8, method: "foo.bar" } as never, {
      messageId: "request_receipt_list_unknown_method",
    }),
    isClientError("invalid_request"),
  );
  await assert.rejects(
    client.listReceipts({ limit: 8, method: "not.a.method" } as never, {
      messageId: "request_receipt_list_not_a_method",
    }),
    isClientError("invalid_request"),
  );
  await assert.rejects(
    client.listReceipts({ limit: 8, method: "node.status" } as never, {
      messageId: "request_receipt_list_non_receipt_method",
    }),
    isClientError("invalid_request"),
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    client.listReceipts(
      { limit: 8 },
      {
        messageId: "request_receipt_list_cancelled",
        signal: controller.signal,
      },
    ),
    isClientError("cancelled"),
  );
  assert.equal(callCount, 0);
});

void test("rejects a receipt list page that leaks result payloads", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_receipt_list_invalid",
        payload: {
          ok: true,
          result: {
            items: [
              {
                commandId: "command_01",
                createdAt: "2026-08-15T12:00:00.000Z",
                method: "run.inbox.ack",
                receiptId: "receipt_01",
                result: { leaked: true },
                state: "succeeded",
                target: { id: "mailbox_01", type: "orchestration-mailbox" },
              },
            ],
            method: "receipt.list",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  await assert.rejects(
    client.listReceipts(
      { limit: 8 },
      { messageId: "request_receipt_list_leak" },
    ),
    isClientError("invalid_response"),
  );
});

void test("keeps keyed receipt get unchanged beside listReceipts", async () => {
  let observedMethod: string | undefined;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      observedMethod = payload.method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_receipt_get",
        payload: {
          ok: true,
          result: {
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
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.getReceipt(
    { commandId: "command_01" },
    { messageId: "request_receipt_get" },
  );
  assert.equal(observedMethod, "receipt.get");
  assert.equal(result.method, "receipt.get");
  assert.equal(result.receipt.commandId, "command_01");
  assert.deepEqual(result.result, { method: "run.inbox.ack" });
});

void test("validates a lossless Run-scoped Task list page", async () => {
  let observedMethod: string | undefined;
  const listedTask = {
    clientKey: "root",
    createdAt: "2026-08-11T20:00:00.000Z",
    dependencyTaskIds: ["task_leaf"],
    id: "task_root",
    revision: "1",
    runId: "run_01",
    schemaVersion: "maia.orchestration/v1",
    state: "pending",
    updatedAt: "2026-08-11T20:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      observedMethod = payload.method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_run_task_list",
        payload: {
          ok: true,
          result: {
            items: [listedTask],
            method: "run.task.list",
            nextCursor: "1",
            runId: "run_01",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.listOrchestrationTasks(
    { afterCursor: "0", limit: 1, runId: "run_01" },
    { messageId: "request_run_task_list" },
  );
  assert.deepEqual(
    [observedMethod, result.items[0]?.id, result.runId, result.nextCursor],
    ["run.task.list", "task_root", "run_01", "1"],
  );
  assert.equal("objective" in (result.items[0] ?? {}), false);
});

void test("validates a lossless Run-scoped Task show", async () => {
  let observedMethod: string | undefined;
  const shownTask = {
    clientKey: "mid",
    createdAt: "2026-08-11T20:00:00.000Z",
    dependencyTaskIds: ["task_leaf"],
    id: "task_mid",
    objective: "Inspect the intermediate objective",
    revision: "1",
    runId: "run_01",
    schemaVersion: "maia.orchestration/v1",
    state: "pending",
    updatedAt: "2026-08-11T20:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      observedMethod = payload.method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_run_task_show",
        payload: {
          ok: true,
          result: {
            method: "run.task.show",
            runId: "run_01",
            task: shownTask,
            taskId: "task_mid",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.showOrchestrationTask(
    { runId: "run_01", taskId: "task_mid" },
    { messageId: "request_run_task_show" },
  );
  assert.equal(observedMethod, "run.task.show");
  assert.equal(result.method, "run.task.show");
  assert.equal(result.task.id, "task_mid");
  assert.equal(result.task.objective, "Inspect the intermediate objective");
  assert.deepEqual(result.task.dependencyTaskIds, ["task_leaf"]);
});

void test("validates a lossless Run-scoped Dispatch show", async () => {
  let observedMethod: string | undefined;
  const shownDispatch = {
    attemptId: "attempt_01",
    createdAt: "2026-08-11T20:00:00.000Z",
    id: "dispatch_01",
    revision: "1",
    runId: "run_01",
    schemaVersion: "maia.orchestration/v1",
    state: "active",
    taskId: "task_leaf",
    terminalId: "terminal_01",
    updatedAt: "2026-08-11T20:00:00.000Z",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      observedMethod = payload.method;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_run_dispatch_show",
        payload: {
          ok: true,
          result: {
            dispatch: shownDispatch,
            method: "run.dispatch.show",
            runId: "run_01",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.showOrchestrationDispatch(
    { runId: "run_01" },
    { messageId: "request_run_dispatch_show" },
  );
  assert.equal(observedMethod, "run.dispatch.show");
  assert.equal(result.method, "run.dispatch.show");
  assert.equal(result.runId, "run_01");
  assert.equal(result.dispatch.id, "dispatch_01");
  assert.equal(result.dispatch.revision, "1");
  assert.equal(result.dispatch.taskId, "task_leaf");
  assert.equal(result.dispatch.state, "active");
});

void test("validates a lossless Client current-context projection", async () => {
  let observedMethod: string | undefined;
  let observedParameters: unknown;
  const projection = {
    actorId: "actor_local_user",
    allowedActions: ["context.show"],
    attachmentUsed: false,
    contextRevision: "1",
    method: "context.show",
    principal: { id: "client_local", kind: "client" },
    schemaVersion: "maia.invocation-context/v1",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observedMethod = payload.method;
      observedParameters = payload.parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_context_show",
        payload: { ok: true, result: projection },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const result = await client.showCurrentContext(
    {},
    { messageId: "request_context_show" },
  );
  assert.equal(observedMethod, "context.show");
  assert.deepEqual(observedParameters, {});
  assert.deepEqual(result, projection);
  assert.equal("nodeId" in result, false);
  await assert.rejects(
    client.showCurrentContext({ sessionId: "session_01" } as never, {
      messageId: "request_context_show_spoof",
    }),
    isClientError("invalid_request"),
  );
});

void test("rejects a current-context projection that infers a Session principal", async () => {
  const client = createLocalNodeClient({
    request(envelope) {
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_context_show_invalid",
        payload: {
          ok: true,
          result: {
            actorId: "actor_local_user",
            allowedActions: ["context.show"],
            attachmentUsed: false,
            contextRevision: "1",
            method: "context.show",
            principal: { id: "session_01", kind: "session" },
            schemaVersion: "maia.invocation-context/v1",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  await assert.rejects(
    client.showCurrentContext(
      {},
      { messageId: "request_context_show_invalid" },
    ),
    isClientError("invalid_response"),
  );
});

void test("re-exports named receipt list types from the public SDK surface", () => {
  const parameters: ReceiptListParameters = {
    actor: "actor_local_user",
    limit: 8,
    method: "run.inbox.ack",
  };
  const item: ReceiptListItem = {
    commandId: "command_01",
    createdAt: "2026-08-15T12:00:00.000Z",
    method: "run.inbox.ack",
    receiptId: "receipt_01",
    state: "succeeded",
    target: { id: "mailbox_01", type: "orchestration-mailbox" },
  };
  const cursor: ReceiptListCursor = "command_01";
  const result: ReceiptListResult = {
    items: [item],
    method: "receipt.list",
    nextCursor: cursor,
  };
  assert.equal(parameters.method, "run.inbox.ack");
  assert.equal(item.commandId, "command_01");
  assert.equal(result.method, "receipt.list");
  assert.equal(result.nextCursor, cursor);
});

void test("voice Pi preview, relay, and reconcile forward exact authority", async () => {
  const previewParameters = {
    body: "Inspect the active Workspace.",
    commandId: "command_voice_sdk",
    expectedContextRevision: "3",
    expectedWorkspaceRevision: "7",
    workspaceId: "workspace_voice_sdk",
  } as const;
  const proof = "a".repeat(43);
  const sessionId = "session_voice_sdk";
  const parameters = { ...previewParameters, proof, sessionId } as const;
  const expiresAt = "2026-09-03T00:00:30.000Z";
  const seen: unknown[] = [];
  const makeClient = (mismatch: boolean) =>
    createLocalNodeClient({
      request(envelope) {
        const request = envelope.payload as { readonly method: string };
        seen.push(request);
        const workspaceId = mismatch
          ? "workspace_voice_other"
          : parameters.workspaceId;
        const authority = {
          commandId: parameters.commandId,
          contextRevision: parameters.expectedContextRevision,
          expiresAt,
          releaseQualified: false as const,
          schemaVersion: 2 as const,
          sessionId,
          workspaceId,
          workspaceRevision: parameters.expectedWorkspaceRevision,
        };
        const result =
          request.method === "voice.pi.relay.preview"
            ? {
                ...authority,
                method: "voice.pi.relay.preview" as const,
                proof,
              }
            : request.method === "voice.pi.relay.reconcile"
              ? {
                  ...authority,
                  method: "voice.pi.relay.reconcile" as const,
                  state: "previewed" as const,
                }
              : {
                  commandId: parameters.commandId,
                  contextRevision: parameters.expectedContextRevision,
                  delivery: "new" as const,
                  method: "voice.pi.relay" as const,
                  receipt: {
                    actorId: "actor_local_user",
                    aggregateRevision: "1",
                    commandId: parameters.commandId,
                    createdAt: "2026-09-03T00:00:00.000Z",
                    eventCursor: "1",
                    method: "voice.pi.relay",
                    receiptId: "receipt_voice_sdk",
                    schemaVersion: 1 as const,
                    state: "succeeded" as const,
                    target: { id: parameters.sessionId, type: "session" },
                    updatedAt: "2026-09-03T00:00:00.000Z",
                  },
                  releaseQualified: false as const,
                  schemaVersion: 2 as const,
                  sessionId: parameters.sessionId,
                  workspaceId,
                  workspaceRevision: parameters.expectedWorkspaceRevision,
                };
        return Promise.resolve({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_voice_sdk",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        });
      },
    });

  const client = makeClient(false);
  const preview = await client.previewVoiceToPi(previewParameters, {
    messageId: "request_voice_sdk_preview",
  });
  const result = await client.relayVoiceToPi(
    { ...parameters, proof: preview.proof, sessionId: preview.sessionId },
    { messageId: "request_voice_sdk" },
  );
  const reconciled = await client.reconcileVoiceToPi(
    { commandId: parameters.commandId },
    { messageId: "request_voice_sdk_reconcile" },
  );
  assert.equal(result.sessionId, parameters.sessionId);
  assert.equal(reconciled.state, "previewed");
  assert.deepEqual(
    seen.map((value) => (value as { readonly method: string }).method),
    [
      "voice.pi.relay.preview",
      "voice.pi.relay",
      "voice.pi.relay.reconcile",
    ],
  );
  await assert.rejects(
    makeClient(true).previewVoiceToPi(previewParameters, {
      messageId: "request_voice_sdk_bad",
    }),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

const isClientError =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;
