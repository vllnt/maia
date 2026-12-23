import { NODE_API_WEBSOCKET_CLOSE_CODES } from "@maiaos/protocol";

import { MaiaClientError } from "../../request/index.js";

import type { WebSocketCloseEvent } from "./options.js";

export const observationError = (
  message: string,
  cause?: unknown,
): MaiaClientError =>
  new MaiaClientError("transport_failure", message, { cause });

/**
 * A close the Node sends to refuse the subscriber, as its protocol refusal:
 * it classifies as `denied`, and a client that reattaches on a lost
 * transport stops instead of retrying (D-449).
 */
const observationRefusal = (
  code: "authentication_failed" | "authorization_failed",
  message: string,
): MaiaClientError =>
  new MaiaClientError("remote_error", message, {
    remoteError: { code, message, retryable: false },
    synthetic: true,
  });

/** The error of each close code the Node sends on purpose. */
const CLOSE_ERRORS = new Map<number, () => MaiaClientError>([
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
    () =>
      observationRefusal(
        "authentication_failed",
        "The Maia Node API observation authentication failed.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
    () =>
      new MaiaClientError(
        "invalid_response",
        "The Maia Node API observation requires a fresh snapshot.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
    () =>
      observationRefusal(
        "authorization_failed",
        "The Maia Node API observation policy was revoked.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
    () =>
      new MaiaClientError(
        "saturated",
        "The Maia Node API observation consumer was saturated.",
      ),
  ],
  [
    NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
    () => observationError("The Maia Node API observation server stopped."),
  ],
]);

export const observationCloseError = (
  close: WebSocketCloseEvent,
): MaiaClientError =>
  CLOSE_ERRORS.get(close.code ?? 0)?.() ??
  observationError(
    "The Maia Node API observation connection closed unexpectedly.",
    close,
  );
