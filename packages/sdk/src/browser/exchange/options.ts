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

/** The part of a platform WebSocket the stream relay uses. */
export type BrowserWebSocket = {
  readonly addEventListener: (
    type: "close" | "error" | "message" | "open",
    listener: (event: { readonly data?: unknown }) => void,
  ) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly send: (data: string) => void;
};

/** What a host gives the browser stream relay: the transport's options and the socket it opens. */
export type BrowserStreamOptions = BrowserTransportOptions & {
  /** Replaces the platform `WebSocket`; a test passes its own. */
  readonly webSocket?: (
    url: string,
    protocols: readonly string[],
  ) => BrowserWebSocket;
};
