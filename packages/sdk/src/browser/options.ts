/** Reads the session value the sign-in kept, if any. */
type ReadSession = () => string | undefined;

/** What a host gives the browser transport. */
export type BrowserTransportOptions = {
  /** Replaces the platform `fetch`; a test passes its own. */
  readonly fetch?: typeof globalThis.fetch;
  /** Told when the Node refuses the session (HTTP 401): it expired, it ended at a sign-out, or it never existed. */
  readonly onSignedOut?: () => void;
  /** The origin that serves the page, for example `http://127.0.0.1:41000`. */
  readonly origin: string;
  /** The session value the sign-in returned, or none before a sign-in. */
  readonly session?: ReadSession;
};
