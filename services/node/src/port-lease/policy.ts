import { MAX_PORT_LEASE_PORT, MIN_PORT_LEASE_PORT } from "@maiaos/protocol";

export type PortLeaseRange = {
  readonly end: number;
  readonly start: number;
};

/** Read once at Node start, as `<start>-<end>`, for example `41000-41999`. */
export const PORT_LEASE_RANGE_VARIABLE = "MAIA_PORT_RANGE";

/**
 * Above common development ports (3000, 5173, 8080, 9000) and below the
 * macOS and Windows ephemeral range. Linux hands out ephemeral ports from
 * 32768 by default; the bind probe skips any it finds in use.
 */
export const DEFAULT_PORT_LEASE_RANGE: PortLeaseRange = {
  end: 41_999,
  start: 41_000,
};

export const portLeasePolicy = {
  /** Bounds the probes one grant runs when ports in the range are busy. */
  maximumProbesPerAcquire: 256,
  maximumRangeSize: 4096,
  reconcileIntervalMilliseconds: 30_000,
  ttlMilliseconds: 15 * 60 * 1000,
} as const;

/**
 * Ports from 1024 up that browsers refuse to fetch (the Fetch standard's
 * "bad ports"); a dev server there would be unreachable from a browser.
 */
export const BROWSER_BLOCKED_PORTS: ReadonlySet<number> = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666,
  6667, 6668, 6669, 6679, 6697, 10_080,
]);

const rangePattern = /^(\d{4,5})-(\d{4,5})$/u;

/** The configured range, the default when unset, or undefined when invalid. */
export const parsePortLeaseRange = (
  value?: string,
): PortLeaseRange | undefined => {
  if (value === undefined || value.trim() === "")
    return DEFAULT_PORT_LEASE_RANGE;
  const match = rangePattern.exec(value.trim());
  if (match === null) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start >= MIN_PORT_LEASE_PORT &&
    end <= MAX_PORT_LEASE_PORT &&
    start <= end &&
    end - start < portLeasePolicy.maximumRangeSize
    ? { end, start }
    : undefined;
};
