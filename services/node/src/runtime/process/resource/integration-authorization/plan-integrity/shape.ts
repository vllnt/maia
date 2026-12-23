import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../errors/index.js";

export const PLAN_KEYS = ["integration", "target"] as const;

export const PLAN_TARGET_KEYS = [
  "adapter",
  "adapterVersion",
  "executableIdentity",
  "executablePath",
  "executableSha256",
  "ownerKinds",
  "sandboxPolicyRevision",
  "vouchPolicyRevision",
] as const;

export const PLAN_IDENTITY_KEYS = ["device", "inode", "sizeBytes"] as const;

export type JsonRecord = Record<string, unknown>;

export const asObject = (value: unknown, label: string): JsonRecord => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `${label} must be an object.`,
    );
  }
  return value as JsonRecord;
};

export const assertExactKeys = (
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

export const readString = (
  record: JsonRecord,
  key: string,
  label: string,
): string => {
  const value = record[key];
  if (typeof value !== "string") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `${label} must contain string field '${key}'.`,
    );
  }
  return value;
};

export const mapStorageFailedToCorrupt = <T>(
  run: () => T,
  label: string,
): T => {
  try {
    return run();
  } catch (error) {
    if (error instanceof NodeRuntimeError && error.code === "storage_failed") {
      throw makeNodeRuntimeError("storage_corrupt", label);
    }
    throw error;
  }
};

export const parseFilesystemIdentity = (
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
