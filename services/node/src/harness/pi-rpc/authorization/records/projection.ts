import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

import type {
  PiRpcAuthorizationProjection,
  PiRpcIntegrationPlanRecord,
  PiRpcOwnerKind,
  PiRpcPermitProjection,
} from "./contract.js";
import {
  type PiRpcAuthorizationRow,
  type PiRpcManifestRow,
  type PiRpcPermitRow,
  type PiRpcPlanRow,
  readPiRpcManifestEntryRows,
  readPiRpcManifestRow,
  readPiRpcPlanRow,
} from "./database.js";
import { requirePiRpcManifest } from "./policy.js";

const requireOwnerKinds = (value: string): readonly PiRpcOwnerKind[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  if (
    Array.isArray(parsed) &&
    parsed.length === 1 &&
    parsed[0] === "pi-rpc-probe"
  )
    return ["pi-rpc-probe"];
  if (
    Array.isArray(parsed) &&
    parsed.length === 2 &&
    parsed[0] === "pi-rpc-probe" &&
    parsed[1] === "pi-rpc-session"
  )
    return ["pi-rpc-probe", "pi-rpc-session"];
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted Pi RPC owner-kind set is invalid.",
  );
};

const corruptManifest = (): never => {
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted Pi RPC artifact manifest is invalid.",
  );
};

const requireManifestEntries = (
  database: DatabaseSync,
  closureSha256: string,
) =>
  readPiRpcManifestEntryRows(database, closureSha256).map((entry) => {
    if (entry.executable !== 0 && entry.executable !== 1) corruptManifest();
    return { ...entry, executable: entry.executable === 1 };
  });

const requireManifest = (
  database: DatabaseSync,
  closureSha256: string,
): PiRpcManifestRow => {
  const manifest = readPiRpcManifestRow(database, closureSha256);
  if (manifest === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Pi RPC artifact manifest is missing.",
    );
  const entries = requireManifestEntries(database, closureSha256);
  try {
    requirePiRpcManifest({
      ...manifest,
      entries,
      packageRootIdentity: {
        device: manifest.packageRootDevice,
        inode: manifest.packageRootInode,
      },
    });
  } catch {
    corruptManifest();
  }
  return manifest;
};

const corruptPlan = (): never => {
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted Pi RPC integration plan is invalid.",
  );
};

type ArtifactIdentity = Pick<
  PiRpcPlanRow,
  | "entryDevice"
  | "entryInode"
  | "entryPath"
  | "entrySha256"
  | "entrySizeBytes"
  | "interpreterArchitecture"
  | "interpreterDevice"
  | "interpreterInode"
  | "interpreterPath"
  | "interpreterSha256"
  | "interpreterSizeBytes"
  | "interpreterVersion"
>;

const executableIdentity = (identity: ArtifactIdentity) => ({
  entryIdentity: {
    device: identity.entryDevice,
    inode: identity.entryInode,
    sizeBytes: identity.entrySizeBytes,
  },
  entryPath: identity.entryPath,
  entrySha256: identity.entrySha256,
  interpreterArchitecture: identity.interpreterArchitecture,
  interpreterIdentity: {
    device: identity.interpreterDevice,
    inode: identity.interpreterInode,
    sizeBytes: identity.interpreterSizeBytes,
  },
  interpreterPath: identity.interpreterPath,
  interpreterSha256: identity.interpreterSha256,
});

const artifactProjection = (
  manifest: PiRpcManifestRow,
  identity: ArtifactIdentity,
) => ({
  closureSha256: manifest.closureSha256,
  ...executableIdentity(identity),
  excludedBinEntryCount: manifest.excludedBinEntryCount,
  fileCount: manifest.fileCount,
  interpreterVersion: identity.interpreterVersion,
  manifestBytes: manifest.manifestBytes,
  packageManifestSha256: manifest.packageManifestSha256,
  packageName: manifest.packageName,
  packageRootIdentity: {
    device: manifest.packageRootDevice,
    inode: manifest.packageRootInode,
  },
  packageRootPath: manifest.packageRootPath,
  packageVersion: manifest.packageVersion,
  totalBytes: manifest.totalBytes,
});

const buildPlanProjection = (
  database: DatabaseSync,
  row: PiRpcPlanRow,
): PiRpcIntegrationPlanRecord => ({
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  integration: "pi-rpc",
  planBytes: row.planBytes,
  planDigest: row.planDigest,
  planId: row.planId,
  target: {
    adapter: "pi-rpc",
    adapterVersion: row.adapterVersion,
    artifact: artifactProjection(
      requireManifest(database, row.closureSha256),
      row,
    ),
    conversationPolicyRevision: row.conversationPolicyRevision,
    ownerKinds: requireOwnerKinds(row.ownerKindsJson),
    vouchPolicyRevision: row.vouchPolicyRevision,
  },
});

