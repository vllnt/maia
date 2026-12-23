import { Duration } from "effect";

import { RemoteInstallError } from "../../install/index.js";

/** The digest file the Node package of a release carries beside its manifest. */
export const DIGEST_FILE = "maia-web.release.digest.json";

/** The file that marks a release folder as a web release; the swap program reads it. */
export const RELEASE_FILE = "maia-web.release.json";

export const STAGING_PREFIX = ".staging-";

/** The releases folder: its owner writes it, and the web app's units read it. */
export const RELEASES_MODE = 0o755;

export const MAX_DIGEST_BYTES = 4096;

/** The longest sentence a failure keeps: the protocol's bound for a reason, so a client always reads it whole. */
const MAX_TEXT_LENGTH = 256;

/** The exit status of the swap program when another swap holds its lock. */
export const BUSY_EXIT = 75;

/** The swap program ends by itself within 120 seconds; the updater kills it 30 seconds later. */
export const SWAP_DEADLINE = Duration.seconds(150);

/** A release version a folder can carry as its one path segment. */
export const RELEASE_NAME = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/u;

/** Failed steps for one release after which the updater stops trying it. */
export const MAX_WEB_ATTEMPTS = 3;

/**
 * What one web step did. `none` means the release ships no web app, `busy`
 * that another swap is running, `current` that the release was live already.
 */
export type WebOutcome = "busy" | "current" | "failed" | "none" | "swapped";

export type WebReport = {
  readonly detail?: string;
  readonly outcome: WebOutcome;
};

export const failure = (message: string) =>
  new RemoteInstallError({ code: "blocked", message });

export const bounded = (text: string): string =>
  text
    .replaceAll(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
