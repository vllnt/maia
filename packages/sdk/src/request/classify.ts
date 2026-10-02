import { MaiaClientError } from "./client-error.js";

/**
 * Why a request did not succeed, for a client to act on.
 *
 * - `cancelled`: the caller cancelled before the request left.
 * - `declined`: a person declined the native confirmation; nothing left.
 * - `denied`: the credential, role or platform denied the request.
 * - `invalid`: the request or the answer did not match the protocol.
 * - `offline`: the Node did not answer, or the transport was full; nothing
 *   reached it.
 * - `outcome_unknown`: a mutation may have committed; reconcile it with the
 *   same command ID, never a new one.
 * - `refused`: the Node refused the request with its protocol code.
 * - `unavailable`: this Node or client does not offer the operation.
 */
export type ClientErrorKind =
  | "cancelled"
  | "declined"
  | "denied"
  | "invalid"
  | "offline"
  | "outcome_unknown"
  | "refused"
  | "unavailable";

export type ClientErrorClass = {
  /** The Node's protocol code, or the SDK's own code, when one applies. */
  readonly code?: string;
  readonly kind: ClientErrorKind;
  /** Whether sending it again can succeed: a mutation with its same command ID. */
  readonly retryable: boolean;
};

const DENIED_CODES = new Set([
  "authentication_failed",
  "authorization_failed",
  "role_denied",
]);
const UNAVAILABLE_CODES = new Set([
  "command_not_implemented",
  "unsupported_method",
]);

const classified = (
  kind: ClientErrorKind,
  retryable: boolean,
  code?: string,
): ClientErrorClass => ({
  ...(code === undefined ? {} : { code }),
  kind,
  retryable,
});

/**
 * A platform transport keeps its own reason as the cause, for example the
 * Desktop bridge's `confirmation_declined`.
 */
const platformReason = (error: MaiaClientError): unknown => {
  const cause: unknown = error.cause;
  return cause !== null && typeof cause === "object"
    ? Reflect.get(cause, "reason")
    : undefined;
};

/** The Desktop bridge's reasons for a request it stopped before dispatch. */
const UNSENT_REASONS: ReadonlySet<unknown> = new Set([
  "cancelled_before_dispatch",
  "confirmation_declined",
  "confirmation_unavailable",
  "credential_invalid",
  "deadline_before_dispatch",
  "request_denied",
]);

/**
 * Whether a platform reports that the request never reached the Node, so a
 * failed mutation cannot have committed: for example a person declined the
 * native confirmation.
 */
export const platformStoppedBeforeDispatch = (error: MaiaClientError) =>
  UNSENT_REASONS.has(platformReason(error));

const fromPlatform = (reason: unknown): ClientErrorClass | undefined => {
  if (reason === "confirmation_declined")
    return classified("declined", false, "confirmation_declined");
  if (reason === "confirmation_unavailable")
    return classified("refused", true, "confirmation_unavailable");
  if (reason === "request_denied" || reason === "credential_invalid")
    return classified("denied", false, reason);
  return undefined;
};

const fromRemote = (
  remote: NonNullable<MaiaClientError["remoteError"]>,
): ClientErrorClass => {
  if (remote.code === "outcome_unknown")
    return classified("outcome_unknown", true, remote.code);
  if (DENIED_CODES.has(remote.code))
    return classified("denied", false, remote.code);
  if (UNAVAILABLE_CODES.has(remote.code))
    return classified("unavailable", false, remote.code);
  return classified("refused", remote.retryable, remote.code);
};

/** What a failure the Node never answered means: a sent mutation may have committed. */
const unanswered = (code: string, mutation: boolean): ClientErrorClass =>
  mutation
    ? classified("outcome_unknown", true, code)
    : classified("offline", true, code);

const fromClient = (
  error: MaiaClientError,
  mutation: boolean,
): ClientErrorClass => {
  switch (error.code) {
    case "cancelled":
      return classified("cancelled", true, error.code);
    case "correlation_mismatch":
    case "invalid_response":
      return mutation
        ? classified("outcome_unknown", true, error.code)
        : classified("invalid", false, error.code);
    case "deadline_exceeded":
    case "saturated":
      return classified("offline", true, error.code);
    case "invalid_request":
      return classified("invalid", false, error.code);
    case "outcome_unknown":
      return classified("outcome_unknown", true, error.code);
    case "remote_error":
    case "transport_failure":
      return unanswered(error.code, mutation);
  }
};

/**
 * Classifies any failure of an SDK request. `mutation` marks a request that
 * may change Node state: an answer that never arrived (a timeout, a lost
 * connection, an unreadable response) is then `outcome_unknown`, because the
 * Node may have committed it, while the same failure of a read is `offline`.
 *
 * @example
 * classifyClientError(error, { mutation: true }).kind === "outcome_unknown";
 */
export const classifyClientError = (
  error: unknown,
  options: { readonly mutation: boolean },
): ClientErrorClass => {
  if (!(error instanceof MaiaClientError))
    return unanswered("transport_failure", options.mutation);
  const platform = fromPlatform(platformReason(error));
  if (platform !== undefined) return platform;
  return error.remoteError === undefined
    ? fromClient(error, options.mutation)
    : fromRemote(error.remoteError);
};
