import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  RECEIPT_LIST_NON_FILTER_METHODS,
  receiptListParametersSchema,
} from "../local-node/index.js";

import {
  TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES,
  teamWorkspaceBootstrapApplyParametersSchema as applyParameters,
  teamWorkspaceBootstrapApplyResultSchema as applyResult,
  teamWorkspaceBootstrapPreviewParametersSchema as previewParameters,
  teamWorkspaceBootstrapPreviewResultSchema as previewResult,
} from "./contract.js";
import { TEAM_WORKSPACE_FEATURE } from "./feature.js";

const intent = {
  commandId: "command_01",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: 1,
  workspaceName: "Ada's Workspace",
} as const;
const digest = `sha256:${"a".repeat(64)}`;
const applyInput = { ...intent, inputDigest: digest, previewId: "preview_01" };
const reserved = {
  clientId: "client_01",
  deviceId: "device_01",
  nodeId: "node_01",
  teamWorkspaceId: "team_workspace_01",
  userId: "user_01",
} as const;
const preview = {
  ...reserved,
  authoritySource: "local-os-profile-owner",
  commandId: intent.commandId,
  expectedBootstrapRevision: "0",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: "2026-10-01T00:00:00.000Z",
  method: "team-workspace.bootstrap.preview",
  nodeEpoch: "epoch_01",
  previewId: "preview_01",
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
} as const;
const receipt = {
  actorId: reserved.userId,
  aggregateRevision: "1",
  commandId: intent.commandId,
  createdAt: "2026-10-01T00:01:00.000Z",
  eventCursor: "1",
  method: "team-workspace.bootstrap.apply",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: reserved.nodeId, type: "control-node-bootstrap" },
  updatedAt: "2026-10-01T00:01:00.000Z",
} as const;
const applied = {
  ...reserved,
  authoritySource: "local-os-profile-owner",
  bootstrapRevision: "1",
  commandId: intent.commandId,
  delivery: "new",
  inputDigest: digest,
  method: "team-workspace.bootstrap.apply",
  previewId: "preview_01",
  receipt,
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
} as const;

const accepts = (
  schema: { readonly safeParse: (input: unknown) => { success: boolean } },
  inputs: readonly unknown[],
) => inputs.map((input) => schema.safeParse(input).success);

describe("team Workspace bootstrap shapes", () => {
  it("accepts the preview and apply parameters and results", () => {
    expect(previewParameters.safeParse(intent).success).toBe(true);
    expect(applyParameters.safeParse(applyInput).success).toBe(true);
    expect(previewResult.safeParse(preview).success).toBe(true);
    expect(applyResult.safeParse(applied).success).toBe(true);
    expect(
      applyResult.safeParse({ ...applied, delivery: "duplicate" }).success,
    ).toBe(true);
  });

  it("accepts names at the byte bound and rejects one byte more", () => {
    const names = ["a".repeat(160), "é".repeat(80), "Ada Ünal", "日本語"];
    expect(
      accepts(
        previewParameters,
        names.map((name) => ({ ...intent, ownerDisplayName: name })),
      ),
    ).toEqual(names.map(() => true));
    const tooLong = ["a".repeat(161), "é".repeat(81), "日".repeat(54)];
    expect(
      accepts(
        previewParameters,
        tooLong.map((name) => ({ ...intent, workspaceName: name })),
      ),
    ).toEqual(tooLong.map(() => false));
  });

  it("is a release-disabled CLI-only pair, routed through the Local Node", () => {
    const [previewOperation, applyOperation] =
      TEAM_WORKSPACE_FEATURE.operations;
    expect(
      TEAM_WORKSPACE_FEATURE.operations.map((operation) => [
        operation.method,
        operation.policy.releaseQualified,
        operation.projections,
      ]),
    ).toEqual(
      [previewOperation, applyOperation].map((operation) => [
        operation.method,
        false,
        {
          agent: expect.objectContaining({ access: "human-only" }),
          cli: true,
          coordinator: false,
          desktop: false,
          mobile: false,
          paired: true,
          voice: false,
        },
      ]),
    );
    expect([
      previewOperation.policy.risk,
      previewOperation.policy.receipt,
      applyOperation.policy.risk,
      applyOperation.policy.receipt,
      applyOperation.policy.confirmation,
      applyOperation.policy.ownReceipt,
      applyOperation.policy.revisionGuard,
    ]).toEqual([
      "reversible",
      "none",
      "consequential",
      "required",
      "trusted-client-required",
      true,
      true,
    ]);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "team-workspace.bootstrap.preview",
        parameters: intent,
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "team-workspace.bootstrap.apply",
        parameters: applyInput,
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(preview).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(applied).success).toBe(true);
    expect([
      agentExposureOf("team-workspace.bootstrap.preview").access,
      agentExposureOf("team-workspace.bootstrap.apply").access,
    ]).toEqual(["human-only", "human-only"]);
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(
      "team-workspace.bootstrap.apply",
    );
    expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(
      "team-workspace.bootstrap.preview",
    );
  });

  it("filters receipts on the apply method only", () => {
    expect(
      receiptListParametersSchema.safeParse({
        limit: 1,
        method: "team-workspace.bootstrap.apply",
      }).success,
    ).toBe(true);
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain(
      "team-workspace.bootstrap.preview",
    );
    expect(TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES).toEqual([
      "bootstrap_already_completed",
      "bootstrap_authority_unavailable",
      "bootstrap_binding_mismatch",
      "bootstrap_channel_invalid",
      "bootstrap_confirmation_required",
      "bootstrap_integrity_failed",
      "bootstrap_preview_expired",
      "idempotency_conflict",
      "revision_conflict",
    ]);
  });
});

