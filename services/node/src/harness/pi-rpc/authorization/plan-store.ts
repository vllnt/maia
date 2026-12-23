import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import type {
  PiRpcArtifactManifest,
  PiRpcCommandInput,
  PiRpcIntegrationPlanRecord,
  PiRpcIntegrationPlanTarget,
  PiRpcReplayResult,
} from "./records/index.js";
import {
  type PiRpcManifestRow,
  type PiRpcPlanRow,
  readPiRpcManifestRow,
  readPiRpcPlanRow,
} from "./records/index.js";
import {
  PI_RPC_MAX_PLAN_BYTES,
  PI_RPC_PLAN_TTL_MS,
  plusPiRpcMilliseconds,
  requirePiRpcDigest,
  requirePiRpcFilesystemIdentity,
  requirePiRpcIdentifier,
  requirePiRpcManifest,
  requirePiRpcOwnerKinds,
  requirePiRpcPath,
  requirePiRpcRevision,
  requirePiRpcTimestampMs,
} from "./records/index.js";
import { projectPiRpcPlan } from "./records/index.js";
import { withPiRpcReplay } from "./records/index.js";

type ValidatedTarget = PiRpcIntegrationPlanTarget;

const validateEntryIdentity = (
  artifact: PiRpcIntegrationPlanTarget["artifact"],
): void => {
  requirePiRpcPath(artifact.entryPath, "The Pi RPC entry path");
  requirePiRpcDigest(artifact.entrySha256, "The Pi RPC entry digest");
  requirePiRpcFilesystemIdentity(
    artifact.entryIdentity.device,
    "The Pi RPC entry device",
  );
  requirePiRpcFilesystemIdentity(
    artifact.entryIdentity.inode,
    "The Pi RPC entry inode",
  );
  requirePiRpcFilesystemIdentity(
    artifact.entryIdentity.sizeBytes,
    "The Pi RPC entry size",
  );
};

const validateInterpreterIdentity = (
  artifact: PiRpcIntegrationPlanTarget["artifact"],
): void => {
  requirePiRpcPath(artifact.interpreterPath, "The Pi RPC interpreter path");
  requirePiRpcDigest(
    artifact.interpreterSha256,
    "The Pi RPC interpreter digest",
  );
  requirePiRpcFilesystemIdentity(
    artifact.interpreterIdentity.device,
    "The Pi RPC interpreter device",
  );
  requirePiRpcFilesystemIdentity(
    artifact.interpreterIdentity.inode,
    "The Pi RPC interpreter inode",
  );
  requirePiRpcFilesystemIdentity(
    artifact.interpreterIdentity.sizeBytes,
    "The Pi RPC interpreter size",
  );
};

const validateInterpreterKind = (
  artifact: PiRpcIntegrationPlanTarget["artifact"],
): void => {
  if (
    artifact.interpreterArchitecture !== "arm64" &&
    artifact.interpreterArchitecture !== "x64"
  )
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC interpreter architecture is unsupported.",
    );
  if (artifact.interpreterVersion !== "24.22.1")
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC interpreter version is unsupported.",
    );
};

const validateArtifactIdentity = (
  artifact: PiRpcIntegrationPlanTarget["artifact"],
): PiRpcIntegrationPlanTarget["artifact"] => {
  requirePiRpcManifest(artifact);
  validateEntryIdentity(artifact);
  validateInterpreterIdentity(artifact);
  validateInterpreterKind(artifact);
  return artifact;
};

const validateTarget = (
  target: PiRpcIntegrationPlanTarget,
): ValidatedTarget => ({
  adapterVersion: requirePiRpcRevision(
    target.adapterVersion,
    "The Pi RPC adapter version",
  ),
  artifact: validateArtifactIdentity(target.artifact),
  conversationPolicyRevision: requirePiRpcRevision(
    target.conversationPolicyRevision,
    "The Pi RPC conversation policy revision",
  ),
  ownerKinds: requirePiRpcOwnerKinds(target.ownerKinds),
  vouchPolicyRevision: requirePiRpcRevision(
    target.vouchPolicyRevision,
    "The Pi RPC vouch policy revision",
  ),
});

const publicArtifact = (
  artifact: PiRpcIntegrationPlanTarget["artifact"],
): Omit<PiRpcIntegrationPlanTarget["artifact"], "entries"> => {
  const { entries: _entries, ...summary } = artifact;
  return summary;
};

const canonicalPlanPayload = (target: ValidatedTarget) => ({
  integration: "pi-rpc" as const,
  target: {
    adapter: "pi-rpc" as const,
    adapterVersion: target.adapterVersion,
    artifact: publicArtifact(target.artifact),
    conversationPolicyRevision: target.conversationPolicyRevision,
    ownerKinds: target.ownerKinds,
    vouchPolicyRevision: target.vouchPolicyRevision,
  },
});

