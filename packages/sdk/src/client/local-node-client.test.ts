import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  createLocalNodeClient,
  type LocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  turnAttachmentRefusal,
} from "../index.js";
import { resumeSupervised } from "../session-supervision/effect.js";

const claudeCodeIdentity = {
  integration: "claude-code",
  releaseQualified: false,
  schemaVersion: 1,
} as const;
const claudeCodeAuthorization = {
  adapterVersion: "claude-agent-sdk-v1",
  executableSha256: "c".repeat(64),
  ownerKinds: ["claude-code-session"],
  planDigest: "d".repeat(64),
  planId: "plan_claude_code_01",
  revision: "1",
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
} as const;
const claudeCodeReceipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_claude",
  createdAt: "2026-09-29T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: "receipt_claude",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "claude-code", type: "integration-authorization" },
  updatedAt: "2026-09-29T12:00:00.000Z",
});

const claudeCodeResults = new Map<string, unknown>([
  [
    "integration.apply.claude-code",
    {
      ...claudeCodeIdentity,
      authorization: { ...claudeCodeAuthorization, state: "active" },
      delivery: "new",
      method: "integration.apply.claude-code",
      outcome: "applied",
      receipt: claudeCodeReceipt("integration.apply.claude-code"),
    },
  ],
  [
    "integration.plan.claude-code",
    {
      ...claudeCodeIdentity,
      method: "integration.plan.claude-code",
      plan: {
        createdAt: "2026-09-29T12:00:00.000Z",
        expiresAt: "2026-09-29T12:05:00.000Z",
        integration: "claude-code",
        planBytes: 540,
        planDigest: claudeCodeAuthorization.planDigest,
        planId: claudeCodeAuthorization.planId,
        target: {
          adapter: "claude-code",
          adapterVersion: claudeCodeAuthorization.adapterVersion,
          executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
          executablePath: "/state/integrations/claude-code/claude",
          executableSha256: claudeCodeAuthorization.executableSha256,
          ownerKinds: ["claude-code-session"],
          sandboxPolicyRevision: claudeCodeAuthorization.sandboxPolicyRevision,
          vouchPolicyRevision: claudeCodeAuthorization.vouchPolicyRevision,
        },
      },
    },
  ],
  [
    "integration.remove.claude-code",
    {
      ...claudeCodeIdentity,
      authorization: { ...claudeCodeAuthorization, state: "revoked" },
      delivery: "new",
      invalidatedIssuedPermits: 0,
      method: "integration.remove.claude-code",
      outcome: "revoked",
      receipt: claudeCodeReceipt("integration.remove.claude-code"),
      remainingUnsettledPermits: 0,
    },
  ],
  [
    "integration.status.claude-code",
    {
      ...claudeCodeIdentity,
      items: [
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ],
      method: "integration.status.claude-code",
    },
  ],
]);

