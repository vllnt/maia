import type { ProtocolError } from "@maiaos/protocol";

import { MaiaClientError } from "./client-error.js";

/**
 * Why a request did not succeed, for a client to act on.
 *
 * - `cancelled`: the caller cancelled before the request left.
 * - `conflict`: a stale revision or a reused command ID with other input.
 * - `declined`: a person declined the native confirmation; nothing left.
 * - `denied`: the credential, role or platform denied the request.
 * - `invalid`: the request or the answer did not match the protocol.
 * - `not_found`: the target does not exist on this Node.
 * - `offline`: the Node did not answer, or the transport was full; nothing
 *   reached it.
 * - `outcome_unknown`: a mutation may have committed; reconcile it with the
 *   same command ID, never a new one.
 * - `refused`: the Node refused the request with its protocol code.
 * - `unavailable`: this Node or client does not offer the operation.
 */
export type MaiaErrorKind =
  | "cancelled"
  | "conflict"
  | "declined"
  | "denied"
  | "invalid"
  | "not_found"
  | "offline"
  | "outcome_unknown"
  | "refused"
  | "unavailable";

/**
 * The SDK's one classified error: a tagged value a Promise caller reads and
 * an Effect program fails with, matched on `kind`.
 */
export type MaiaError = {
  readonly _tag: "MaiaError";
  /** The Node's protocol code, or the SDK's own code, when one applies. */
  readonly code?: string;
  readonly kind: MaiaErrorKind;
  /**
   * Why the request failed, as text to show. A `saturated` or
   * `protocol_incompatible` answer carries the Node's words (they name a
   * resource, numbers or versions, never a path), and an `invalid_request`
   * the SDK's own reason, naming the rule the input broke; nothing else does.
   */
  readonly message?: string;
  /** The operation that failed, when the caller named it. */
  readonly operationId?: string;
  /**
   * The headroom the Node's machine is short of, when `saturation` is `host`.
   * Match on it; the figures are in `message`, which is text to show.
   */
  readonly resource?: NonNullable<ProtocolError["resource"]>;
  /** Whether sending it again can succeed: a mutation with its same command ID. */
  readonly retryable: boolean;
  /**
   * What a `saturated` answer says is full, when the Node said: `admission`
   * frees within moments, `account` holds until a Session ends or a limit
   * resets, `host` holds until the machine frees CPU, memory or disk.
   */
  readonly saturation?: NonNullable<ProtocolError["saturation"]>;
};

const CONFLICT_CODES = new Set([
  "port_lease_conflict",
  "revision_conflict",
  "storage_conflict",
]);
const NOT_FOUND_CODES = new Set(["port_lease_not_found", "resource_not_found"]);
const DENIED_CODES = new Set([
  "authentication_failed",
  "authorization_failed",
  "role_denied",
  "session_message_cross_project",
  "terminal_program_not_admitted",
]);
const UNAVAILABLE_CODES = new Set([
  "command_not_implemented",
  "unsupported_method",
]);

type Classified = Omit<MaiaError, "_tag" | "operationId">;

const classified = (
  kind: MaiaErrorKind,
  retryable: boolean,
  code?: string,
): Classified => ({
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

const fromPlatform = (reason: unknown): Classified | undefined => {
  if (reason === "cancelled_before_dispatch")
    return classified("cancelled", true, reason);
  if (
    reason === "deadline_before_dispatch" ||
    reason === "node_connecting" ||
    reason === "node_unreachable"
  )
    return classified("offline", true, reason);
  if (reason === "confirmation_declined")
    return classified("declined", false, "confirmation_declined");
  if (reason === "confirmation_unavailable")
    return classified("refused", true, "confirmation_unavailable");
  if (reason === "request_denied" || reason === "credential_invalid")
    return classified("denied", false, reason);
  return undefined;
};

/**
 * Whether a platform reports that the request never reached the Node, so a
 * failed mutation cannot have committed: for example a person declined the
 * native confirmation, or the remote Node it addresses is still connecting
 * or unreachable. These are the native shell's reasons.
 */
export const platformStoppedBeforeDispatch = (error: MaiaClientError) =>
  fromPlatform(platformReason(error)) !== undefined;

const remoteKind = (
  remote: NonNullable<MaiaClientError["remoteError"]>,
): Classified => {
  if (remote.code === "outcome_unknown")
    return classified("outcome_unknown", true, remote.code);
  if (DENIED_CODES.has(remote.code))
    return classified("denied", false, remote.code);
  if (CONFLICT_CODES.has(remote.code))
    return classified("conflict", false, remote.code);
  if (NOT_FOUND_CODES.has(remote.code))
    return classified("not_found", false, remote.code);
  if (UNAVAILABLE_CODES.has(remote.code))
    return classified("unavailable", false, remote.code);
  return classified("refused", remote.retryable, remote.code);
};

/**
 * Node codes whose audited message is safe to show: no paths or host details.
 * `protocol_incompatible` is the update prompt and names protocol versions, nothing else.
 */
const SHOWN_MESSAGE_CODES = new Set(["protocol_incompatible", "saturated"]);

const fromRemote = (
  remote: NonNullable<MaiaClientError["remoteError"]>,
  synthetic: boolean | undefined,
): Classified => ({
  ...remoteKind(remote),
  ...(synthetic === false && SHOWN_MESSAGE_CODES.has(remote.code)
    ? { message: remote.message }
    : {}),
  ...(remote.resource === undefined ? {} : { resource: remote.resource }),
  ...(remote.saturation === undefined ? {} : { saturation: remote.saturation }),
});

/** What a failure the Node never answered means: a sent mutation may have committed. */
const unanswered = (code: string, mutation: boolean): Classified =>
  mutation
    ? classified("outcome_unknown", true, code)
    : classified("offline", true, code);

const fromClient = (error: MaiaClientError, mutation: boolean): Classified => {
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
      return {
        ...classified("invalid", false, error.code),
        message: error.message,
      };
    case "outcome_unknown":
      return classified("outcome_unknown", true, error.code);
    case "remote_error":
    case "transport_failure":
      return unanswered(error.code, mutation);
  }
};

const classify = (error: unknown, mutation: boolean): Classified => {
  if (!(error instanceof MaiaClientError))
    return unanswered("transport_failure", mutation);
  const platform = fromPlatform(platformReason(error));
  if (platform !== undefined) return platform;
  return error.remoteError === undefined
    ? fromClient(error, mutation)
    : fromRemote(error.remoteError, error.synthetic);
};

/**
 * Classifies any failure of an SDK request as a `MaiaError`. `mutation`
 * marks a request that may change Node state: an answer that never arrived
 * (a timeout, a lost connection, an unreadable response) is then
 * `outcome_unknown`, because the Node may have committed it, while the same
 * failure of a read is `offline`.
 *
 * @example
 * classifyClientError(error, { mutation: true }).kind === "outcome_unknown";
 */
export const classifyClientError = (
  error: unknown,
  options: { readonly mutation: boolean; readonly operationId?: string },
): MaiaError => ({
  _tag: "MaiaError",
  ...classify(error, options.mutation),
  ...(options.operationId === undefined
    ? {}
    : { operationId: options.operationId }),
});
