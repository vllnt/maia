import { Effect } from "effect";

import type { RemoteCommand } from "../command/index.js";
import { keyValues } from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import { runStep } from "./steps.js";

/** A restart waits when less than a tenth of the memory is available. */
export const MIN_MEMORY_AVAILABLE_RATIO = 0.1;
/** A restart waits when the 1-minute load is above two runnable tasks per CPU. */
export const MAX_LOAD_PER_CPU = 2;

/** Prints the numbers the check reads; a file the host lacks prints nothing. */
const RESOURCE_SCRIPT = [
  `awk '/^MemAvailable:/ { print "mem_available_kib=" $2 } /^MemTotal:/ { print "mem_total_kib=" $2 }' /proc/meminfo 2>/dev/null`,
  `awk '{ print "load_1m=" $1 }' /proc/loadavg 2>/dev/null`,
  `echo "cpus=$(getconf _NPROCESSORS_ONLN 2>/dev/null)"`,
  "true",
].join("\n");

/** A reported number; zero is a real measurement, a missing or unreadable value is not. */
const numberOf = (value: string | undefined): number | undefined => {
  const parsed =
    value === undefined || value === "" ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

/**
 * What is short on the host, or nothing. The check skips a value the host did not
 * report, so it never holds an update back: a host without these
 * files is not a Linux host the install supports anyway.
 */
export const resourceShortage = (stdout: string): string | undefined => {
  const values = keyValues(stdout);
  const available = numberOf(values.get("mem_available_kib"));
  const total = numberOf(values.get("mem_total_kib"));
  const load = numberOf(values.get("load_1m"));
  const cpus = numberOf(values.get("cpus"));
  if (
    available !== undefined &&
    total !== undefined &&
    total > 0 &&
    available / total < MIN_MEMORY_AVAILABLE_RATIO
  ) {
    return `only ${String(Math.round((available / total) * 100))}% of the memory is available`;
  }
  if (
    load !== undefined &&
    cpus !== undefined &&
    cpus > 0 &&
    load / cpus > MAX_LOAD_PER_CPU
  ) {
    return `the load is ${String(load)} on ${String(cpus)} CPUs`;
  }
  return undefined;
};

/**
 * Defers the update, before any hold or restart, while the host is short of
 * memory or busy. The failure is `busy`: it places no hold and touches no Session, and the updater
 * tries again on its next run.
 */
export const assertResources: Effect.Effect<
  void,
  RemoteInstallError,
  RemoteCommand
> = runStep("Resources", RESOURCE_SCRIPT).pipe(
  Effect.map((result) => resourceShortage(result.stdout)),
  Effect.flatMap((shortage) =>
    shortage === undefined
      ? Effect.void
      : Effect.fail(
          new RemoteInstallError({
            code: "busy",
            message: `The update waits: ${shortage}.`,
            remedy:
              "No hold was placed and no Session was touched; the updater tries again on its next run.",
          }),
        ),
  ),
);