type PlanCandidate = {
  readonly createdAtMs: number;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly planJson: string;
  readonly target: ValidatedTarget;
};

const planCandidate = (
  input: PiRpcCommandInput & {
    readonly planId: string;
    readonly target: PiRpcIntegrationPlanTarget;
  },
): PlanCandidate => {
  const createdAtMs = requirePiRpcTimestampMs(
    input.recordedAt,
    "The Pi RPC plan timestamp",
  );
  const target = validateTarget(input.target);
  const planJson = JSON.stringify(canonicalPlanPayload(target));
  const planBytes = Buffer.byteLength(planJson, "utf8");
  if (planBytes > PI_RPC_MAX_PLAN_BYTES)
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC integration plan exceeds its storage bound.",
    );
  return {
    createdAtMs,
    expiresAt: plusPiRpcMilliseconds(input.recordedAt, PI_RPC_PLAN_TTL_MS),
    expiresAtMs: createdAtMs + PI_RPC_PLAN_TTL_MS,
    planBytes,
    planDigest: createHash("sha256").update(planJson).digest("hex"),
    planId: requirePiRpcIdentifier(input.planId, "The Pi RPC plan identifier"),
    planJson,
    target,
  };
};

const manifestMatches = (
  row: PiRpcManifestRow,
  manifest: PiRpcArtifactManifest,
): boolean =>
  row.fileCount === manifest.fileCount &&
  row.excludedBinEntryCount === manifest.excludedBinEntryCount &&
  row.manifestBytes === manifest.manifestBytes &&
  row.packageManifestSha256 === manifest.packageManifestSha256 &&
  row.packageName === manifest.packageName &&
  row.packageRootDevice === manifest.packageRootIdentity.device &&
  row.packageRootInode === manifest.packageRootIdentity.inode &&
  row.packageRootPath === manifest.packageRootPath &&
  row.packageVersion === manifest.packageVersion &&
  row.totalBytes === manifest.totalBytes;

const persistedEntryCount = (
  database: DatabaseSync,
  manifest: PiRpcArtifactManifest,
): number =>
  (
    database
      .prepare(
        `SELECT COUNT(*) AS value FROM pi_rpc_artifact_manifest_entries
         WHERE closure_sha256 = ?`,
      )
      .get(manifest.closureSha256) as { readonly value: number }
  ).value;

const persistedEntriesMatch = (
  database: DatabaseSync,
  manifest: PiRpcArtifactManifest,
): boolean =>
  persistedEntryCount(database, manifest) === manifest.fileCount &&
  manifest.entries.every((entry) => {
    const row = database
      .prepare(
        `SELECT byte_count AS byteCount, executable AS executable,
          relative_path AS relativePath, sha256 AS sha256
         FROM pi_rpc_artifact_manifest_entries
         WHERE closure_sha256 = ? AND ordinal = ?`,
      )
      .get(manifest.closureSha256, entry.ordinal) as
      | undefined
      | {
          readonly byteCount: number;
          readonly executable: number;
          readonly relativePath: string;
          readonly sha256: string;
        };
    return (
      row?.byteCount === entry.byteCount &&
      row.executable === (entry.executable ? 1 : 0) &&
      row.relativePath === entry.relativePath &&
      row.sha256 === entry.sha256
    );
  });

