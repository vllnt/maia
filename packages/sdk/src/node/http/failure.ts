import * as Data from "effect/Data";

import { MaiaClientError } from "../../request/index.js";

type NodeApiTransportErrorReason =
  | "cancelled"
  | "deadline_exceeded"
  | "invalid_response"
  | "outcome_unknown"
  | "saturated"
  | "transport_failure";

export class NodeApiTransportError extends Data.TaggedError(
  "NodeApiTransportError",
)<{
  readonly message: string;
  readonly reason: NodeApiTransportErrorReason;
}> {}

export const transportError = (
  reason: NodeApiTransportErrorReason,
  message: string,
): NodeApiTransportError => new NodeApiTransportError({ message, reason });

const CLIENT_ERROR_CODES = new Map<
  NodeApiTransportErrorReason,
  MaiaClientError["code"]
>([
  ["cancelled", "cancelled"],
  ["deadline_exceeded", "deadline_exceeded"],
  ["invalid_response", "invalid_response"],
  ["outcome_unknown", "outcome_unknown"],
  ["saturated", "saturated"],
  ["transport_failure", "transport_failure"],
]);

/** The public error for a transport failure; an aborted caller signal reports cancellation. */
export const toClientError = (
  error: unknown,
  signal?: AbortSignal,
): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  if (signal?.aborted === true) {
    return new MaiaClientError(
      "cancelled",
      "The Maia Node API request was cancelled.",
      { cause: error },
    );
  }
  if (error instanceof NodeApiTransportError) {
    const code = CLIENT_ERROR_CODES.get(error.reason) ?? "transport_failure";
    return new MaiaClientError(code, error.message, { cause: error });
  }
  return new MaiaClientError(
    "transport_failure",
    "The Maia Node API transport failed.",
    { cause: error },
  );
};

export const dispatchFailure = (dispatched: boolean): NodeApiTransportError =>
  dispatched
    ? transportError(
        "outcome_unknown",
        "The Maia Node API request outcome is unknown.",
      )
    : transportError(
        "transport_failure",
        "The Maia Node API request could not be dispatched.",
      );
