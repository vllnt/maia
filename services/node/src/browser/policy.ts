/**
 * What one Node's browsers may hold: open browsers (one Chromium per
 * Session), how long one may sit unused, and the resident memory of all
 * their processes together. Over the memory cap the Node closes every
 * browser; each Session opens again on its next request.
 */
export type BrowserLimits = {
  readonly actionTimeoutMilliseconds: number;
  readonly idleMilliseconds: number;
  readonly maximumContexts: number;
  readonly maximumMemoryBytes: number;
  readonly navigationTimeoutMilliseconds: number;
  readonly sampleIntervalMilliseconds: number;
};

export const DEFAULT_BROWSER_LIMITS: BrowserLimits = {
  actionTimeoutMilliseconds: 10_000,
  idleMilliseconds: 10 * 60_000,
  maximumContexts: 3,
  maximumMemoryBytes: 2 * 1024 ** 3,
  navigationTimeoutMilliseconds: 30_000,
  sampleIntervalMilliseconds: 5000,
};

/** Screenshots a Session keeps; storing one more removes its oldest. */
export const MAXIMUM_BROWSER_ARTIFACTS_PER_SESSION = 32;

/** The page viewport every context opens with. */
export const BROWSER_VIEWPORT = { height: 800, width: 1280 } as const;

/** Why the Node closed a context itself rather than at a request. */
export type BrowserClosure = "idle" | "memory" | "session_ended";