const insertManifestEntries = (
  database: DatabaseSync,
  manifest: PiRpcArtifactManifest,
): void => {
  const statement = database.prepare(
    `INSERT INTO pi_rpc_artifact_manifest_entries(
      closure_sha256, ordinal, relative_path, byte_count, sha256, executable
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  manifest.entries.forEach((entry) => {
    statement.run(
      manifest.closureSha256,
      entry.ordinal,
      entry.relativePath,
      entry.byteCount,
      entry.sha256,
      entry.executable ? 1 : 0,
    );
  });
};

const insertManifest = (
  database: DatabaseSync,
  manifest: PiRpcArtifactManifest,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_artifact_manifests(
        closure_sha256, package_root_path, package_root_device,
        package_root_inode, package_name, package_version,
        package_manifest_sha256, excluded_bin_entry_count, file_count,
        total_bytes, manifest_bytes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      manifest.closureSha256,
      manifest.packageRootPath,
      manifest.packageRootIdentity.device,
      manifest.packageRootIdentity.inode,
      manifest.packageName,
      manifest.packageVersion,
      manifest.packageManifestSha256,
      manifest.excludedBinEntryCount,
      manifest.fileCount,
      manifest.totalBytes,
      manifest.manifestBytes,
      recordedAt,
    );
  insertManifestEntries(database, manifest);
};

const ensureManifest = (
  database: DatabaseSync,
  manifest: PiRpcArtifactManifest,
  recordedAt: string,
): void => {
  const existing = readPiRpcManifestRow(database, manifest.closureSha256);
  if (existing === undefined) {
    insertManifest(database, manifest, recordedAt);
    return;
  }
  if (
    manifestMatches(existing, manifest) &&
    persistedEntriesMatch(database, manifest)
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC closure digest is already bound to different artifact content.",
  );
};

const planArtifactValues = (
  artifact: PiRpcIntegrationPlanTarget["artifact"],
): readonly (number | string)[] => [
  artifact.interpreterPath,
  artifact.interpreterIdentity.device,
  artifact.interpreterIdentity.inode,
  artifact.interpreterIdentity.sizeBytes,
  artifact.interpreterSha256,
  artifact.interpreterArchitecture,
  artifact.entryPath,
  artifact.entryIdentity.device,
  artifact.entryIdentity.inode,
  artifact.entryIdentity.sizeBytes,
  artifact.entrySha256,
  artifact.packageRootPath,
  artifact.packageRootIdentity.device,
  artifact.packageRootIdentity.inode,
  artifact.closureSha256,
];

const planInsertValues = (
  candidate: PlanCandidate,
  recordedAt: string,
): readonly (number | string)[] => [
  candidate.planId,
  ...planArtifactValues(candidate.target.artifact),
  candidate.target.adapterVersion,
  JSON.stringify(candidate.target.ownerKinds),
  candidate.target.conversationPolicyRevision,
  candidate.target.vouchPolicyRevision,
  candidate.planJson,
  candidate.planDigest,
  candidate.planBytes,
  recordedAt,
  candidate.createdAtMs,
  candidate.expiresAt,
  candidate.expiresAtMs,
];

const insertPlan = (
  database: DatabaseSync,
  candidate: PlanCandidate,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_authorization_plans(
        plan_id, integration, target_adapter, interpreter_path,
        interpreter_device, interpreter_inode, interpreter_size_bytes,
        interpreter_sha256, interpreter_version, interpreter_architecture,
        entry_path, entry_device, entry_inode, entry_size_bytes, entry_sha256,
        package_root_path, package_root_device,
        package_root_inode, closure_sha256, adapter_version, owner_kinds_json,
        conversation_policy_revision, vouch_policy_revision, plan_json,
        plan_digest, plan_bytes, created_at, created_at_ms, expires_at,
        expires_at_ms
      ) VALUES (?, 'pi-rpc', 'pi-rpc', ?, ?, ?, ?, ?, '24.22.1', ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(...planInsertValues(candidate, recordedAt));
};

const existingPlanMatches = (
  row: PiRpcPlanRow,
  candidate: PlanCandidate,
): boolean =>
  row.planDigest === candidate.planDigest &&
  row.planJson === candidate.planJson;

const createPlan = (
  database: DatabaseSync,
  candidate: PlanCandidate,
  recordedAt: string,
): PiRpcIntegrationPlanRecord => {
  ensureManifest(database, candidate.target.artifact, recordedAt);
  const existing = readPiRpcPlanRow(database, candidate.planId);
  if (existing !== undefined) {
    if (existingPlanMatches(existing, candidate))
      return projectPiRpcPlan(database, existing);
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC plan identifier already exists with different content.",
    );
  }
  insertPlan(database, candidate, recordedAt);
  const inserted = readPiRpcPlanRow(database, candidate.planId);
  if (inserted !== undefined) return projectPiRpcPlan(database, inserted);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC integration plan was not persisted.",
  );
};

type CreatePlanInput = PiRpcCommandInput & {
  readonly planId: string;
  readonly target: PiRpcIntegrationPlanTarget;
};

type CreatePlanResult = {
  readonly method: "integration.plan.pi-rpc";
  readonly plan: PiRpcIntegrationPlanRecord;
};

const createPlanResult = (
  database: DatabaseSync,
  input: CreatePlanInput,
): CreatePlanResult => ({
  method: "integration.plan.pi-rpc",
  plan: createPlan(database, planCandidate(input), input.recordedAt),
});

export const createPiRpcIntegrationPlan = (
  database: DatabaseSync,
  input: CreatePlanInput,
): PiRpcReplayResult<CreatePlanResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.plan.pi-rpc" },
    () => createPlanResult(database, input),
  );

export const readPiRpcIntegrationPlan = (
  database: DatabaseSync,
  planId: string,
): PiRpcIntegrationPlanRecord | undefined => {
  const row = readPiRpcPlanRow(
    database,
    requirePiRpcIdentifier(planId, "The Pi RPC plan identifier"),
  );
  return row === undefined ? undefined : projectPiRpcPlan(database, row);
};
