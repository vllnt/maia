import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../errors.js";

import { readPlan } from "./database.js";
import { canonicalPlanPayload } from "./plan-payload.js";
import {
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
import { withReplay } from "./replay-store.js";
import {
  CODEX_INTEGRATION,
  type CodexIntegrationPlanRecord,
  type CodexIntegrationPlanTarget,
  type CodexOwnerKind,
  type CommandInput,
  type PlanRow,
  type ReplayResult,
} from "./types.js";

type ValidatedPlanTarget = {
  readonly adapterVersion: string;
  readonly executableIdentity: CodexIntegrationPlanTarget["executableIdentity"];
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKinds: readonly CodexOwnerKind[];
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

type PlanInsertCandidate = {
  readonly createdAtMs: number;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly planJson: string;
  readonly target: ValidatedPlanTarget;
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

const validateTargetIdentity = (
  target: CodexIntegrationPlanTarget,
): Omit<
  ValidatedPlanTarget,
  "adapterVersion" | "sandboxPolicyRevision" | "vouchPolicyRevision"
> => ({
  executableIdentity: {
    device: requireFilesystemIdentity(
      target.executableIdentity.device,
      "The Codex executable device",
    ),
    inode: requireFilesystemIdentity(
      target.executableIdentity.inode,
      "The Codex executable inode",
    ),
    sizeBytes: requireFilesystemIdentity(
      target.executableIdentity.sizeBytes,
      "The Codex executable size",
    ),
  },
  executablePath: requireBoundedPath(
    target.executablePath,
    "The Codex executable path",
  ),
  executableSha256: requireHexDigest(
    target.executableSha256,
    "The Codex executable digest",
  ),
  ownerKinds: normalizeOwnerKinds(target.ownerKinds),
});

const validateTargetPolicy = (
  target: CodexIntegrationPlanTarget,
): Pick<
  ValidatedPlanTarget,
  "adapterVersion" | "sandboxPolicyRevision" | "vouchPolicyRevision"
> => ({
  adapterVersion: requireBoundedRevision(
    target.adapterVersion,
    "The Codex adapter version",
  ),
  sandboxPolicyRevision: requireBoundedRevision(
    target.sandboxPolicyRevision,
    "The Codex sandbox policy revision",
  ),
  vouchPolicyRevision: requireBoundedRevision(
    target.vouchPolicyRevision,
    "The Codex vouch policy revision",
  ),
});

const validatePlanTarget = (
  target: CodexIntegrationPlanTarget,
): ValidatedPlanTarget => ({
  ...validateTargetIdentity(target),
  ...validateTargetPolicy(target),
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

const buildPlanInsertCandidate = (
  input: CommandInput & {
    readonly planId: string;
    readonly target: CodexIntegrationPlanTarget;
  },
): PlanInsertCandidate => {
  const identity = parsePlanIdentity(input);
  const target = validatePlanTarget(input.target);
  const planJson = JSON.stringify(canonicalPlanPayload(target));
  const planBytes = Buffer.byteLength(planJson, "utf8");
  assertPlanBytesWithinLimit(planBytes);
  return {
    createdAtMs: identity.createdAtMs,
    expiresAt: plusMilliseconds(input.recordedAt, PLAN_TTL_MS),
    expiresAtMs: identity.createdAtMs + PLAN_TTL_MS,
    planBytes,
    planDigest: createPlanDigest(planJson),
    planId: identity.planId,
    planJson,
    target,
  };
};

const assertExistingPlanCompatible = (
  existing: PlanRow,
  candidate: PlanInsertCandidate,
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
  candidate: PlanInsertCandidate,
) =>
  [
    candidate.planId,
    CODEX_INTEGRATION,
    CODEX_INTEGRATION,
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
  candidate: PlanInsertCandidate,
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

const runCreateCodexIntegrationPlan = (
  database: DatabaseSync,
  input: CommandInput & {
    readonly planId: string;
    readonly target: CodexIntegrationPlanTarget;
  },
): {
  readonly method: "integration.plan.codex";
  readonly plan: CodexIntegrationPlanRecord;
} => {
  const candidate = buildPlanInsertCandidate(input);
  const existing = readPlan(database, candidate.planId);
  if (existing !== undefined) {
    assertExistingPlanCompatible(existing, candidate);
    return { method: "integration.plan.codex", plan: projectPlan(existing) };
  }
  insertPlan(database, input.recordedAt, candidate);
  const inserted = loadPlanOrCorrupt(database, candidate.planId);
  return { method: "integration.plan.codex", plan: projectPlan(inserted) };
};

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
  withReplay(database, { ...input, method: "integration.plan.codex" }, () =>
    runCreateCodexIntegrationPlan(database, input),
  );

export const readCodexPlan = (
  database: DatabaseSync,
  planId: string,
): CodexIntegrationPlanRecord | undefined => {
  const validatedPlanId = requireBoundedIdentifier(
    planId,
    "The integration plan identifier",
  );
  const plan = readPlan(database, validatedPlanId);
  if (plan === undefined) return undefined;
  return projectPlan(plan);
};
