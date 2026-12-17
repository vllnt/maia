import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../errors/index.js";

import {
  CODEX_INTEGRATION,
  type CodexIntegrationPlanRecord,
  type CodexIntegrationPlanTarget,
  type CommandInput,
  type IntegrationPlanRecord,
  type IntegrationPlanTarget,
  type OwnerKindOf,
  type PlanRow,
  type ReplayResult,
  type VendorIntegration,
} from "./contract.js";
import { readPlan } from "./database.js";
import { canonicalPlanPayload } from "./plan-payload.js";
import {
  integrationLabel,
  normalizeOwnerKinds,
  parseNodeClockRecordedAtMs,
  PLAN_MAX_BYTES,
  PLAN_TTL_MS,
  plusMilliseconds,
  requireBoundedIdentifier,
  requireBoundedPath,
  requireBoundedRevision,
  requireHexDigest,
} from "./policy.js";
import { projectPlan } from "./projection.js";
import { requireClockCaughtUp, withReplay } from "./replay-store.js";

type ValidatedPlanTarget<TIntegration extends VendorIntegration> = {
  readonly adapterVersion: string;
  readonly executableIdentity: IntegrationPlanTarget["executableIdentity"];
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKinds: readonly OwnerKindOf<TIntegration>[];
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

type PlanInsertCandidate<TIntegration extends VendorIntegration> = {
  readonly createdAtMs: number;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly integration: TIntegration;
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly planJson: string;
  readonly target: ValidatedPlanTarget<TIntegration>;
};

type CreatePlanInput<TIntegration extends VendorIntegration> = CommandInput & {
  readonly integration: TIntegration;
  readonly planId: string;
  readonly target: IntegrationPlanTarget;
};

type CreatePlanResult<TIntegration extends VendorIntegration> = {
  readonly method: `integration.plan.${TIntegration}`;
  readonly plan: IntegrationPlanRecord<TIntegration>;
};

const requireFilesystemIdentity = (value: string, label: string): string => {
  if (!/^[0-9]{1,20}$/u.test(value)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} must be an unsigned decimal filesystem identity.`,
    );
  }
  return value;
};

const validateFilesystemIdentity = (
  identity: IntegrationPlanTarget["executableIdentity"],
  label: string,
): IntegrationPlanTarget["executableIdentity"] => ({
  device: requireFilesystemIdentity(
    identity.device,
    `The ${label} executable device`,
  ),
  inode: requireFilesystemIdentity(
    identity.inode,
    `The ${label} executable inode`,
  ),
  sizeBytes: requireFilesystemIdentity(
    identity.sizeBytes,
    `The ${label} executable size`,
  ),
});

const validateTargetIdentity = <TIntegration extends VendorIntegration>(
  target: IntegrationPlanTarget,
  integration: TIntegration,
): Omit<
  ValidatedPlanTarget<TIntegration>,
  "adapterVersion" | "sandboxPolicyRevision" | "vouchPolicyRevision"
> => {
  const label = integrationLabel(integration);
  return {
    executableIdentity: validateFilesystemIdentity(
      target.executableIdentity,
      label,
    ),
    executablePath: requireBoundedPath(
      target.executablePath,
      `The ${label} executable path`,
    ),
    executableSha256: requireHexDigest(
      target.executableSha256,
      `The ${label} executable digest`,
    ),
    ownerKinds: normalizeOwnerKinds(target.ownerKinds, integration),
  };
};

const validateTargetPolicy = (
  target: IntegrationPlanTarget,
  integration: VendorIntegration,
): Pick<
  ValidatedPlanTarget<VendorIntegration>,
  "adapterVersion" | "sandboxPolicyRevision" | "vouchPolicyRevision"
> => {
  const label = integrationLabel(integration);
  return {
    adapterVersion: requireBoundedRevision(
      target.adapterVersion,
      `The ${label} adapter version`,
    ),
    sandboxPolicyRevision: requireBoundedRevision(
      target.sandboxPolicyRevision,
      `The ${label} sandbox policy revision`,
    ),
    vouchPolicyRevision: requireBoundedRevision(
      target.vouchPolicyRevision,
      `The ${label} vouch policy revision`,
    ),
  };
};

const validatePlanTarget = <TIntegration extends VendorIntegration>(
  target: IntegrationPlanTarget,
  integration: TIntegration,
): ValidatedPlanTarget<TIntegration> => ({
  ...validateTargetIdentity(target, integration),
  ...validateTargetPolicy(target, integration),
});

const createPlanDigest = (planJson: string): string =>
  createHash("sha256").update(planJson).digest("hex");

const assertPlanBytesWithinLimit = (planBytes: number): void => {
  if (planBytes <= PLAN_MAX_BYTES) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_failed",
    "The integration plan exceeds the 8 KiB storage contract.",
  );
};

const parsePlanIdentity = (
  input: CommandInput & { readonly planId: string },
): { readonly createdAtMs: number; readonly planId: string } => ({
  createdAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration plan creation timestamp",
  ),
  planId: requireBoundedIdentifier(
    input.planId,
    "The integration plan identifier",
  ),
});

const buildPlanInsertCandidate = <TIntegration extends VendorIntegration>(
  input: CreatePlanInput<TIntegration>,
): PlanInsertCandidate<TIntegration> => {
  const identity = parsePlanIdentity(input);
  const target = validatePlanTarget(input.target, input.integration);
  const planJson = JSON.stringify(
    canonicalPlanPayload(input.integration, target),
  );
  const planBytes = Buffer.byteLength(planJson, "utf8");
  assertPlanBytesWithinLimit(planBytes);
  return {
    createdAtMs: identity.createdAtMs,
    expiresAt: plusMilliseconds(input.recordedAt, PLAN_TTL_MS),
    expiresAtMs: identity.createdAtMs + PLAN_TTL_MS,
    integration: input.integration,
    planBytes,
    planDigest: createPlanDigest(planJson),
    planId: identity.planId,
    planJson,
    target,
  };
};

const assertExistingPlanCompatible = (
  existing: PlanRow,
  candidate: PlanInsertCandidate<VendorIntegration>,
): void => {
  if (
    existing.planDigest === candidate.planDigest &&
    existing.planJson === candidate.planJson
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration plan identifier already exists with different content.",
  );
};

const buildInsertPlanParameters = (
  recordedAt: string,
  candidate: PlanInsertCandidate<VendorIntegration>,
) =>
  [
    candidate.planId,
    candidate.integration,
    candidate.integration,
    candidate.target.executablePath,
    candidate.target.executableSha256,
    candidate.target.adapterVersion,
    JSON.stringify(candidate.target.ownerKinds),
    candidate.target.sandboxPolicyRevision,
    candidate.target.vouchPolicyRevision,
    candidate.planJson,
    candidate.planDigest,
    candidate.planBytes,
    recordedAt,
    candidate.createdAtMs,
    candidate.expiresAt,
    candidate.expiresAtMs,
  ] as const;

const insertPlan = (
  database: DatabaseSync,
  recordedAt: string,
  candidate: PlanInsertCandidate<VendorIntegration>,
): void => {
  const parameters = buildInsertPlanParameters(recordedAt, candidate);
  database
    .prepare(
      `INSERT INTO integration_authorization_plans(
          plan_id, integration, target_count, target_adapter, executable_path,
          executable_sha256, adapter_version, owner_kinds_json,
          sandbox_policy_revision, vouch_policy_revision, plan_json, plan_digest,
          plan_bytes, created_at, created_at_ms, expires_at, expires_at_ms
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(...parameters);
};

const loadPlanOrCorrupt = (database: DatabaseSync, planId: string): PlanRow => {
  const inserted = readPlan(database, planId);
  if (inserted !== undefined) {
    return inserted;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration plan was not persisted.",
  );
};

const runCreateIntegrationPlan = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: CreatePlanInput<TIntegration>,
): CreatePlanResult<TIntegration> => {
  const method = `integration.plan.${input.integration}` as const;
  const candidate = buildPlanInsertCandidate(input);
  const existing = readPlan(database, candidate.planId);
  if (existing !== undefined) {
    assertExistingPlanCompatible(existing, candidate);
    return { method, plan: projectPlan(existing, input.integration) };
  }
  requireClockCaughtUp(database, candidate.createdAtMs);
  insertPlan(database, input.recordedAt, candidate);
  const inserted = loadPlanOrCorrupt(database, candidate.planId);
  return { method, plan: projectPlan(inserted, input.integration) };
};

export const createIntegrationPlan = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: CreatePlanInput<TIntegration>,
): ReplayResult<CreatePlanResult<TIntegration>> =>
  withReplay(
    database,
    { ...input, method: `integration.plan.${input.integration}` },
    () => runCreateIntegrationPlan(database, input),
  );

export const createCodexIntegrationPlan = (
  database: DatabaseSync,
  input: CommandInput & {
    readonly planId: string;
    readonly target: CodexIntegrationPlanTarget;
  },
): ReplayResult<{
  readonly method: "integration.plan.codex";
  readonly plan: CodexIntegrationPlanRecord;
}> =>
  createIntegrationPlan(database, { ...input, integration: CODEX_INTEGRATION });

/** Reads one plan of the requested integration; other integrations stay hidden. */
export const readIntegrationPlan = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: { readonly integration: TIntegration; readonly planId: string },
): IntegrationPlanRecord<TIntegration> | undefined => {
  const validatedPlanId = requireBoundedIdentifier(
    input.planId,
    "The integration plan identifier",
  );
  const plan = readPlan(database, validatedPlanId);
  if (plan?.integration !== input.integration) return undefined;
  return projectPlan(plan, input.integration);
};

export const readCodexPlan = (
  database: DatabaseSync,
  planId: string,
): CodexIntegrationPlanRecord | undefined =>
  readIntegrationPlan(database, { integration: CODEX_INTEGRATION, planId });
