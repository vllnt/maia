import { isAbsolute, normalize } from "node:path";

import { makeNodeRuntimeError } from "../../../errors.js";

import {
  CODEX_OWNER_KINDS,
  type CodexOwnerKind,
  type CommandInput,
} from "./types.js";

export const PLAN_TTL_MS = 5 * 60 * 1000;
export const PLAN_MAX_BYTES = 8 * 1024;
export const PERMIT_EXPIRY_MS = 2 * 1000;
export const MAX_UNSETTLED_PER_AUTHORIZATION = 8;
export const MAX_TERMINAL_PERMITS = 10_000;
export const TERMINAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_IDENTIFIER_BYTES = 128;
export const MAX_EXECUTABLE_PATH_BYTES = 4096;
export const MAX_REQUEST_DIGEST_BYTES = 128;
export const MAX_REVISION_BYTES = 128;

const HEX_64_PATTERN = /^[0-9a-f]{64}$/u;
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const SAFE_DIGEST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

const boundedText = (value: string, maximumBytes: number): boolean =>
  value.length > 0 && utf8Bytes(value) <= maximumBytes && !value.includes("\0");

const requireBoundedText = (
  value: string,
  label: string,
  maximumBytes: number,
): string => {
  if (!boundedText(value, maximumBytes)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} must be non-empty UTF-8 text <= ${String(maximumBytes)} bytes.`,
    );
  }
  return value;
};

export const requireBoundedIdentifier = (
  value: string,
  label: string,
): string => {
  requireBoundedText(value, label, MAX_IDENTIFIER_BYTES);
  if (!SAFE_IDENTIFIER_PATTERN.test(value)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} has invalid characters.`,
    );
  }
  return value;
};

export const requireBoundedPath = (value: string, label: string): string =>
  requireCanonicalAbsolutePath(
    requireBoundedText(value, label, MAX_EXECUTABLE_PATH_BYTES),
    label,
  );

const requireCanonicalAbsolutePath = (value: string, label: string): string => {
  if (!isAbsolute(value) || !value.startsWith("/")) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} must be an absolute canonical path.`,
    );
  }
  if (normalize(value) !== value) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} must be normalized without dot segments.`,
    );
  }
  return value;
};

export const requireBoundedRevision = (
  value: string,
  label: string,
): string => {
  requireBoundedText(value, label, MAX_REVISION_BYTES);
  if (!SAFE_IDENTIFIER_PATTERN.test(value)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} has invalid characters.`,
    );
  }
  return value;
};

export const requireBoundedRequestDigest = (value: string): string => {
  requireBoundedText(
    value,
    "The integration command request digest",
    MAX_REQUEST_DIGEST_BYTES,
  );
  if (!SAFE_DIGEST_PATTERN.test(value)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The integration command request digest has invalid characters.",
    );
  }
  return value;
};

export const requireHexDigest = (value: string, label: string): string => {
  if (!HEX_64_PATTERN.test(value)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `${label} must be a lowercase SHA-256 hex digest.`,
    );
  }
  return value;
};

export const parseJson = (value: string, label: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `${label} is not valid JSON.`,
    );
  }
};

export const normalizeOwnerKinds = (
  ownerKinds: readonly string[],
): readonly CodexOwnerKind[] =>
  normalizeOwnerKindsWithCode(ownerKinds, "storage_failed");

const normalizeOwnerKindsWithCode = (
  ownerKinds: readonly string[],
  code: "storage_corrupt" | "storage_failed",
): readonly CodexOwnerKind[] => {
  const normalized = [...new Set(ownerKinds)].sort();
  if (normalized.length !== ownerKinds.length) {
    throw makeNodeRuntimeError(
      code,
      "The Codex target owner-kind allowlist contains duplicates.",
    );
  }
  if (
    normalized.length === 0 ||
    normalized.length > CODEX_OWNER_KINDS.length ||
    normalized.some(
      (entry) => !CODEX_OWNER_KINDS.includes(entry as CodexOwnerKind),
    )
  ) {
    throw makeNodeRuntimeError(
      code,
      "The Codex target owner-kind allowlist is invalid.",
    );
  }
  return normalized as readonly CodexOwnerKind[];
};

const parseOwnerKindsArray = (value: unknown): readonly string[] => {
  if (!Array.isArray(value)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The owner kinds JSON must decode to an array.",
    );
  }
  return value.map((entry) => {
    if (typeof entry !== "string") {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The owner kinds JSON array must contain strings only.",
      );
    }
    if (!boundedText(entry, MAX_IDENTIFIER_BYTES)) {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The owner kinds JSON contains an invalid entry.",
      );
    }
    return entry;
  });
};

export const parseOwnerKindsJson = (value: string): readonly CodexOwnerKind[] =>
  normalizeOwnerKindsWithCode(
    parseOwnerKindsArray(parseJson(value, "The owner kinds JSON")),
    "storage_corrupt",
  );

export const requireCommandInput = (input: CommandInput): void => {
  requireBoundedIdentifier(
    input.commandId,
    "The integration command identifier",
  );
  requireBoundedRequestDigest(input.requestDigest);
  parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration command timestamp",
  );
};

// recordedAt values are node-clock timestamps captured by the private node
// application service boundary. This storage layer treats them as trusted node
// clock input and rejects any backward lifecycle transitions.
export const parseNodeClockRecordedAtMs = (
  value: string,
  label: string,
): number => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw makeNodeRuntimeError("storage_failed", `${label} must be ISO-8601.`);
  }
  return Math.trunc(parsed);
};

export const plusMilliseconds = (value: string, deltaMs: number): string =>
  new Date(
    parseNodeClockRecordedAtMs(value, "The recorded timestamp") + deltaMs,
  ).toISOString();

export const requireMonotonicTimestamp = (
  recordedAtMs: number,
  minimumMs: number,
  label: string,
): void => {
  if (recordedAtMs < minimumMs) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `${label} cannot move backward in time.`,
      true,
    );
  }
};

export const parseAuthorizationRevision = (value: string): number => {
  if (!/^[1-9][0-9]*$/u.test(value)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The authorization revision is invalid.",
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The authorization revision is invalid.",
    );
  }
  return parsed;
};

export const integrationAuthorizationStoragePolicy = {
  maxExecutablePathBytes: MAX_EXECUTABLE_PATH_BYTES,
  maxIdentifierBytes: MAX_IDENTIFIER_BYTES,
  maxPlanBytes: PLAN_MAX_BYTES,
  maxRequestDigestBytes: MAX_REQUEST_DIGEST_BYTES,
  maxRevisionBytes: MAX_REVISION_BYTES,
  maxTerminalPermits: MAX_TERMINAL_PERMITS,
  maxUnsettledPermitsPerAuthorization: MAX_UNSETTLED_PER_AUTHORIZATION,
  permitExpiryMs: PERMIT_EXPIRY_MS,
  planTtlMs: PLAN_TTL_MS,
  terminalRetentionMs: TERMINAL_RETENTION_MS,
} as const;
