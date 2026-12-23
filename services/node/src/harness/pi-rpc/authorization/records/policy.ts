import { createHash } from "node:crypto";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { comparePiRpcManifestRelativePaths } from "../../contract/index.js";

import type {
  PiRpcArtifactManifest,
  PiRpcCommandInput,
  PiRpcOwnerKind,
} from "./contract.js";

export const PI_RPC_PLAN_TTL_MS = 300_000;
export const PI_RPC_PERMIT_TTL_MS = 2000;
export const PI_RPC_MAX_PLAN_BYTES = 16_384;
export const PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION = 8;
export const PI_RPC_MAX_TERMINAL_PERMITS = 10_000;
export const PI_RPC_TERMINAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const identifierPattern = /^[A-Za-z0-9._:-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const revisionPattern = /^[A-Za-z0-9._:-]{1,128}$/u;

export const requirePiRpcIdentifier = (
  value: string,
  label: string,
): string => {
  if (identifierPattern.test(value)) return value;
  throw makeNodeRuntimeError("storage_failed", `${label} is invalid.`);
};

export const requirePiRpcDigest = (value: string, label: string): string => {
  if (digestPattern.test(value)) return value;
  throw makeNodeRuntimeError("storage_failed", `${label} is invalid.`);
};

export const requirePiRpcRevision = (value: string, label: string): string => {
  if (revisionPattern.test(value)) return value;
  throw makeNodeRuntimeError("storage_failed", `${label} is invalid.`);
};

export const requirePiRpcPath = (value: string, label: string): string => {
  if (
    value.length > 0 &&
    value.length <= 4096 &&
    value.startsWith("/") &&
    !value.includes("\0")
  )
    return value;
  throw makeNodeRuntimeError("storage_failed", `${label} is invalid.`);
};

export const requirePiRpcFilesystemIdentity = (
  value: number,
  label: string,
): number => {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  throw makeNodeRuntimeError("storage_failed", `${label} is invalid.`);
};

export const requirePiRpcTimestampMs = (
  value: string,
  label: string,
): number => {
  const parsed = Date.parse(value);
  if (Number.isSafeInteger(parsed) && new Date(parsed).toISOString() === value)
    return parsed;
  throw makeNodeRuntimeError("storage_failed", `${label} is invalid.`);
};

export const plusPiRpcMilliseconds = (
  value: string,
  milliseconds: number,
): string =>
  new Date(
    requirePiRpcTimestampMs(value, "The timestamp") + milliseconds,
  ).toISOString();

export const requirePiRpcCommandInput = (input: PiRpcCommandInput): void => {
  requirePiRpcIdentifier(input.commandId, "The Pi RPC command identifier");
  requirePiRpcIdentifier(input.requestDigest, "The Pi RPC request digest");
  requirePiRpcTimestampMs(input.recordedAt, "The Pi RPC command timestamp");
};

export const requirePiRpcOwnerKinds = (
  value: readonly PiRpcOwnerKind[],
): readonly PiRpcOwnerKind[] => {
  if (value.length === 1 && value[0] === "pi-rpc-probe")
    return ["pi-rpc-probe"];
  if (
    value.length === 2 &&
    value[0] === "pi-rpc-probe" &&
    value[1] === "pi-rpc-session"
  )
    return ["pi-rpc-probe", "pi-rpc-session"];
  throw makeNodeRuntimeError(
    "storage_failed",
    "The Pi RPC owner-kind set is invalid.",
  );
};

const requireManifestEntry = (
  entry: PiRpcArtifactManifest["entries"][number],
  ordinal: number,
): void => {
  const segments = entry.relativePath.split("/");
  if (
    entry.ordinal !== ordinal ||
    !Number.isSafeInteger(entry.byteCount) ||
    entry.byteCount < 0 ||
    entry.byteCount > 16_777_216 ||
    typeof entry.executable !== "boolean" ||
    entry.relativePath.length === 0 ||
    entry.relativePath.length > 4096 ||
    entry.relativePath.startsWith("/") ||
    entry.relativePath.includes("\0") ||
    entry.relativePath.includes("\\") ||
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  )
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC artifact manifest entry is invalid.",
    );
  requirePiRpcDigest(entry.sha256, "The Pi RPC artifact entry digest");
};

const requireManifestSummary = (manifest: PiRpcArtifactManifest): void => {
  if (
    manifest.fileCount !== manifest.entries.length ||
    !Number.isSafeInteger(manifest.excludedBinEntryCount) ||
    manifest.excludedBinEntryCount < 0 ||
    manifest.excludedBinEntryCount > 256 ||
    manifest.fileCount < 1 ||
    manifest.fileCount > 16_384 ||
    manifest.totalBytes < 1 ||
    manifest.totalBytes > 268_435_456 ||
    manifest.manifestBytes < 1 ||
    manifest.manifestBytes > 8_388_608 ||
    manifest.packageName.length === 0 ||
    manifest.packageName.length > 214 ||
    manifest.packageVersion.length === 0 ||
    manifest.packageVersion.length > 128
  )
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC artifact manifest summary is invalid.",
    );
};

const requireCanonicalManifestOrder = (
  entries: PiRpcArtifactManifest["entries"],
): void => {
  entries.forEach(requireManifestEntry);
  if (
    entries.some((entry, index) => {
      const previous = entries[index - 1];
      return (
        previous !== undefined &&
        comparePiRpcManifestRelativePaths(
          previous.relativePath,
          entry.relativePath,
        ) >= 0
      );
    })
  )
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC artifact manifest is not canonically ordered.",
    );
};

const canonicalManifestBytes = (
  entries: PiRpcArtifactManifest["entries"],
): Buffer =>
  Buffer.from(
    JSON.stringify(
      entries.map((entry) => ({
        byteCount: entry.byteCount,
        executable: entry.executable,
        relativePath: entry.relativePath,
        sha256: entry.sha256,
      })),
    ),
    "utf8",
  );

const requireManifestTotals = (manifest: PiRpcArtifactManifest): void => {
  const totalBytes = manifest.entries.reduce(
    (total, entry) => total + entry.byteCount,
    0,
  );
  if (totalBytes !== manifest.totalBytes)
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC artifact manifest byte total is invalid.",
    );
  const canonicalBytes = canonicalManifestBytes(manifest.entries);
  if (
    canonicalBytes.byteLength !== manifest.manifestBytes ||
    createHash("sha256").update(canonicalBytes).digest("hex") !==
      manifest.closureSha256
  )
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC artifact manifest digest is invalid.",
    );
};

export const requirePiRpcManifest = (
  manifest: PiRpcArtifactManifest,
): PiRpcArtifactManifest => {
  requirePiRpcDigest(manifest.closureSha256, "The Pi RPC closure digest");
  requirePiRpcDigest(
    manifest.packageManifestSha256,
    "The Pi RPC package manifest digest",
  );
  requirePiRpcPath(manifest.packageRootPath, "The Pi RPC package root");
  requirePiRpcFilesystemIdentity(
    manifest.packageRootIdentity.device,
    "The Pi RPC package-root device",
  );
  requirePiRpcFilesystemIdentity(
    manifest.packageRootIdentity.inode,
    "The Pi RPC package-root inode",
  );
  requireManifestSummary(manifest);
  requireCanonicalManifestOrder(manifest.entries);
  requireManifestTotals(manifest);
  return manifest;
};
