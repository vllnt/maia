import { readFileSync } from "node:fs";
import process from "node:process";

/**
 * The fast gate (`pnpm check:changed`) refuses to start on a host with less
 * available memory than a floor. A gate that starts on a loaded shared host
 * can take the host down; the refusal names the number instead.
 *
 * The floor defaults to 8 GB (1 GB = 2^30 bytes). `MAIA_GATE_MIN_AVAILABLE_GB`
 * sets another floor, and `0` turns the refusal off and skips the reading.
 * On Linux the reading is `MemAvailable` from `/proc/meminfo`, the memory the
 * kernel says a new program can use without swapping. Elsewhere the reading
 * comes from `process.availableMemory()`, Node's closest one: the operating
 * system's free memory within any limit on the process. macOS counts free
 * pages alone there, so the reading runs low; lower the floor on a Mac. A
 * missing reading fails closed: the gate refuses and says so.
 */

const bytesPerGigabyte = 1024 ** 3;
const floorVariable = "MAIA_GATE_MIN_AVAILABLE_GB";
const defaultFloorGigabytes = 8;
const override = `set ${floorVariable}=0 to override`;

/** @param {Readonly<NodeJS.ProcessEnv>} environment */
const floorGigabytes = (environment) => {
  const value = environment[floorVariable]?.trim();
  if (value === undefined || value === "") return defaultFloorGigabytes;
  if (!/^\d+(?:\.\d+)?$/u.test(value)) {
    throw new Error(
      `${floorVariable} must be a number of GB, 0 or more; got "${value}".`,
    );
  }
  return Number(value);
};

/** `MemAvailable` in bytes, or undefined when the text has none. @param {string} meminfo */
export const parseMemAvailable = (meminfo) => {
  const kilobytes = /^MemAvailable:\s+(\d+) kB$/mu.exec(meminfo)?.[1];
  return kilobytes === undefined ? undefined : Number(kilobytes) * 1024;
};

/** The host's available memory in bytes, or undefined when the host gives no reading. */
export const readAvailableBytes = () => {
  if (process.platform !== "linux") {
    const bytes = process.availableMemory();
    return Number.isFinite(bytes) ? bytes : undefined;
  }
  try {
    return parseMemAvailable(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    return;
  }
};

/** Rounded down, so a reading under the floor never prints as the floor. @param {number} bytes */
const describeGigabytes = (bytes) =>
  (Math.floor((bytes / bytesPerGigabyte) * 10) / 10).toFixed(1);

/**
 * Throws when the host has less available memory than the floor or gives no
 * reading. A floor of 0 skips the reading.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; read?: () => number | undefined }>} input
 */
export const assertMemoryFloor = ({
  environment,
  read = readAvailableBytes,
}) => {
  const floor = floorGigabytes(environment);
  if (floor === 0) return;
  const available = read();
  if (available === undefined) {
    throw new Error(
      `The gate cannot read this host's available memory, so it cannot confirm the ${String(floor)} GB it needs; ${override}.`,
    );
  }
  if (available < floor * bytesPerGigabyte) {
    throw new Error(
      `${describeGigabytes(available)} GB available, the gate needs ${String(floor)} GB; ${override}.`,
    );
  }
};
