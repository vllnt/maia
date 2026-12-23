import { Cause, DateTime, Exit, type Logger, References } from "effect";

import { MAX_ARRAY_ITEMS } from "./limits.js";

export const formatTimestamp = (nanoseconds: bigint): string =>
  DateTime.formatIso(DateTime.makeUnsafe(Number(nanoseconds / 1_000_000n)));

export const formatLogSpans = (record: Logger.Options<unknown>) => {
  const now = record.date.getTime();
  return record.fiber
    .getRef(References.CurrentLogSpans)
    .slice(0, MAX_ARRAY_ITEMS)
    .map(
      ([label, startedAt]) =>
        new Map<string, unknown>([
          ["durationMs", now - startedAt],
          ["label", label],
        ]),
    );
};

/** An interruption alone, such as a graceful shutdown, is not a failure. */
export const spanOutcome = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return "success";
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};