const requirePlanIntegrity = (
  row: PiRpcPlanRow,
  projection: PiRpcIntegrationPlanRecord,
): void => {
  if (
    Buffer.byteLength(row.planJson, "utf8") !== row.planBytes ||
    createHash("sha256").update(row.planJson).digest("hex") !== row.planDigest
  )
    corruptPlan();
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.planJson);
  } catch {
    corruptPlan();
  }
  if (
    !isDeepStrictEqual(parsed, {
      integration: projection.integration,
      target: projection.target,
    })
  )
    corruptPlan();
};

export const projectPiRpcPlan = (
  database: DatabaseSync,
  row: PiRpcPlanRow,
): PiRpcIntegrationPlanRecord => {
  const projection = buildPlanProjection(database, row);
  requirePlanIntegrity(row, projection);
  return projection;
};

const authorizationMatchesPlan = (
  authorization: PiRpcAuthorizationRow,
  plan: PiRpcPlanRow,
): boolean =>
  authorization.planDigest === plan.planDigest &&
  authorization.interpreterPath === plan.interpreterPath &&
  authorization.interpreterDevice === plan.interpreterDevice &&
  authorization.interpreterInode === plan.interpreterInode &&
  authorization.interpreterSizeBytes === plan.interpreterSizeBytes &&
  authorization.interpreterSha256 === plan.interpreterSha256 &&
  authorization.interpreterArchitecture === plan.interpreterArchitecture &&
  authorization.entryPath === plan.entryPath &&
  authorization.entryDevice === plan.entryDevice &&
  authorization.entryInode === plan.entryInode &&
  authorization.entrySizeBytes === plan.entrySizeBytes &&
  authorization.entrySha256 === plan.entrySha256 &&
  authorization.packageRootPath === plan.packageRootPath &&
  authorization.packageRootDevice === plan.packageRootDevice &&
  authorization.packageRootInode === plan.packageRootInode &&
  authorization.closureSha256 === plan.closureSha256 &&
  authorization.adapterVersion === plan.adapterVersion &&
  authorization.ownerKindsJson === plan.ownerKindsJson &&
  authorization.conversationPolicyRevision ===
    plan.conversationPolicyRevision &&
  authorization.vouchPolicyRevision === plan.vouchPolicyRevision;

const requireAuthorizationPlan = (
  database: DatabaseSync,
  row: PiRpcAuthorizationRow,
): PiRpcIntegrationPlanRecord => {
  const plan = readPiRpcPlanRow(database, row.planId);
  if (plan === undefined) return corruptPlan();
  if (!authorizationMatchesPlan(row, plan)) return corruptPlan();
  return projectPiRpcPlan(database, plan);
};

export const projectPiRpcAuthorization = (
  database: DatabaseSync,
  row: PiRpcAuthorizationRow,
): PiRpcAuthorizationProjection => {
  const plan = requireAuthorizationPlan(database, row);
  return {
    adapterVersion: row.adapterVersion,
    artifact: plan.target.artifact,
    conversationPolicyRevision: row.conversationPolicyRevision,
    ownerKinds: requireOwnerKinds(row.ownerKindsJson),
    planDigest: row.planDigest,
    planId: row.planId,
    revision: row.authorizationRevision.toString(),
    state: row.state,
    vouchPolicyRevision: row.vouchPolicyRevision,
  };
};

export const projectPiRpcPermit = (
  row: PiRpcPermitRow,
): PiRpcPermitProjection => ({
  adapterVersion: row.adapterVersion,
  authorizationRevision: row.authorizationRevision.toString(),
  closureSha256: row.closureSha256,
  conversationPolicyRevision: row.conversationPolicyRevision,
  ...(row.dispatchingAt === null ? {} : { dispatchingAt: row.dispatchingAt }),
  entrySha256: row.entrySha256,
  expiresAt: row.expiresAt,
  fenceId: row.fenceId,
  id: row.permitId,
  interpreterSha256: row.interpreterSha256,
  issuedAt: row.issuedAt,
  ownerKind: row.ownerKind,
  ...(row.processTreeId === null ? {} : { processTreeId: row.processTreeId }),
  runtimeSessionId: row.runtimeSessionId,
  scopeCommandId: row.scopeCommandId,
  ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
  state: row.state,
  ...(row.terminalAt === null ? {} : { terminalAt: row.terminalAt }),
  ...(row.terminalReason === null
    ? {}
    : { terminalReason: row.terminalReason }),
  vouchPolicyRevision: row.vouchPolicyRevision,
});
