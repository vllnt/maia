import { isAbsolute, normalize } from "node:path";

import { makeNodeRuntimeError } from "../../../errors/index.js";

import {
  type CommandInput,
  type OwnerKindOf,
  VENDOR_INTEGRATIONS,
  type VendorIntegration,
  vendorIntegrationDescriptor,
} from "./contract.js";

export const PLAN_TTL_MS = 5 * 60 * 1000;
export const PLAN_MAX_BYTES = 8 * 1024;
/**
 * How long a dispatched permit may wait for its process to reach START.
 * Hashing the vouched executable for eight parallel launches on a loaded
 * host takes seconds; a late start fails that one launch.
 */
export const PERMIT_EXPIRY_MS = 15 * 1000;
/**
 * The unsettled permits one authorization holds, per owner kind. A Session's
 * permit stays unsettled for the life of its process tree, idle or at work; a
 * probe's for the one read that launched it. Each kind has its own bound, so
 * running Sessions never take the permits a read needs (D-372).
 */
export const MAX_UNSETTLED_PER_OWNER_KIND = 8;
/** An authorization allowlists at most two owner kinds: a Session's and a probe's. */
export const MAX_UNSETTLED_PER_AUTHORIZATION = 2 * MAX_UNSETTLED_PER_OWNER_KIND;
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

export const isVendorIntegration = (
  value: string,
): value is VendorIntegration =>
  VENDOR_INTEGRATIONS.some((descriptor) => descriptor.integration === value);

export const requireVendorIntegration = (
  value: string,
  code: "storage_corrupt" | "storage_failed",
): VendorIntegration => {
  if (isVendorIntegration(value)) return value;
  throw makeNodeRuntimeError(
    code,
    "The integration authorization targets an unknown integration.",
  );
};

export const integrationLabel = (integration: VendorIntegration): string =>
  vendorIntegrationDescriptor(integration).label;

export const normalizeOwnerKinds = <TIntegration extends VendorIntegration>(
  ownerKinds: readonly string[],
  integration: TIntegration,
): readonly OwnerKindOf<TIntegration>[] =>
  normalizeOwnerKindsWithCode(ownerKinds, {
    code: "storage_failed",
    integration,
  });

const isAllowlistedOwnerKind = <TIntegration extends VendorIntegration>(
  entry: string,
  allowlist: readonly string[],
): entry is OwnerKindOf<TIntegration> => allowlist.includes(entry);

const allowlistedOwnerKinds = <TIntegration extends VendorIntegration>(
  normalized: readonly string[],
  integration: TIntegration,
): readonly OwnerKindOf<TIntegration>[] | undefined => {
  const allowlist: readonly string[] =
    vendorIntegrationDescriptor(integration).ownerKinds;
  const accepted = normalized.filter((entry) =>
    isAllowlistedOwnerKind<TIntegration>(entry, allowlist),
  );
  return accepted.length > 0 &&
    accepted.length === normalized.length &&
    accepted.length <= allowlist.length
    ? accepted
    : undefined;
};

const normalizeOwnerKindsWithCode = <TIntegration extends VendorIntegration>(
  ownerKinds: readonly string[],
  context: {
    readonly code: "storage_corrupt" | "storage_failed";
    readonly integration: TIntegration;
  },
): readonly OwnerKindOf<TIntegration>[] => {
  const label = integrationLabel(context.integration);
  const normalized = [...new Set(ownerKinds)].sort();
  if (normalized.length !== ownerKinds.length) {
    throw makeNodeRuntimeError(
      context.code,
      `The ${label} target owner-kind allowlist contains duplicates.`,
    );
  }
  const accepted = allowlistedOwnerKinds(normalized, context.integration);
  if (accepted === undefined) {
    throw makeNodeRuntimeError(
      context.code,
      `The ${label} target owner-kind allowlist is invalid.`,
    );
  }
  return accepted;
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

export const parseOwnerKindsJson = <TIntegration extends VendorIntegration>(
  value: string,
  integration: TIntegration,
): readonly OwnerKindOf<TIntegration>[] =>
  normalizeOwnerKindsWithCode(
    parseOwnerKindsArray(parseJson(value, "The owner kinds JSON")),
    { code: "storage_corrupt", integration },
  );

/**
 * The latest time a command may carry, 9999-12-31T23:59:59.999Z: SQLite's
 * date functions, which migration v158 reads stored times with, read no
 * later year.
 */
export const LATEST_COMMAND_TIME_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** Checks a command's input and answers its time in milliseconds. */
export const requireCommandInput = (input: CommandInput): number => {
  requireBoundedIdentifier(
    input.commandId,
    "The integration command identifier",
  );
  requireBoundedRequestDigest(input.requestDigest);
  const recordedAtMs = parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration command timestamp",
  );
  if (recordedAtMs > LATEST_COMMAND_TIME_MS) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The integration command timestamp must be no later than 9999-12-31T23:59:59.999Z.",
    );
  }
  return recordedAtMs;
};

// recordedAt values are node-clock timestamps captured by the private node
// application service boundary. This storage layer treats them as trusted node
// clock input; replay-store.ts holds the rule for a clock that steps back.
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
  maxUnsettledPermitsPerOwnerKind: MAX_UNSETTLED_PER_OWNER_KIND,
  permitExpiryMs: PERMIT_EXPIRY_MS,
  planTtlMs: PLAN_TTL_MS,
  terminalRetentionMs: TERMINAL_RETENTION_MS,
} as const;
