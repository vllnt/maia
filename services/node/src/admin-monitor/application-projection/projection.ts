import type { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

export const ADMIN_MONITOR_SCHEMA_VERSION = "maia.admin-monitor/v1";
export const ADMIN_MONITOR_MAX_REQUEST_BYTES = 4 * 1024;
export const ADMIN_MONITOR_MAX_RESPONSE_BYTES = 256 * 1024;

export type AdminMonitorSnapshotRequest = Record<string, never>;

export type AdminMonitorSnapshotReader = (
  request: AdminMonitorSnapshotRequest,
) => Effect.Effect<unknown, NodeRuntimeError>;

const parseJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The admin monitor snapshot request is not valid JSON.",
    );
  }
};

export const decodeAdminMonitorSnapshotRequest = (
  bytes: Uint8Array,
): AdminMonitorSnapshotRequest => {
  if (bytes.byteLength > ADMIN_MONITOR_MAX_REQUEST_BYTES) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The admin monitor snapshot request exceeds its byte limit.",
    );
  }

  const value = parseJson(bytes);
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length > 0
  ) {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The admin monitor snapshot request must be an empty object.",
    );
  }

  return {};
};

const serializeSnapshot = (projection: unknown, observedAt: string): string => {
  try {
    const encoded = JSON.stringify({
      observedAt,
      projection,
      schemaVersion: ADMIN_MONITOR_SCHEMA_VERSION,
    });
    if (encoded !== undefined) return encoded;
  } catch {
    // The single owned error below intentionally covers every JSON failure.
  }
  throw makeNodeRuntimeError(
    "internal_error",
    "The admin monitor snapshot is not JSON serializable.",
  );
};

export const encodeAdminMonitorSnapshot = (
  projection: unknown,
  observedAt = new Date().toISOString(),
): string => {
  const encoded = serializeSnapshot(projection, observedAt);
  if (Buffer.byteLength(encoded, "utf8") > ADMIN_MONITOR_MAX_RESPONSE_BYTES) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The admin monitor snapshot exceeds its byte limit.",
    );
  }
  return encoded;
};
