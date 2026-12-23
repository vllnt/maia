import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

import { MaiaClientError } from "../../request/index.js";

type LocalNodeTransportErrorReason =
  | "credential_invalid"
  | "deadline_exceeded"
  | "discovery_invalid"
  | "endpoint_invalid"
  | "node_refused"
  | "outcome_unknown"
  | "profile_invalid"
  | "saturated"
  | "transport_failed";

/** The reasons that keep their own code on the public error. */
type ClassifiedReason = "deadline_exceeded" | "outcome_unknown" | "saturated";

const isClassifiedReason = (
  reason: LocalNodeTransportErrorReason,
): reason is ClassifiedReason =>
  reason === "deadline_exceeded" ||
  reason === "outcome_unknown" ||
  reason === "saturated";

/**
 * Why a discovery failed, and one sentence that names no path and no
 * credential. `discoveryFailureOf` reads it from the public error.
 */
export type NodeDiscoveryFailure = {
  /**
   * No Node can ever create the folder it writes its descriptor in: a part
   * of its path is a file. No start fixes it; the runtime root does.
   */
  readonly folderUnusable?: true;
  readonly message: string;
  readonly reason: Exclude<LocalNodeTransportErrorReason, ClassifiedReason>;
};

export class LocalNodeTransportError extends Data.TaggedError(
  "LocalNodeTransportError",
)<{
  readonly cause?: unknown;
  /** A part of the folder's path is a file, so no Node can create it. */
  readonly folderUnusable?: true;
  readonly message: string;
  /** No Node started for the profile: nothing it writes on start is there. */
  readonly nodeAbsent?: true;
  readonly reason: LocalNodeTransportErrorReason;
}> {}

export const makeTransportError = (
  reason: LocalNodeTransportErrorReason,
  message: string,
  cause?: unknown,
): LocalNodeTransportError =>
  new LocalNodeTransportError({
    ...(cause === undefined ? {} : { cause }),
    message,
    reason,
  });

export const failTransport = (
  reason: LocalNodeTransportErrorReason,
  message: string,
): Effect.Effect<never, LocalNodeTransportError> =>
  Effect.fail(makeTransportError(reason, message));

/** A refusal at the connection limit, correlated or not: the Node never ran the request. */
const isAdmissionSaturation = (error: MaiaClientError): boolean =>
  error.code === "saturated" ||
  (error.code === "remote_error" &&
    error.remoteError?.code === "saturated" &&
    error.remoteError.saturation === "admission");

/**
 * A Node that answered the status request with an error. One that rejects the
 * credential proved no identity, so the sentence names no profile's Node.
 */
const refusalFromStatusFailure = (
  error: MaiaClientError,
): LocalNodeTransportError | undefined => {
  if (error.remoteError === undefined) return undefined;
  return error.remoteError.code === "authentication_failed"
    ? makeTransportError(
        "credential_invalid",
        "The Maia Node rejected this profile's local credential.",
      )
    : makeTransportError(
        "node_refused",
        "The Maia Node for this profile refused the status request.",
      );
};

const unavailableNode = (): LocalNodeTransportError =>
  makeTransportError(
    "transport_failed",
    "The discovered Maia local node is unavailable.",
  );

export const transportErrorFromStatusFailure = (
  error: unknown,
): LocalNodeTransportError => {
  if (!(error instanceof MaiaClientError)) return unavailableNode();
  if (isAdmissionSaturation(error))
    return makeTransportError("saturated", error.message, error);
  if (error.code === "deadline_exceeded" || error.code === "outcome_unknown")
    return makeTransportError(error.code, error.message);
  return refusalFromStatusFailure(error) ?? unavailableNode();
};

const classifiedDiscoveryError = (error: unknown) =>
  error instanceof LocalNodeTransportError && isClassifiedReason(error.reason)
    ? new MaiaClientError(error.reason, error.message, { cause: error })
    : undefined;

/**
 * The public error of a failed discovery, naming the step that failed (its
 * sentence carries no path); deadline, unknown outcome and saturation keep
 * their codes.
 */
export const discoveryFailure = (error: unknown): MaiaClientError =>
  classifiedDiscoveryError(error) ??
  new MaiaClientError(
    "transport_failure",
    error instanceof LocalNodeTransportError
      ? `The Maia Node API could not be discovered: ${error.message}`
      : "The Maia Node API could not be discovered.",
    { cause: error },
  );

/** The reason and the sentence of a failed discovery; `undefined` for any other error. */
export const discoveryFailureOf = (
  error: unknown,
): NodeDiscoveryFailure | undefined => {
  const cause =
    error instanceof MaiaClientError && error.code === "transport_failure"
      ? error.cause
      : undefined;
  return cause instanceof LocalNodeTransportError &&
    !isClassifiedReason(cause.reason)
    ? {
        ...(cause.folderUnusable === true ? { folderUnusable: true } : {}),
        message: cause.message,
        reason: cause.reason,
      }
    : undefined;
};
