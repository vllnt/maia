import { createHash } from "node:crypto";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../errors/index.js";

import type {
  PlanRow,
  VendorIntegration,
  VendorOwnerKind,
} from "./contract.js";
import {
  isVendorIntegration,
  MAX_IDENTIFIER_BYTES,
  normalizeOwnerKinds,
  parseJson,
  parseOwnerKindsJson,
  PLAN_MAX_BYTES,
  requireBoundedIdentifier,
  requireBoundedPath,
  requireBoundedRevision,
  requireHexDigest,
} from "./policy.js";

const PLAN_KEYS = ["integration", "target"] as const;
const PLAN_TARGET_KEYS = [
  "adapter",
  "adapterVersion",
  "executableIdentity",
  "executablePath",
  "executableSha256",
  "ownerKinds",
  "sandboxPolicyRevision",
  "vouchPolicyRevision",
] as const;
const PLAN_IDENTITY_KEYS = ["device", "inode", "sizeBytes"] as const;

type JsonRecord = Record<string, unknown>;
export type CanonicalPayload = {
  readonly integration: VendorIntegration;
  readonly target: {
    readonly adapter: VendorIntegration;
    readonly adapterVersion: string;
    readonly executableIdentity: {
      readonly device: string;
      readonly inode: string;
      readonly sizeBytes: string;
    };
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly VendorOwnerKind[];
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
};

const asObject = (value: unknown, label: string): JsonRecord => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `${label} must be an object.`,
    );
  }
  return value as JsonRecord;
};

const assertExactKeys = (
  record: JsonRecord,
  expected: readonly string[],
  label: string,
): void => {
  const actual = Object.keys(record).toSorted();
  const expectedSorted = [...expected].toSorted();
  if (
    actual.length !== expectedSorted.length ||
    actual.some((key, index) => key !== expectedSorted[index])
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `${label} has an unexpected object shape.`,
    );
  }
};

const readString = (record: JsonRecord, key: string, label: string): string => {
  const value = record[key];
  if (typeof value !== "string") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `${label} must contain string field '${key}'.`,
    );
  }
  return value;
};

const mapStorageFailedToCorrupt = <T>(run: () => T, label: string): T => {
  try {
    return run();
  } catch (error) {
    if (error instanceof NodeRuntimeError && error.code === "storage_failed") {
      throw makeNodeRuntimeError("storage_corrupt", label);
    }
    throw error;
  }
};

const parsePayloadOwnerKinds = (
  value: unknown,
  integration: VendorIntegration,
): readonly VendorOwnerKind[] => {
  if (!Array.isArray(value)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted plan payload ownerKinds field must be an array.",
    );
  }
  const entries = value.map((entry) => {
    if (typeof entry !== "string") {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted plan payload ownerKinds entries must be strings.",
      );
    }
    if (Buffer.byteLength(entry, "utf8") > MAX_IDENTIFIER_BYTES) {
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted plan payload ownerKinds entry is oversized.",
      );
    }
    return entry;
  });
  return mapStorageFailedToCorrupt(
    () => normalizeOwnerKinds(entries, integration),
    "The persisted plan payload ownerKinds list is invalid.",
  );
};

const parseTargetAdapterVersion = (target: JsonRecord): string =>
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedRevision(
        readString(target, "adapterVersion", "The integration plan target"),
        "The persisted integration plan adapter version",
      ),
    "The persisted integration plan adapter version is invalid.",
  );

const parseFilesystemIdentity = (
  identity: JsonRecord,
  key: "device" | "inode" | "sizeBytes",
): string => {
  const value = readString(identity, key, "The executable identity");
  if (!/^[0-9]{1,20}$/u.test(value)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted executable identity is invalid.",
    );
  }
  return value;
};

const parseTargetExecutableIdentity = (
  target: JsonRecord,
): CanonicalPayload["target"]["executableIdentity"] => {
  const identity = asObject(
    target.executableIdentity,
    "The executable identity",
  );
  assertExactKeys(identity, PLAN_IDENTITY_KEYS, "The executable identity");
  return {
    device: parseFilesystemIdentity(identity, "device"),
    inode: parseFilesystemIdentity(identity, "inode"),
    sizeBytes: parseFilesystemIdentity(identity, "sizeBytes"),
  };
};

const parseTargetExecutablePath = (target: JsonRecord): string =>
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedPath(
        readString(target, "executablePath", "The integration plan target"),
        "The persisted integration plan executable path",
      ),
    "The persisted integration plan executable path is invalid.",
  );

const parseTargetExecutableDigest = (target: JsonRecord): string =>
  mapStorageFailedToCorrupt(
    () =>
      requireHexDigest(
        readString(target, "executableSha256", "The integration plan target"),
        "The persisted integration plan executable digest",
      ),
    "The persisted integration plan executable digest is invalid.",
  );

const parseTargetSandboxRevision = (target: JsonRecord): string =>
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedRevision(
        readString(
          target,
          "sandboxPolicyRevision",
          "The integration plan target",
        ),
        "The persisted integration plan sandbox policy revision",
      ),
    "The persisted integration plan sandbox policy revision is invalid.",
  );

const parseTargetVouchRevision = (target: JsonRecord): string =>
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedRevision(
        readString(
          target,
          "vouchPolicyRevision",
          "The integration plan target",
        ),
        "The persisted integration plan vouch policy revision",
      ),
    "The persisted integration plan vouch policy revision is invalid.",
  );

