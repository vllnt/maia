import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

export const MAX_SIGNED_SQLITE_INTEGER = 9_223_372_036_854_775_807n;

const parseSignedSqliteInteger = (value: bigint | string): bigint => {
  try {
    const parsed = typeof value === "bigint" ? value : BigInt(value);
    if (parsed < 0n || parsed > MAX_SIGNED_SQLITE_INTEGER)
      throw makeNodeRuntimeError(
        "storage_corrupt",
        "The durable counter is outside SQLite's signed integer range.",
      );
    return parsed;
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The durable counter is not an exact signed SQLite integer.",
    );
  }
};

export const advanceSignedSqliteInteger = (
  value: bigint | string,
  delta = 1,
): bigint => {
  const current = parseSignedSqliteInteger(value);
  if (!Number.isSafeInteger(delta) || delta < 1)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The durable counter increment is invalid.",
    );
  const increment = BigInt(delta);
  if (current > MAX_SIGNED_SQLITE_INTEGER - increment)
    throw makeNodeRuntimeError(
      "saturated",
      "The durable counter exhausted SQLite's signed integer range.",
    );
  return current + increment;
};