describe("team Workspace bootstrap caller authority and bindings", () => {
  it("rejects every caller-supplied identity, role, authority and credential field", () => {
    const smuggled = [
      { userId: "user_01" },
      { deviceId: "device_01" },
      { clientId: "client_01" },
      { teamWorkspaceId: "team_workspace_01" },
      { nodeId: "node_01" },
      { nodeEpoch: "epoch_01" },
      { role: "owner" },
      { authority: "local-os-profile-owner" },
      { authoritySource: "local-os-profile-owner" },
      { credential: "x".repeat(43) },
      { proof: "x".repeat(43) },
      { token: "x".repeat(43) },
      { path: "/Users/ada/.maia" },
      { profile: "default" },
      { uid: 501 },
      { osUser: "ada" },
      { issuedAt: "2026-10-01T00:00:00.000Z" },
      { expiresAt: "2026-10-01T00:02:00.000Z" },
      { releaseQualified: true },
      { unknown: true },
    ];
    expect(
      accepts(
        previewParameters,
        smuggled.map((extra) => ({ ...intent, ...extra })),
      ),
    ).toEqual(smuggled.map(() => false));
    expect(
      accepts(
        applyParameters,
        smuggled.map((extra) => ({ ...applyInput, ...extra })),
      ),
    ).toEqual(smuggled.map(() => false));
  });

  it("rejects a preview-only field on apply and a binding field on preview", () => {
    expect(
      previewParameters.safeParse({
        ...intent,
        inputDigest: digest,
        previewId: "preview_01",
      }).success,
    ).toBe(false);
    const { inputDigest: _digest, ...withoutDigest } = applyInput;
    const { previewId: _preview, ...withoutPreview } = applyInput;
    expect(accepts(applyParameters, [withoutDigest, withoutPreview])).toEqual([
      false,
      false,
    ]);
  });

  it("rejects malformed names without rewriting them", () => {
    const malformed = [
      "",
      " Ada",
      "Ada ",
      " Ada",
      "Ada\u0000",
      "Ada\nLee",
      "Ada\tLee",
      "Ada‮lee",
      "Ada\u007F",
      "Ada\u0085",
      "Café",
      "Ada\uD800",
    ];
    expect(
      accepts(
        previewParameters,
        malformed.map((name) => ({ ...intent, ownerDisplayName: name })),
      ),
    ).toEqual(malformed.map(() => false));
    expect(
      accepts(
        applyParameters,
        malformed.map((name) => ({ ...applyInput, workspaceName: name })),
      ),
    ).toEqual(malformed.map(() => false));
  });

  it("rejects malformed command IDs, revisions, versions, digests and preview IDs", () => {
    const malformedIntent = [
      { commandId: "" },
      { commandId: "a".repeat(129) },
      { commandId: "-command" },
      { commandId: "command id" },
      { expectedBootstrapRevision: "1" },
      { expectedBootstrapRevision: 0 },
      { expectedBootstrapRevision: "00" },
      { schemaVersion: 2 },
      { schemaVersion: "1" },
    ];
    expect(
      accepts(
        previewParameters,
        malformedIntent.map((change) => ({ ...intent, ...change })),
      ),
    ).toEqual(malformedIntent.map(() => false));
    const malformedBinding = [
      ...malformedIntent,
      { inputDigest: "sha256:" },
      { inputDigest: digest.toUpperCase() },
      { inputDigest: `sha256:${"a".repeat(63)}` },
      { inputDigest: `sha256:${"a".repeat(65)}` },
      { inputDigest: `md5:${"a".repeat(64)}` },
      { previewId: "" },
      { previewId: "preview 01" },
    ];
    expect(
      accepts(
        applyParameters,
        malformedBinding.map((change) => ({ ...applyInput, ...change })),
      ),
    ).toEqual(malformedBinding.map(() => false));
  });
});

