import { isDeepStrictEqual } from "node:util";

import { Effect } from "effect";

import { piRpcIntegrationRuntimePolicy } from "../../../../integration-authorization/index.js";
import type { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../../storage/database/index.js";
import type { InstalledHarnessScannerService } from "../../../installed/index.js";
import type { PiRpcAuthorizationProjection } from "../../authorization/index.js";
import type {
  PiRpcArtifactIdentity,
  ResolvedPiRpcArtifact,
} from "../../contract/index.js";

export const activeAuthorization = Effect.fn(
  "PiRpcRuntimeProbe.activeAuthorization",
)(function* (
  database: NodeDatabaseResource,
): Effect.fn.Return<
  PiRpcAuthorizationProjection | undefined,
  NodeRuntimeError
> {
  const shown = yield* database.showPiRpcIntegrationAuthorization();
  return shown?.authorization.state === "active"
    ? shown.authorization
    : undefined;
});

type SelectedPiExecutable =
  | { readonly path: string; readonly state: "selected" }
  | { readonly state: "blocked" }
  | { readonly state: "not_found" };

export const selectInstalledPiExecutable = Effect.fn(
  "PiRpcRuntimeProbe.selectInstalledPiExecutable",
)(function* (
  installedHarnesses: InstalledHarnessScannerService,
): Effect.fn.Return<SelectedPiExecutable> {
  const resolve = installedHarnesses.resolvePiForAuthorization;
  if (resolve === undefined) return { state: "not_found" };
  const executable = yield* resolve();
  if (executable.state === "not_found") return { state: "not_found" };
  if (executable.state === "blocked") return { state: "blocked" };
  return { path: executable.executable.path, state: "selected" };
});

const exactNumber = (value: bigint): number | undefined => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

const physicalIdentity = (
  identity: ResolvedPiRpcArtifact["entryPhysicalIdentity"]["realpath"]["identity"],
) => ({
  device: exactNumber(identity.device),
  inode: exactNumber(identity.inode),
  sizeBytes: exactNumber(identity.size),
});

const directoryIdentity = (
  identity: ResolvedPiRpcArtifact["packageRootPhysicalIdentity"]["realpath"]["identity"],
) => ({
  device: exactNumber(identity.device),
  inode: exactNumber(identity.inode),
});

const packageManifestSha256 = (
  artifact: ResolvedPiRpcArtifact,
): string | undefined =>
  artifact.entries.find((entry) => entry.relativePath === "package.json")
    ?.sha256;

export const projectPiRpcArtifactAuthorization = (
  artifact: ResolvedPiRpcArtifact,
) => ({
  closureSha256: artifact.closureSha256,
  entryIdentity: physicalIdentity(
    artifact.entryPhysicalIdentity.realpath.identity,
  ),
  entryPath: artifact.entryPath,
  entrySha256: artifact.entrySha256,
  excludedBinEntryCount: artifact.excludedBinEntryCount,
  fileCount: artifact.fileCount,
  interpreterArchitecture: process.arch,
  interpreterIdentity: physicalIdentity(
    artifact.interpreterPhysicalIdentity.realpath.identity,
  ),
  interpreterPath: artifact.interpreterPath,
  interpreterSha256: artifact.interpreterSha256,
  interpreterVersion: artifact.interpreterVersion,
  manifestBytes: artifact.manifestBytes,
  packageManifestSha256: packageManifestSha256(artifact),
  packageName: artifact.packageName,
  packageRootIdentity: directoryIdentity(
    artifact.packageRootPhysicalIdentity.realpath.identity,
  ),
  packageRootPath: artifact.packageRootPath,
  packageVersion: artifact.packageVersion,
  totalBytes: artifact.totalBytes,
});

export const authorizationMatchesPiRpcArtifact = (
  authorization: PiRpcAuthorizationProjection,
  artifact: ResolvedPiRpcArtifact,
): boolean =>
  authorization.adapterVersion ===
    piRpcIntegrationRuntimePolicy.adapterVersion &&
  authorization.conversationPolicyRevision ===
    piRpcIntegrationRuntimePolicy.conversationPolicyRevision &&
  authorization.vouchPolicyRevision ===
    piRpcIntegrationRuntimePolicy.vouchPolicyRevision &&
  isDeepStrictEqual(
    authorization.ownerKinds,
    piRpcIntegrationRuntimePolicy.ownerKinds,
  ) &&
  isDeepStrictEqual(
    authorization.artifact,
    projectPiRpcArtifactAuthorization(artifact),
  );

export const launchArtifactFromAuthorization = (
  authorization: PiRpcAuthorizationProjection,
): PiRpcArtifactIdentity => ({
  entryPath: authorization.artifact.entryPath,
  entrySha256: authorization.artifact.entrySha256,
  interpreterPath: authorization.artifact.interpreterPath,
  interpreterSha256: authorization.artifact.interpreterSha256,
  interpreterVersion: authorization.artifact.interpreterVersion,
  packageClosureSha256: authorization.artifact.closureSha256,
  packageName: authorization.artifact.packageName,
  packageVersion: authorization.artifact.packageVersion,
});
