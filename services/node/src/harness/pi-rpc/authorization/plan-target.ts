import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import type { PiRpcIntegrationPlanTarget } from "./records/index.js";
import {
  requirePiRpcDigest,
  requirePiRpcFilesystemIdentity,
  requirePiRpcManifest,
  requirePiRpcOwnerKinds,
  requirePiRpcPath,
  requirePiRpcRevision,
} from "./records/index.js";

export type ValidatedTarget = PiRpcIntegrationPlanTarget;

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

export const validateTarget = (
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

export const canonicalPlanPayload = (target: ValidatedTarget) => ({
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