const parsePersistedTarget = (
  plan: JsonRecord,
  integration: VendorIntegration,
): CanonicalPayload["target"] => {
  const target = asObject(plan.target, "The integration plan target");
  assertExactKeys(target, PLAN_TARGET_KEYS, "The integration plan target");
  const adapter = readString(target, "adapter", "The integration plan target");
  if (adapter !== integration) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted integration plan target adapter is invalid.",
    );
  }
  return {
    adapter,
    adapterVersion: parseTargetAdapterVersion(target),
    executableIdentity: parseTargetExecutableIdentity(target),
    executablePath: parseTargetExecutablePath(target),
    executableSha256: parseTargetExecutableDigest(target),
    ownerKinds: parsePayloadOwnerKinds(target.ownerKinds, integration),
    sandboxPolicyRevision: parseTargetSandboxRevision(target),
    vouchPolicyRevision: parseTargetVouchRevision(target),
  };
};

export const parsePersistedPlanPayload = (
  planJson: string,
): CanonicalPayload => {
  const decoded = parseJson(planJson, "The integration plan payload");
  const plan = asObject(decoded, "The integration plan payload");
  assertExactKeys(plan, PLAN_KEYS, "The integration plan payload");
  const integration = readString(
    plan,
    "integration",
    "The integration plan payload",
  );
  if (!isVendorIntegration(integration)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted integration plan payload targets an unknown integration.",
    );
  }
  return { integration, target: parsePersistedTarget(plan, integration) };
};

const validatePlanIdentifier = (row: PlanRow): void => {
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedIdentifier(
        row.planId,
        "The persisted integration plan identifier",
      ),
    "The persisted integration plan identifier is invalid.",
  );
};

const validatePlanExecutableColumns = (row: PlanRow): void => {
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedPath(
        row.executablePath,
        "The persisted integration plan executable path",
      ),
    "The persisted integration plan executable path is invalid.",
  );
  mapStorageFailedToCorrupt(
    () =>
      requireHexDigest(
        row.executableSha256,
        "The persisted integration plan executable digest",
      ),
    "The persisted integration plan executable digest is invalid.",
  );
};

const validatePlanPolicyColumns = (row: PlanRow): void => {
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedRevision(
        row.adapterVersion,
        "The persisted integration plan adapter version",
      ),
    "The persisted integration plan adapter version is invalid.",
  );
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedRevision(
        row.sandboxPolicyRevision,
        "The persisted integration plan sandbox policy revision",
      ),
    "The persisted integration plan sandbox policy revision is invalid.",
  );
  mapStorageFailedToCorrupt(
    () =>
      requireBoundedRevision(
        row.vouchPolicyRevision,
        "The persisted integration plan vouch policy revision",
      ),
    "The persisted integration plan vouch policy revision is invalid.",
  );
};

const validatePlanDigestColumn = (row: PlanRow): void => {
  mapStorageFailedToCorrupt(
    () =>
      requireHexDigest(row.planDigest, "The persisted integration plan digest"),
    "The persisted integration plan digest is invalid.",
  );
};

const validatePlanColumns = (row: PlanRow): void => {
  validatePlanIdentifier(row);
  validatePlanExecutableColumns(row);
  validatePlanPolicyColumns(row);
  validatePlanDigestColumn(row);
};

const assertPlanIdentityColumns = (
  row: PlanRow,
  payload: CanonicalPayload,
): void => {
  if (
    row.integration !== payload.integration ||
    row.targetAdapter !== payload.integration ||
    row.targetCount !== 1
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted integration plan columns are invalid.",
    );
  }
};

const assertPlanColumnsMatchPayload = (
  row: PlanRow,
  payload: CanonicalPayload,
): void => {
  assertPlanIdentityColumns(row, payload);
  const ownerKinds = parseOwnerKindsJson(
    row.ownerKindsJson,
    payload.integration,
  );
  if (
    row.adapterVersion !== payload.target.adapterVersion ||
    row.executablePath !== payload.target.executablePath ||
    row.executableSha256 !== payload.target.executableSha256 ||
    row.sandboxPolicyRevision !== payload.target.sandboxPolicyRevision ||
    row.vouchPolicyRevision !== payload.target.vouchPolicyRevision ||
    JSON.stringify(ownerKinds) !== JSON.stringify(payload.target.ownerKinds)
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted integration plan duplicated columns do not match plan_json.",
    );
  }
};

const assertCanonicalPayloadConsistency = (
  row: PlanRow,
  payload: CanonicalPayload,
): void => {
  const canonicalJson = JSON.stringify(payload);
  const canonicalBytes = Buffer.byteLength(canonicalJson, "utf8");
  const canonicalDigest = createHash("sha256")
    .update(canonicalJson)
    .digest("hex");
  if (
    row.planJson !== canonicalJson ||
    row.planBytes !== canonicalBytes ||
    row.planDigest !== canonicalDigest
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted integration plan bytes or digest are inconsistent.",
    );
  }
  if (canonicalBytes <= 0 || canonicalBytes > PLAN_MAX_BYTES) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted integration plan exceeds the storage byte contract.",
    );
  }
};

export const requirePlanRowIntegrity = (row: PlanRow): PlanRow => {
  validatePlanColumns(row);
  const payload = parsePersistedPlanPayload(row.planJson);
  assertPlanColumnsMatchPayload(row, payload);
  assertCanonicalPayloadConsistency(row, payload);
  return row;
};