describe("team Workspace bootstrap result and receipt relationships", () => {
  it("binds the preview to a two-minute lifetime and six distinct reserved IDs", () => {
    const rejected = [
      { expiresAt: "2026-10-01T00:03:00.000Z" },
      { expiresAt: "2026-10-01T00:00:00.000Z" },
      { issuedAt: "2026-10-01T00:00:01.000Z" },
      { role: "administrator" },
      { authoritySource: "bearer" },
      { releaseQualified: true },
      { expectedBootstrapRevision: "1" },
      { userId: reserved.nodeId },
      { deviceId: reserved.clientId },
      { previewId: reserved.teamWorkspaceId },
      { extra: true },
    ];
    expect(
      accepts(
        previewResult,
        rejected.map((change) => ({ ...preview, ...change })),
      ),
    ).toEqual(rejected.map(() => false));
  });

  it("ties the apply result to the new Node, the new User and revision one", () => {
    const rejected = [
      { bootstrapRevision: "0" },
      { bootstrapRevision: "2" },
      { delivery: "replayed" },
      { role: "member" },
      { releaseQualified: true },
      { userId: reserved.nodeId },
      { receipt: { ...receipt, actorId: "user_02" } },
      { receipt: { ...receipt, aggregateRevision: "2" } },
      { receipt: { ...receipt, commandId: "command_02" } },
      { receipt: { ...receipt, method: "team-workspace.bootstrap.preview" } },
      { receipt: { ...receipt, target: { id: "node_02", type: "node" } } },
      {
        receipt: {
          ...receipt,
          target: { id: reserved.nodeId, type: "control-node" },
        },
      },
      { receipt: { ...receipt, updatedAt: "2026-10-01T00:01:01.000Z" } },
      { receipt: { ...receipt, state: "failed" } },
      { token: "x".repeat(43) },
      { path: "/Users/ada/.maia" },
    ];
    expect(
      accepts(
        applyResult,
        rejected.map((change) => ({ ...applied, ...change })),
      ),
    ).toEqual(rejected.map(() => false));
  });

  it("keeps the preview result out of the apply result and the reverse", () => {
    expect(previewResult.safeParse(applied).success).toBe(false);
    expect(applyResult.safeParse(preview).success).toBe(false);
    expect(
      localNodeSuccessResultSchema.safeParse({
        ...applied,
        method: "team-workspace.bootstrap.preview",
      }).success,
    ).toBe(false);
  });
});