void test("routes the four Claude Code authorization operations", async () => {
  const methods: string[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const { method } = envelope.payload as { readonly method: string };
      methods.push(method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result: claudeCodeResults.get(method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const plan = await client.planClaudeCodeIntegration(
    { integration: "claude-code" },
    { messageId: "request_plan" },
  );
  const applied = await client.applyClaudeCodeIntegration(
    { commandId: "command_claude", planId: plan.plan.planId },
    { messageId: "request_apply" },
  );
  await client.statusClaudeCodeIntegration(
    { integration: "claude-code" },
    { messageId: "request_status" },
  );
  await client.removeClaudeCodeIntegration(
    { commandId: "command_claude", integration: "claude-code" },
    { messageId: "request_remove" },
  );
  assert.deepEqual(methods, [
    "integration.plan.claude-code",
    "integration.apply.claude-code",
    "integration.status.claude-code",
    "integration.remove.claude-code",
  ]);
  assert.deepEqual(applied.authorization.ownerKinds, ["claude-code-session"]);
});

void test("routes typed initial execution placement operations", async () => {
  const methods: string[] = [];
  const recordedAt = "2026-08-21T00:00:00.000Z";
  const placement = {
    authority: { reason: "local_provider_unbound", status: "unavailable" },
    createdAt: recordedAt,
    fencingEpoch: "1",
    id: "placement_01",
    instanceId: "exec_01",
    instanceRevision: "1",
    kind: "session",
    lease: {
      reason: "worker_lease_unimplemented",
      status: "unavailable",
    },
    profileId: "execution_profile_local_host",
    profileRevision: "1",
    revision: "1",
    schemaVersion: "maia.execution-placement/v1alpha1",
    selection: {
      id: "placement_policy_local_default",
      kind: "policy",
      revision: "1",
      source: "node-default",
    },
    sessionId: "session_01",
    sessionRevision: "1",
    state: "current",
    updatedAt: recordedAt,
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      const method = (envelope.payload as { readonly method: string }).method;
      methods.push(method);
      const result =
        method === "execution.placement.create"
          ? {
              delivery: "new",
              method,
              placement,
              receipt: {
                actorId: "actor_local_user",
                aggregateRevision: "1",
                commandId: "command_place",
                createdAt: recordedAt,
                eventCursor: "1",
                method,
                receiptId: "receipt_place",
                schemaVersion: 1,
                state: "succeeded",
                target: {
                  id: placement.id,
                  type: "execution-placement",
                },
                updatedAt: recordedAt,
              },
            }
          : { method, placement };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  await client.createExecutionPlacement(
    {
      commandId: "command_place",
      expectedFencingEpoch: "0",
      expectedInstanceRevision: "1",
      expectedPlacementRevision: "0",
      expectedSessionRevision: "1",
      expectedWorkspaceRevision: "2",
      instanceId: "exec_01",
      sessionId: "session_01",
    },
    { messageId: "request_create" },
  );
  await client.showExecutionPlacement(
    { kind: "session", ownerId: "session_01" },
    { messageId: "request_show" },
  );
  await assert.rejects(
    client.showExecutionPlacement(
      { kind: "session", ownerId: "session_other" },
      { messageId: "request_show_mismatch" },
    ),
    { code: "invalid_response" },
  );
  await assert.rejects(
    client.createExecutionPlacement(
      {
        commandId: "command_place_snapshot_mismatch",
        expectedFencingEpoch: "0",
        expectedInstanceRevision: "1",
        expectedPlacementRevision: "0",
        expectedSessionRevision: "1",
        expectedWorkspaceRevision: "3",
        instanceId: "exec_01",
        sessionId: "session_01",
      },
      { messageId: "request_create_snapshot_mismatch" },
    ),
    { code: "invalid_response" },
  );
  assert.deepEqual(methods, [
    "execution.placement.create",
    "execution.placement.show",
    "execution.placement.show",
    "execution.placement.create",
  ]);
});

const recordedAt = "2026-08-22T00:00:00.000Z";
const head = "a".repeat(40);
const workspace = {
  createdAt: recordedAt,
  id: "workspace_worktree",
  kind: "git-worktree",
  name: "worktree-test",
  projectId: "project_worktree",
  revision: "2",
  schemaVersion: 1,
  state: "ready",
  updatedAt: recordedAt,
} as const;
const checkout = {
  baseRevision: head,
  branch: "maia/workspace_worktree",
  createdAt: recordedAt,
  dirty: false,
  headRevision: head,
  id: "checkout_worktree",
  locationId: "location_worktree",
  mode: "git-worktree",
  ownership: {
    cleanup: "plan-required",
    creationReceiptId: "receipt_worktree_create",
    kind: "maia-created",
  },
  repositoryId: "repository_worktree",
  revision: "2",
  role: "primary",
  schemaVersion: 1,
  state: "ready",
  updatedAt: recordedAt,
  workspaceId: workspace.id,
} as const;
const operation = {
  checkoutId: checkout.id,
  cleanup: "clean",
  commandId: "command_worktree_create",
  id: "operation_worktree",
  instanceId: "exec_worktree",
  kind: "create",
  repositoryId: checkout.repositoryId,
  revision: "3",
  schemaVersion: "maia.execution-worktree/v1alpha1",
  state: "succeeded",
  workspaceId: workspace.id,
  workspaceRevision: workspace.revision,
} as const;
const receipt = (
  commandId: string,
  method: string,
  targetId: string = workspace.id,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: workspace.revision,
  commandId,
  createdAt: recordedAt,
  eventCursor: "2",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: targetId, type: "workspace" },
  updatedAt: recordedAt,
});
const checkpoint = {
  byteLength: 100,
  contentDigest: `sha256:${"b".repeat(64)}`,
  createdAt: recordedAt,
  id: "checkpoint_worktree",
  instanceId: "exec_worktree",
  kind: "clean-git",
  repositoryId: checkout.repositoryId,
  revision: "1",
  schemaVersion: "maia.execution-worktree/v1alpha1",
  sourceRevision: head,
  workspaceId: workspace.id,
} as const;

const resultFor = (method: string): unknown => {
  switch (method) {
    case "execution.worktree.create":
      return {
        checkout,
        delivery: "new",
        method,
        operation,
        receipt: receipt(operation.commandId, method),
        workspace,
      };
    case "execution.worktree.import": {
      const commandId = "command_worktree_import";
      return {
        checkout: {
          ...checkout,
          ownership: { cleanup: "unregister-only", kind: "imported" },
        },
        delivery: "new",
        method,
        operation: { ...operation, commandId, kind: "import" },
        receipt: receipt(commandId, method),
        workspace,
      };
    }
    case "execution.worktree.status":
      return {
        checkout,
        instance: {
          id: checkpoint.instanceId,
          profileId: "execution_profile_local_worktree",
          providerId: "provider_local_host",
          revision: "2",
          schemaVersion: "maia.execution/v1alpha1",
          state: "folder-bound",
          trust: "trusted_worktree",
          workspaceId: workspace.id,
        },
        latestOperation: operation,
        method,
        trust: "trusted_worktree",
        variant: "local-worktree",
        workspace,
      };
    case "execution.worktree.reconcile": {
      const commandId = "command_worktree_reconcile";
      return {
        delivery: "new",
        method,
        operation,
        receipt: receipt(commandId, method),
      };
    }
    case "execution.worktree.remove.plan":
      return {
        method,
        plan: {
          blockers: [],
          checkoutId: checkout.id,
          checkoutRevision: checkout.revision,
          digest: `sha256:${"c".repeat(64)}`,
          eligible: true,
          id: "plan_worktree",
          instanceId: checkpoint.instanceId,
          instanceRevision: "2",
          workspaceId: workspace.id,
          workspaceRevision: workspace.revision,
        },
      };
    case "execution.worktree.remove.apply": {
      const commandId = "command_worktree_remove";
      return {
        delivery: "new",
        method,
        operation: { ...operation, commandId, kind: "remove" },
        receipt: receipt(commandId, method),
      };
    }
    case "execution.checkpoint.create": {
      const commandId = "command_checkpoint_create";
      return {
        checkpoint,
        delivery: "new",
        method,
        operation: {
          checkpointId: checkpoint.id,
          commandId,
          id: "operation_checkpoint",
          instanceId: checkpoint.instanceId,
          instanceRevision: "2",
          repositoryId: checkpoint.repositoryId,
          revision: "3",
          schemaVersion: "maia.execution-worktree/v1alpha1",
          state: "succeeded",
          workspaceId: workspace.id,
        },
        receipt: {
          ...receipt(commandId, method, checkpoint.instanceId),
          aggregateRevision: "2",
          target: { id: checkpoint.instanceId, type: "execution_instance" },
        },
      };
    }
    case "execution.checkpoint.show":
      return { checkpoint, method };
    default:
      throw new Error(`Unexpected method ${method}`);
  }
};

const makeClient = (methods: string[]): LocalNodeClient =>
  createLocalNodeClient({
    request(envelope) {
      const method = (envelope.payload as { readonly method: string }).method;
      methods.push(method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result: resultFor(method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

void test("routes all typed W2 worktree operations and validates request identity", async () => {
  const methods: string[] = [];
  const client = makeClient(methods);
  await client.createExecutionWorktree(
    {
      baseRevision: head,
      commandId: operation.commandId,
      expectedProjectRevision: "1",
      kind: "git-worktree",
      projectId: workspace.projectId,
      repositoryId: checkout.repositoryId,
    },
    { messageId: "request_create" },
  );
  await client.importExecutionWorktree(
    {
      commandId: "command_worktree_import",
      expectedProjectRevision: "1",
      kind: "git-worktree",
      projectId: workspace.projectId,
      repositoryId: checkout.repositoryId,
      rootPath: "/tmp/worktree",
    },
    { messageId: "request_import" },
  );
  await client.showExecutionWorktreeStatus(
    { workspaceId: workspace.id },
    { messageId: "request_status" },
  );
  await client.reconcileExecutionWorktree(
    {
      commandId: "command_worktree_reconcile",
      expectedOperationRevision: operation.revision,
      operationId: operation.id,
    },
    { messageId: "request_reconcile" },
  );
  const plan = await client.planExecutionWorktreeRemove(
    { workspaceId: workspace.id },
    { messageId: "request_plan" },
  );
  await client.removeExecutionWorktree(
    {
      commandId: "command_worktree_remove",
      expectedWorkspaceRevision: workspace.revision,
      planDigest: plan.plan.digest,
      planId: plan.plan.id,
      workspaceId: workspace.id,
    },
    { messageId: "request_remove" },
  );
  await client.createExecutionCheckpoint(
    {
      commandId: "command_checkpoint_create",
      expectedInstanceRevision: "2",
      instanceId: checkpoint.instanceId,
    },
    { messageId: "request_checkpoint_create" },
  );
  await client.showExecutionCheckpoint(
    { checkpointId: checkpoint.id },
    { messageId: "request_checkpoint_show" },
  );
  assert.deepEqual(methods, [
    "execution.worktree.create",
    "execution.worktree.import",
    "execution.worktree.status",
    "execution.worktree.reconcile",
    "execution.worktree.remove.plan",
    "execution.worktree.remove.apply",
    "execution.checkpoint.create",
    "execution.checkpoint.show",
  ]);
});

void test("rejects a worktree status response for another workspace", async () => {
  const client = makeClient([]);
  await assert.rejects(
    client.showExecutionWorktreeStatus(
      { workspaceId: "workspace_other" },
      { messageId: "request_status_mismatch" },
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

const digestFixture = (character: string): string => character.repeat(64);

const receiptFixture = (
  method: "integration.apply.pi-rpc" | "integration.remove.pi-rpc",
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: method.endsWith("apply.pi-rpc")
    ? "command_apply"
    : "command_remove",
  createdAt: "2026-08-17T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: method.endsWith("apply.pi-rpc")
    ? "receipt_apply"
    : "receipt_remove",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "authorization_pi_rpc_1", type: "integration-authorization" },
  updatedAt: "2026-08-17T12:00:00.000Z",
});

void test("preserves the request-scoped no-model Pi RPC probe result", async () => {
  let observedParameters: unknown;
  const client = createLocalNodeClient({
    request(envelope) {
      observedParameters = (
        envelope.payload as { readonly parameters: unknown }
      ).parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_pi_runtime_probe",
        payload: {
          ok: true,
          result: {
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
            automaticCompactionEnabled: false,
            automaticRetryEnabled: false,
            executableVersion: "0.52.9",
            handshakeMilliseconds: 12,
            method: "runtime.probe",
            operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
            platform: { family: "unix", os: "macos" },
            releaseQualified: false,
            runtime: "pi",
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
    { runtime: "pi-rpc" },
    { messageId: "request_pi_runtime_probe" },
  );

  assert.deepEqual(observedParameters, { runtime: "pi-rpc" });
  assert.equal(result.adapter, "pi-rpc");
  if (result.adapter !== "pi-rpc") throw new Error("Expected Pi RPC result.");
  assert.deepEqual(result.authority, {
    modelTurn: false,
    ownerKind: "pi-rpc-probe",
    prompt: false,
    scope: "request",
    session: false,
    tools: false,
    workspace: false,
  });
});

void test("routes and validates all typed Pi RPC integration operations", async () => {
  const observed: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const authorizationIdentity = {
    adapterVersion: "pi-rpc-adapter-v1",
    conversationPolicyRevision: "pi-probe-v1",
    entryFileIdentity: {
      device: "16777234",
      inode: "223456789",
      sizeBytes: "65536",
    },
    entrySha256: digestFixture("b"),
    interpreterArchitecture: "arm64",
    interpreterFileIdentity: {
      device: "16777234",
      inode: "123456789",
      sizeBytes: "104857600",
    },
    interpreterSha256: digestFixture("c"),
    interpreterVersion: "24.22.1",
    ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
    packageClosureBytes: "1048576",
    packageClosureEntries: 128,
    packageClosureSha256: digestFixture("a"),
    packageManifestSha256: digestFixture("d"),
    packageName: "@mariozechner/pi-coding-agent",
    packageVersion: "0.52.9",
    planDigest: digestFixture("e"),
    planId: "plan_pi_rpc_01",
    revision: "1",
    vouchPolicyRevision: "vouch-v1",
  } as const;
  const authorization = { ...authorizationIdentity, state: "active" } as const;
  const results: ReadonlyMap<string, unknown> = new Map([
    [
      "integration.apply.pi-rpc",
      {
        authorization,
        delivery: "new",
        integration: "pi-rpc",
        method: "integration.apply.pi-rpc",
        outcome: "applied",
        receipt: receiptFixture("integration.apply.pi-rpc"),
        releaseQualified: false,
        schemaVersion: 1,
      },
    ],
    [
      "integration.plan.pi-rpc",
      {
        integration: "pi-rpc",
        method: "integration.plan.pi-rpc",
        plan: {
          createdAt: "2026-08-17T12:00:00.000Z",
          expiresAt: "2026-08-17T12:05:00.000Z",
          integration: "pi-rpc",
          planBytes: 1536,
          planDigest: digestFixture("e"),
          planId: "plan_pi_rpc_01",
          target: {
            adapter: "pi-rpc",
            adapterVersion: "pi-rpc-adapter-v1",
            conversationPolicyRevision: "pi-probe-v1",
            entry: {
              identity: authorizationIdentity.entryFileIdentity,
              path: "/opt/maia/pi/dist/cli.js",
              sha256: digestFixture("b"),
            },
            interpreter: {
              architecture: "arm64",
              identity: authorizationIdentity.interpreterFileIdentity,
              path: "/opt/homebrew/opt/node@24/bin/node",
              sha256: digestFixture("c"),
              version: "24.22.1",
            },
            ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
            packageClosure: {
              closureSha256: digestFixture("a"),
              entryCount: 128,
              manifestFormat: "maia.pi-package-closure/v1",
              manifestSha256: digestFixture("d"),
              packageName: "@mariozechner/pi-coding-agent",
              packageRoot: "/opt/maia/pi",
              packageVersion: "0.52.9",
              totalBytes: "1048576",
            },
            vouchPolicyRevision: "vouch-v1",
          },
        },
        releaseQualified: false,
        schemaVersion: 1,
      },
    ],
    [
      "integration.remove.pi-rpc",
      {
        authorization: { ...authorizationIdentity, state: "revoked" },
        delivery: "new",
        integration: "pi-rpc",
        invalidatedIssuedPermits: 0,
        method: "integration.remove.pi-rpc",
        outcome: "revoked",
        receipt: receiptFixture("integration.remove.pi-rpc"),
        releaseQualified: false,
        remainingUnsettledPermits: 0,
        schemaVersion: 1,
      },
    ],
    [
      "integration.status.pi-rpc",
      {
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
      },
    ],
  ] as const);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observed.push(payload);
      const result = results.get(payload.method);
      if (result === undefined) throw new Error("Unexpected Pi RPC method.");
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(observed.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const plan = await client.planPiRpcIntegration(
    { integration: "pi-rpc" },
    { messageId: "request_pi_plan" },
  );
  const applied = await client.applyPiRpcIntegration(
    { commandId: "command_apply", planId: "plan_pi_rpc_01" },
    { messageId: "request_pi_apply" },
  );
  const status = await client.statusPiRpcIntegration(
    { integration: "pi-rpc" },
    { messageId: "request_pi_status" },
  );
  const removed = await client.removePiRpcIntegration(
    { commandId: "command_remove", integration: "pi-rpc" },
    { messageId: "request_pi_remove" },
  );

  assert.deepEqual(
    observed.map(({ method }) => method),
    [
      "integration.plan.pi-rpc",
      "integration.apply.pi-rpc",
      "integration.status.pi-rpc",
      "integration.remove.pi-rpc",
    ],
  );
  assert.equal(plan.plan.target.interpreter.version, "24.22.1");
  assert.equal(
    plan.plan.target.packageClosure.manifestFormat,
    "maia.pi-package-closure/v1",
  );
  assert.equal(applied.authorization.ownerKinds[0], "pi-rpc-probe");
  assert.deepEqual(applied.authorization.ownerKinds, [
    "pi-rpc-probe",
    "pi-rpc-session",
  ]);
  assert.equal(status.items[0]?.authorizationAvailable, false);
  assert.equal(removed.outcome, "revoked");
});

void test("routes turn queue listing and cancel through the neutral client", async () => {
  const sent: { readonly method: string; readonly parameters: unknown }[] = [];
  const queuedTurn = {
    createdAt: "2026-10-23T08:00:00.000Z",
    id: "turn_02",
    input: { text: "Then run the tests.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_01",
    sessionRevision: "5",
    state: "queued",
    updatedAt: "2026-10-23T08:00:00.000Z",
  } as const;
  const receiptFor = (method: string) =>
    ({
      actorId: "actor_local_user",
      aggregateRevision: "5",
      commandId: "command_turn_02",
      createdAt: "2026-10-23T08:00:00.000Z",
      eventCursor: "9",
      method,
      receiptId: "receipt_turn_02",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: "turn_02", type: "turn" },
      updatedAt: "2026-10-23T08:00:00.000Z",
    }) as const;
  const resultByMethod = new Map<string, unknown>([
    [
      "turn.cancel",
      {
        delivery: "new",
        method: "turn.cancel",
        outcome: "cancelled",
        receipt: receiptFor("turn.cancel"),
        turn: {
          ...queuedTurn,
          failureReason: "turn_rejected",
          revision: "2",
          state: "failed",
        },
      },
    ],
    [
      "turn.queue.edit",
      {
        delivery: "new",
        method: "turn.queue.edit",
        receipt: receiptFor("turn.queue.edit"),
        turn: {
          ...queuedTurn,
          input: { text: "Then run the fast tests.", type: "text" },
          revision: "3",
        },
      },
    ],
    [
      "turn.queue.list",
      {
        activeTurn: { id: "turn_01", revision: "3", state: "running" },
        method: "turn.queue.list",
        queue: [
          {
            createdAt: queuedTurn.createdAt,
            id: queuedTurn.id,
            inputPreview: "Then run the tests.",
            position: 1,
            revision: "1",
          },
        ],
        sessionId: "session_01",
      },
    ],
    [
      "turn.queue.promote",
      {
        delivery: "new",
        method: "turn.queue.promote",
        outcome: "promoted",
        path: "interrupt-restart",
        receipt: receiptFor("turn.queue.promote"),
        sourceTurnId: "turn_01",
        turn: { ...queuedTurn, revision: "2" },
      },
    ],
    [
      "turn.send",
      {
        delivery: "new",
        method: "turn.send",
        path: "native",
        receipt: receiptFor("turn.send"),
        sourceTurnId: "turn_01",
        turn: { ...queuedTurn, id: "turn_01", state: "running" },
      },
    ],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      sent.push(payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_turn_queue_${String(sent.length)}`,
        payload: { ok: true, result: resultByMethod.get(payload.method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const listed = await client.listTurnQueue(
    { sessionId: "session_01" },
    { messageId: "request_turn_queue_list" },
  );
  assert.equal(listed.activeTurn?.id, "turn_01");
  assert.equal(listed.queue[0]?.position, 1);
  const cancelled = await client.cancelTurn(
    { commandId: "command_turn_02", expectedRevision: "1", turnId: "turn_02" },
    { messageId: "request_turn_cancel" },
  );
  assert.equal(cancelled.outcome, "cancelled");
  assert.equal(cancelled.turn.state, "failed");
  const target = {
    commandId: "command_turn_02",
    expectedRevision: "1",
    turnId: "turn_02",
  } as const;
  const promoted = await client.promoteQueuedTurn(target, {
    messageId: "request_turn_queue_promote",
  });
  assert.deepEqual(
    [promoted.outcome, promoted.path, promoted.sourceTurnId],
    ["promoted", "interrupt-restart", "turn_01"],
  );
  const edit = {
    ...target,
    expectedRevision: "2",
    input: { text: "Then run the fast tests.", type: "text" },
  } as const;
  const edited = await client.editQueuedTurn(edit, {
    messageId: "request_turn_queue_edit",
  });
  assert.deepEqual(
    [edited.turn.input.text, edited.turn.revision],
    ["Then run the fast tests.", "3"],
  );
  const now = {
    commandId: "command_turn_02",
    delivery: "now",
    expectedRevision: "5",
    input: { text: "Stop and run the tests.", type: "text" },
    sessionId: "session_01",
  } as const;
  const sentNow = await client.sendTurn(now, {
    messageId: "request_turn_send_now",
  });
  assert.deepEqual(
    [sentNow.path, sentNow.sourceTurnId, sentNow.turn.id],
    ["native", "turn_01", "turn_01"],
  );
  assert.deepEqual(sent, [
    { method: "turn.queue.list", parameters: { sessionId: "session_01" } },
    { method: "turn.cancel", parameters: target },
    { method: "turn.queue.promote", parameters: target },
    { method: "turn.queue.edit", parameters: edit },
    { method: "turn.send", parameters: now },
  ]);
  await assert.rejects(
    client.editQueuedTurn(
      { ...target, input: { text: "", type: "text" } },
      { messageId: "request_turn_queue_edit_empty" },
    ),
  );
  assert.equal(sent.length, 5);
});

void test("turn.attachment.policy reads the limits the shared pre-upload check applies", async () => {
  const sent: { readonly method: string; readonly parameters: unknown }[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      sent.push(payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_turn_attachment_policy",
        payload: {
          ok: true,
          result: {
            accepted: true,
            maxBytes: 524_288,
            mediaTypes: ["image/png"],
            method: "turn.attachment.policy",
            sessionId: "session_01",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const policy = await client.showTurnAttachmentPolicy(
    { sessionId: "session_01" },
    { messageId: "request_turn_attachment_policy" },
  );
  assert.equal(policy.accepted, true);
  assert.deepEqual(policy.mediaTypes, ["image/png"]);
  assert.deepEqual(sent, [
    {
      method: "turn.attachment.policy",
      parameters: { sessionId: "session_01" },
    },
  ]);
  assert.equal(
    turnAttachmentRefusal(
      { maxBytes: policy.maxBytes, mediaTypes: policy.mediaTypes },
      [{ byteLength: 1, mediaType: "image/gif", name: "a.gif" }],
    )?.includes("node.turn_attachment_types"),
    true,
  );
});

void test("turn.attachment.read sends the Session and digest and decodes the file", async () => {
  const sent: unknown[] = [];
  const sha256 = "d".repeat(64);
  const client = createLocalNodeClient({
    request(envelope) {
      sent.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_turn_attachment_read",
        payload: {
          ok: true,
          result: {
            attachment: {
              byteLength: 3,
              mediaType: "image/svg+xml",
              name: "chart.svg",
              sha256,
            },
            data: "PHN2",
            method: "turn.attachment.read",
            sessionId: "session_01",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const read = await client.readTurnAttachment(
    { sessionId: "session_01", sha256 },
    { messageId: "request_turn_attachment_read" },
  );
  assert.equal(read.attachment.mediaType, "image/svg+xml");
  assert.equal(read.data, "PHN2");
  assert.deepEqual(sent, [
    {
      method: "turn.attachment.read",
      parameters: { sessionId: "session_01", sha256 },
    },
  ]);
});

void test("session.wait sends its bounded parameters and decodes whether the state was reached", async () => {
  const payloads: unknown[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      payloads.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_session_wait",
        payload: {
          ok: true,
          result: {
            method: "session.wait",
            satisfied: false,
            session: {
              createdAt: "2026-10-31T08:00:00.000Z",
              id: "session_01",
              projectId: "project_01",
              revision: "1",
              schemaVersion: 4,
              state: "running",
              updatedAt: "2026-10-31T08:00:00.000Z",
              workspaceId: "workspace_01",
              workspaceRevision: "1",
            },
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const parameters = {
    sessionId: "session_01",
    states: ["idle", "failed"],
    waitMilliseconds: 1000,
  } as const;

  const result = await client.waitSession(parameters, {
    messageId: "request_session_wait",
  });

  assert.equal(result.satisfied, false);
  assert.equal(result.session.state, "running");
  assert.deepEqual(payloads, [{ method: "session.wait", parameters }]);
  await assert.rejects(
    client.waitSession(
      { ...parameters, waitMilliseconds: 4001 },
      { messageId: "request_session_wait_long" },
    ),
  );
  assert.equal(payloads.length, 1);
});

void test("session.resume carries a stopped child's parent claim and refuses a malformed one before sending (D-336)", async () => {
  const payloads: unknown[] = [];
  const session = {
    createdAt: "2026-11-26T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "4",
    schemaVersion: 4,
    state: "starting",
    updatedAt: "2026-11-26T08:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      payloads.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_session_resume",
        payload: {
          ok: true,
          result: {
            delivery: "new",
            method: "session.resume",
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "4",
              commandId: "command_resume",
              createdAt: "2026-11-26T08:00:00.000Z",
              eventCursor: "9",
              method: "session.resume",
              receiptId: "receipt_resume",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: "session_01", type: "session" },
              updatedAt: "2026-11-26T08:00:00.000Z",
            },
            session,
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const parameters = {
    commandId: "command_resume",
    expectedRevision: "3",
    parent: { children: { live: 2, total: 3 }, sessionId: "session_parent" },
    sessionId: "session_01",
  } as const;
  /** The client takes a parent claim from the supervised path alone, so the resume of this ended child goes through it. */
  const resume = (live: number, messageId: string) =>
    Effect.runPromise(
      resumeSupervised(
        {
          claim: () =>
            Effect.succeed({
              ok: true,
              value: {
                ...parameters.parent,
                children: { ...parameters.parent.children, live },
              },
            }),
          parentShows: () => Effect.succeed({ ok: true, value: [] }),
          resumeSession: (resumed) =>
            Effect.map(
              Effect.promise(() =>
                client.resumeSession(
                  { ...resumed, commandId: parameters.commandId },
                  { messageId },
                ),
              ),
              (value) => ({ ok: true as const, value }),
            ),
          showSession: () =>
            Effect.succeed({
              ok: true,
              value: {
                method: "session.show",
                session: {
                  ...session,
                  parentSessionId: parameters.parent.sessionId,
                  state: "stopped",
                },
              },
            }),
        },
        { expectedRevision: "3", sessionId: "session_01" },
      ),
    );

  const result = await resume(2, "request_session_resume");

  assert.equal(result.ok && result.value.session.state, "starting");
  assert.deepEqual(payloads, [{ method: "session.resume", parameters }]);
  await assert.rejects(resume(4, "request_session_resume_bad"));
  assert.equal(payloads.length, 1);
});

void test("passes the pruned-history markers through the client", async () => {
  const receipt = {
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
  };
  const results = new Map<string, unknown>([
    [
      "receipt.get",
      { eventsPruned: true, method: "receipt.get", receipt, result: {} },
    ],
    [
      "session.events.list",
      {
        headSessionCursor: "5",
        items: [],
        method: "session.events.list",
        oldestRetainedCursor: "3",
        sessionId: "session_01",
      },
    ],
    [
      "terminal.events.list",
      {
        headTerminalCursor: "5",
        items: [],
        method: "terminal.events.list",
        oldestRetainedCursor: "3",
        terminalId: "terminal_01",
      },
    ],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_pruned_markers",
        payload: { ok: true, result: results.get(payload.method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const session = await client.listSessionEvents(
    { afterSessionCursor: "0", limit: 1, sessionId: "session_01" },
    { messageId: "request_pruned_session" },
  );
  const terminal = await client.listTerminalEvents(
    { afterTerminalCursor: "0", limit: 1, terminalId: "terminal_01" },
    { messageId: "request_pruned_terminal" },
  );
  const shown = await client.getReceipt(
    { commandId: "command_01" },
    { messageId: "request_pruned_receipt" },
  );
  assert.equal(session.oldestRetainedCursor, "3");
  assert.equal(terminal.oldestRetainedCursor, "3");
  assert.equal(shown.eventsPruned, true);
});

const branchAt = "2026-10-02T12:00:00.000Z";
const branchSession = {
  createdAt: branchAt,
  executor: { connectionId: "connection_codex", kind: "codex-cli" },
  id: "session_coder",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "stopped",
  updatedAt: branchAt,
  workspaceId: "workspace_coder",
  workspaceRevision: "2",
  worktree: {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/df-d-x",
    setup: "none",
    state: "active",
  },
} as const;

const isBranchError =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

void test("sends a coding Session's named branch to the transport and rejects a bad one before it", async () => {
  const sent: unknown[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      sent.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_create_branch",
        payload: {
          ok: true,
          result: {
            delivery: "new",
            method: "session.create",
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "1",
              commandId: "command_branch",
              createdAt: branchAt,
              eventCursor: "1",
              method: "session.create",
              receiptId: "receipt_branch",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: "session_coder", type: "session" },
              updatedAt: branchAt,
            },
            session: branchSession,
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const parameters = {
    commandId: "command_branch",
    executor: "codex-cli",
    expectedRevision: "0" as const,
    workspaceId: "workspace_coder",
    worktree: { baseRef: "main", branch: "maia/df-d-x" },
  };
  const created = await client.createSession(parameters, {
    messageId: "request_create_branch",
  });
  assert.deepEqual(sent, [{ method: "session.create", parameters }]);
  assert.equal(created.session.worktree?.branch, "maia/df-d-x");
  await Promise.all(
    ["feature/x", "maia/a..b", "maia/x.lock"].map((branch, index) =>
      assert.rejects(
        client.createSession(
          { ...parameters, worktree: { baseRef: "main", branch } },
          { messageId: `request_create_bad_branch_${String(index)}` },
        ),
        isBranchError("invalid_request"),
      ),
    ),
  );
  assert.equal(sent.length, 1);
});

void test("sends the parent-wake opt-in and reads it back on the Session (SELF-3)", async () => {
  const sent: unknown[] = [];
  const parent = { ...branchSession, wakeOnChildSettle: true } as const;
  const client = createLocalNodeClient({
    request(envelope) {
      sent.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_create_parent",
        payload: {
          ok: true,
          result: {
            delivery: "new",
            method: "session.create",
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "1",
              commandId: "command_parent",
              createdAt: branchAt,
              eventCursor: "1",
              method: "session.create",
              receiptId: "receipt_parent",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: "session_coder", type: "session" },
              updatedAt: branchAt,
            },
            session: parent,
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const parameters = {
    commandId: "command_parent",
    executor: "codex-cli",
    expectedRevision: "0" as const,
    wakeOnChildSettle: true as const,
    workspaceId: "workspace_coder",
  };
  const created = await client.createSession(parameters, {
    messageId: "request_create_parent",
  });
  assert.deepEqual(sent, [{ method: "session.create", parameters }]);
  assert.equal(created.session.wakeOnChildSettle, true);
});

void test("decodes and forwards optional live block projections on terminal list, show and events", async () => {
  const recordedAt = "2026-10-02T12:00:00.000Z";
  const liveTerminal = {
    capability: {
      assumption:
        "cooperative_unsandboxed_local_user_code_may_include_automation",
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
    },
    chunkHead: "0",
    cleanup: { semantic: "known_identity_members", state: "pending" },
    createdAt: recordedAt,
    eventHead: "1",
    generation: 1,
    id: "terminal_live_01",
    mutationHead: "1",
    projectId: "project_01",
    revision: "2",
    schemaVersion: "maia.terminal-session/v1alpha1",
    state: "running",
    updatedAt: recordedAt,
    viewport: { columns: 80, rows: 24 },
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const block = {
    cwd: "/tmp/work",
    endCursor: "4",
    endedAt: recordedAt,
    exitCode: 0,
    id: "blk_1_2_0",
    startCursor: "2",
    startedAt: recordedAt,
    type: "block",
  } as const;
  const summary = {
    block,
    generation: 1,
    terminalId: liveTerminal.id,
  } as const;
  const results = new Map<string, unknown>([
    [
      "terminal.events.list",
      {
        headTerminalCursor: "1",
        items: [],
        live: { events: [block], generation: 1, truncated: false },
        method: "terminal.events.list",
        terminalId: liveTerminal.id,
      },
    ],
    [
      "terminal.list",
      { items: [liveTerminal], live: [summary], method: "terminal.list" },
    ],
    [
      "terminal.show",
      { live: summary, method: "terminal.show", terminal: liveTerminal },
    ],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as { readonly method: string };
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${payload.method}`,
        payload: { ok: true, result: results.get(payload.method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const listed = await client.listTerminals(
    { afterCursor: "0", limit: 10, workspaceId: "workspace_01" },
    { messageId: "req_term_list_live" },
  );
  const shown = await client.showTerminal(
    { terminalId: liveTerminal.id },
    { messageId: "req_term_show_live" },
  );
  const events = await client.listTerminalEvents(
    { afterTerminalCursor: "0", limit: 10, terminalId: liveTerminal.id },
    { messageId: "req_term_events_live" },
  );
  assert.deepEqual(listed.live, [summary]);
  assert.deepEqual(shown.live, summary);
  assert.deepEqual(events.live, {
    events: [block],
    generation: 1,
    truncated: false,
  });
});
