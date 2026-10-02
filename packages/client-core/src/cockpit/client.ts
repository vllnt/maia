import { type LocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { Data, Effect } from "effect";

import { nextCompactId } from "../id-generator/index.js";

/** The SDK operations the cockpit, creation and Session detail use. */
export type CockpitClient = Pick<
  LocalNodeClient,
  | "createSession"
  | "getReceipt"
  | "interruptTurn"
  | "listConnections"
  | "listContainers"
  | "listSessionEvents"
  | "listSessions"
  | "listWorkspaces"
  | "observeSessions"
  | "sendTurn"
  | "showContainer"
  | "showSession"
  | "showTurn"
  | "startSession"
  | "stopSession"
  | "waitTurns"
>;

/**
 * Every Node operation the cockpit, creation and Session detail send. Each
 * request names one of them, so a test can hold the Desktop allowlist
 * against this list.
 */
export const COCKPIT_OPERATIONS = [
  "connection.list",
  "container.list",
  "container.show",
  "session.create",
  "session.events.list",
  "session.list",
  "session.observe",
  "session.show",
  "session.start",
  "session.stop",
  "turn.interrupt",
  "turn.send",
  "turn.show",
  "turn.wait",
  "workspace.list",
] as const;

export type CockpitOperation = (typeof COCKPIT_OPERATIONS)[number];

/**
 * Why a request did not succeed. `refused` carries the Node's protocol code
 * (for example `saturated` when an account has no free Session slot);
 * `declined` means a person declined the native confirmation and nothing was
 * sent; `outcome_unknown` means a mutation may have committed and must be
 * reconciled with its original command ID.
 */
export type CockpitErrorReason =
  | "declined"
  | "denied"
  | "invalid"
  | "offline"
  | "outcome_unknown"
  | "refused"
  | "unavailable";

export class CockpitError extends Data.TaggedError("CockpitError")<{
  /** The Node's protocol error code when it refused the request. */
  readonly code?: string;
  readonly message: string;
  readonly operation: string;
  readonly reason: CockpitErrorReason;
}> {}

const REQUEST_DEADLINE = "5500 millis";

const nativeReason = (error: MaiaClientError): unknown => {
  const cause: unknown = error.cause;
  return cause !== null && typeof cause === "object"
    ? Reflect.get(cause, "reason")
    : undefined;
};

const message = (reason: CockpitErrorReason): string => {
  switch (reason) {
    case "declined":
      return "Declined in the confirmation dialog; nothing was sent.";
    case "denied":
      return "The Node denied this request.";
    case "invalid":
      return "The Node answer did not match the protocol.";
    case "offline":
      return "The Node did not answer.";
    case "outcome_unknown":
      return "The Node may have applied this change; reconcile it with the same command.";
    case "refused":
      return "The Node refused this request.";
    case "unavailable":
      return "This operation is not available on this client or Node.";
  }
};

const failure = (
  operation: string,
  reason: CockpitErrorReason,
  code?: string,
): CockpitError =>
  new CockpitError({
    ...(code === undefined ? {} : { code }),
    message: message(reason),
    operation,
    reason,
  });

const fromClientError = (
  operation: string,
  error: MaiaClientError,
): CockpitError => {
  const native = nativeReason(error);
  if (native === "confirmation_declined")
    return failure(operation, "declined", "confirmation_declined");
  if (native === "confirmation_unavailable")
    return failure(operation, "refused", "confirmation_unavailable");
  if (native === "request_denied" || native === "credential_invalid")
    return failure(operation, "denied");
  const code = error.remoteError?.code ?? error.code;
  if (code === "outcome_unknown") return failure(operation, "outcome_unknown");
  if (code === "authentication_failed" || code === "authorization_failed")
    return failure(operation, "denied", code);
  if (code === "command_not_implemented" || code === "unsupported_method")
    return failure(operation, "unavailable", code);
  if (
    code === "invalid_response" ||
    code === "correlation_mismatch" ||
    code === "invalid_request"
  )
    return failure(operation, "invalid", code);
  return error.remoteError === undefined
    ? failure(operation, "offline", code)
    : failure(operation, "refused", code);
};

export const toCockpitError = (
  operation: string,
  error: unknown,
): CockpitError => {
  if (error instanceof CockpitError) return error;
  if (error instanceof MaiaClientError)
    return fromClientError(operation, error);
  return failure(operation, "offline");
};

type RequestOptions = {
  readonly messageId: string;
  readonly signal: AbortSignal;
};

/** A read: a fresh message ID, the client deadline and bounded errors. */
export const read = <T>(
  operation: CockpitOperation,
  request: (options: RequestOptions) => Promise<T>,
): Effect.Effect<T, CockpitError> =>
  Effect.flatMap(nextCompactId("cockpit"), (messageId) =>
    Effect.tryPromise({
      catch: (error) => toCockpitError(operation, error),
      try: (signal) => request({ messageId, signal }),
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
      orElse: () => Effect.fail(failure(operation, "offline", "timed_out")),
    }),
  );

/**
 * A mutation: a timeout is `outcome_unknown`, never a failure, because the
 * Node may have committed it; callers reconcile with the same command ID.
 */
export const mutate = <T>(
  operation: CockpitOperation,
  request: (options: RequestOptions) => Promise<T>,
): Effect.Effect<T, CockpitError> =>
  read(operation, request).pipe(
    Effect.catchIf(
      (error) =>
        error.code === "timed_out" || error.code === "deadline_exceeded",
      () => Effect.fail(failure(operation, "outcome_unknown")),
    ),
  );

export const unavailable = (operation: string): CockpitError =>
  failure(operation, "unavailable");
