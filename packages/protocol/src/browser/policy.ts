export const BROWSER_SCHEMA_VERSION = "maia.browser/v1";

/** Receipts of browser operations target this type, keyed by Session. */
export const BROWSER_AGGREGATE_TYPE = "browser";

/** The longest URL a navigation takes or a result reports. */
export const MAX_BROWSER_URL_LENGTH = 2048;

/** The longest page title a result reports, in characters. */
export const MAX_BROWSER_TITLE_LENGTH = 512;

/** Snapshot size in UTF-8 bytes: the default, and the bounds a caller may ask for. */
export const DEFAULT_BROWSER_SNAPSHOT_BYTES = 32_768;
export const MIN_BROWSER_SNAPSHOT_BYTES = 1024;
export const MAX_BROWSER_SNAPSHOT_BYTES = 65_536;

/** Text one `type` action enters, in UTF-8 bytes. */
export const MAX_BROWSER_TEXT_BYTES = 4096;

/** Options one `select` action picks. */
export const MAX_BROWSER_SELECT_VALUES = 16;

/** The largest PNG a screenshot returns; the Node refuses a larger capture. */
export const MAX_BROWSER_SCREENSHOT_BYTES = 2 * 1024 * 1024;

/**
 * An element reference from the last snapshot: `e12`, or `f1e12` inside a
 * frame. A reference names an element of that snapshot and no other.
 */
export const BROWSER_REF_PATTERN = /^(?:f\d{1,4})?e\d{1,7}$/u;

/** A key name as the page understands it: `Enter`, `Tab`, `a` or `Control+a`. */
export const BROWSER_KEY_PATTERN = /^[A-Za-z0-9+]{1,32}$/u;

export const BROWSER_ACTIONS = ["click", "press", "select", "type"] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];

/** The schemes a navigation may name; it refuses every other. */
export const BROWSER_URL_SCHEMES = ["http:", "https:"] as const;
const URL_SCHEMES: readonly string[] = BROWSER_URL_SCHEMES;

/**
 * What a Session's browser may reach: `public` addresses, the default,
 * or also `private` ones (loopback, private, link-local and unique-local
 * ranges), which a person allows on the Project's guard.
 */
export const BROWSER_NETWORK_SCOPES = ["public", "private"] as const;
export type BrowserNetworkScope = (typeof BROWSER_NETWORK_SCOPES)[number];

/**
 * What reads and acts on a Session's page: an `external` browser automation
 * CLI on the Node's PATH, or the Node's `built_in` driver when that CLI is
 * absent. Both reach the network through the same gate.
 */
export const BROWSER_DRIVERS = ["external", "built_in"] as const;
export type BrowserDriver = (typeof BROWSER_DRIVERS)[number];

/**
 * Typed failures a browser client can branch on: no browser on this Node,
 * the Node's context limit, a navigation the network policy refuses, no open
 * browser for the Session, a before capture of another URL or size than
 * the after one, a reference the last snapshot does not hold, an action the
 * page did not complete, a dev server that exited before it listened on its
 * port, and a browser the Node cannot run now (its memory is unmeasurable or
 * over the cap).
 */
export const BROWSER_ERROR_CODES = [
  "browser_action_failed",
  "browser_limit_reached",
  "browser_navigation_blocked",
  "browser_not_installed",
  "browser_not_open",
  "browser_pair_mismatch",
  "browser_preview_failed",
  "browser_ref_not_found",
  "browser_unavailable",
] as const;
export type BrowserErrorCode = (typeof BROWSER_ERROR_CODES)[number];

/** A URL a navigation may name: absolute, `http` or `https`, no credentials, within the length bound. */
export const isBrowserNavigableUrl = (value: string): boolean => {
  if (value.length > MAX_BROWSER_URL_LENGTH || !URL.canParse(value))
    return false;
  const url = new URL(value);
  return (
    URL_SCHEMES.includes(url.protocol) &&
    url.username === "" &&
    url.password === "" &&
    url.hostname !== ""
  );
};
