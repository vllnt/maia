import { Effect } from "effect";

import { MaiaClientError, type MaiaTransport } from "../request/index.js";

import { exchange } from "./exchange.js";
import type { BrowserTransportOptions } from "./options.js";

/** The error a caller sees for a rejection: an aborted signal reads as cancellation. */
const clientError = (error: unknown, signal?: AbortSignal): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  return signal?.aborted === true
    ? new MaiaClientError(
        "cancelled",
        "The Maia Node API request was cancelled.",
        {
          cause: error,
        },
      )
    : new MaiaClientError(
        "transport_failure",
        "The Maia Node API transport failed.",
        { cause: error },
      );
};

/**
 * A transport that posts each envelope to the panel's operation path on the
 * origin that served the page, in the Node API's HTTP request format. It
 * sends the browser's own cookie (`credentials: "same-origin"`) and the
 * session value in the Node's panel session header, and never an
 * `Authorization` header. A 401 tells the host the session ended. The Promise
 * returned at the SDK's transport boundary runs one Effect program per
 * request; an aborted signal interrupts the request.
 */
export const createBrowserTransport = (
  options: BrowserTransportOptions,
): MaiaTransport => ({
  request: (envelope, requestOptions) => {
    const signal = requestOptions?.signal;
    return Effect.runPromise(
      exchange(options, envelope),
      signal === undefined ? undefined : { signal },
    ).catch((error: unknown) => {
      throw clientError(error, signal);
    });
  },
});
