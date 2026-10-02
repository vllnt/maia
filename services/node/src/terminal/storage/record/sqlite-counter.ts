import { makeNodeRuntimeError } from "../../../runtime/errors.js";
import { advanceSignedSqliteInteger } from "../../../storage/journal/sqlite-integer.js";

export { MAX_SIGNED_SQLITE_INTEGER } from "../../../storage/journal/sqlite-integer.js";

export const advanceLiveTerminalSqliteInteger = advanceSignedSqliteInteger;

export const nextLiveTerminalBoundedSequence = (
  value: bigint | string,
  maximum: number,
): number => {
  if (!Number.isSafeInteger(maximum) || maximum < 1) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The durable Terminal sequence maximum is invalid.",
    );
  }
  const next = advanceLiveTerminalSqliteInteger(value);
  if (next > BigInt(maximum)) {
    throw makeNodeRuntimeError(
      "saturated",
      "The durable Terminal sequence reached its protocol maximum.",
    );
  }
  return Number(next);
};
