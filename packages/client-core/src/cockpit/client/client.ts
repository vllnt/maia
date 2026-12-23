import {
  classifyClientError,
  type LocalNodeClient,
  MaiaClientError,
  type MaiaErrorKind,
} from "@maiaos/sdk";
import { Clock, Context, Data, Duration, Effect } from "effect";

import { nextCompactId } from "../../id-generator/index.js";

/**
 * The SDK operations the cockpit, creation, Session detail and onboarding
 * use, by name, so a client that adapts another can build each one.
 */
export const COCKPIT_CLIENT_METHODS = [
  "archiveSession",
  "confirmSessionAdopt",
  "createSession",
  "detectConnections",
  "diffSession",
  "getReceipt",
  "interruptTurn",
  "listConnections",
  "listContainerIndex",
  "listDiscoveredSessions",
  "listRemoteNodes",
  "listSessionEvents",
  "listSessions",
  "listWorkspaces",
  "observeSessions",
  "previewSessionAdopt",
  "registerProject",
  "respondToApproval",
  "resumeSession",
  "sendTurn",
  "showApproval",
  "showSession",
  "showTurn",
  "startSession",
  "stopSession",
  "waitTurns",
] as const satisfies readonly (keyof LocalNodeClient)[];

export type CockpitClient = Pick<
  LocalNodeClient,
  (typeof COCKPIT_CLIENT_METHODS)[number]
>;

/**
 * Every Node operation the cockpit, creation, Session detail and onboarding
 * send. Each request names one of them, so a test can hold the Desktop
 * allowlist against this list.
 */
export const COCKPIT_OPERATIONS = [
  "approval.respond",
  "approval.show",
  "connection.detect",
  "connection.list",
  "container.index.list",
  "discovery.sessions.list",
  "node.remote.list",
  "project.register",
  "session.adopt.confirm",
  "session.adopt.preview",
  "session.archive",
  "session.create",
  "session.diff",
  "session.events.list",
  "session.list",
  "session.observe",
  "session.resume",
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
 * sent; `sheet_busy` means another native confirmation was open or none was
 * available, so the Node got nothing and the same request may run again;
 * `outcome_unknown` means a mutation may have committed and must be
 * reconciled with its original command ID.
 */
export type CockpitErrorReason =
  | "declined"
  | "denied"
  | "invalid"
  | "offline"
  | "outcome_unknown"
  | "refused"
  | "sheet_busy"
  | "unavailable";

export class CockpitError extends Data.TaggedError("CockpitError")<{
  /** The Node's protocol error code when it refused the request. */
  readonly code?: string;
  /**
   * The Node's own explanation of a refusal, which often names the fix, or
   * why a remote Node is unreachable, such as the last line ssh printed.
   */
  readonly detail?: string;
  readonly message: string;
  readonly operation: string;
  readonly reason: CockpitErrorReason;
}> {}

/** How long the client waits for an ordinary request. */
export const REQUEST_DEADLINE_MILLISECONDS = 5500;
/**
 * How long the client waits for a request behind the native confirmation:
 * the sheet declines itself after two minutes (the Desktop's
 * `CONFIRMATION_WINDOW_SECONDS`), then the Node deadline starts. A test
 * holds this above the two together.
 */
export const CONFIRMATION_DEADLINE_MILLISECONDS = 150_000;

/**
 * The Desktop bridge's code for a request it refused to send, such as an
 * approval answer whose request it no longer remembers, or one to a remote
 * Node whose registration changed.
 */
export const PLATFORM_DENIED = "request_denied";

const nativeField = (error: MaiaClientError, field: string): unknown => {
  const cause: unknown = error.cause;
  return cause !== null && typeof cause === "object"
    ? Reflect.get(cause, field)
    : undefined;
};

const nativeReason = (error: MaiaClientError): unknown =>
  nativeField(error, "reason");

const MAX_DETAIL_LENGTH = 240;

/** The native bridge's bounded reason text, never an envelope or credential. */
const nativeDetail = (error: MaiaClientError): string | undefined => {
  const detail = nativeField(error, "detail");
  return typeof detail === "string" && detail !== ""
    ? detail.slice(0, MAX_DETAIL_LENGTH)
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
    case "sheet_busy":
      return "Another confirmation is open or none is available; nothing was sent. Try again.";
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
    message:
      code === PLATFORM_DENIED
        ? "The Desktop bridge refused this request; nothing was applied."
        : message(reason),
    operation,
    reason,
  });

/** A Node refusal keeps the Node's own explanation. */
const refusedBy = (operation: string, error: MaiaClientError): CockpitError =>
  new CockpitError({
    ...(error.remoteError === undefined
      ? {}
      : { code: error.remoteError.code, detail: error.remoteError.message }),
    message: message("refused"),
    operation,
    reason: "refused",
  });

/** A remote Node whose bridge is opening or failed, with ssh's reason. */
const remoteFailure = (
  operation: string,
  code: string,
  error: MaiaClientError,
): CockpitError => {
  const detail = nativeDetail(error);
  return new CockpitError({
    code,
    ...(detail === undefined ? {} : { detail }),
    message: message("offline"),
    operation,
    reason: "offline",
  });
};

/** The SDK's classification in the cockpit's words. */
const reasonFor = (kind: MaiaErrorKind): CockpitErrorReason => {
  if (kind === "cancelled") return "offline";
  return kind === "conflict" || kind === "not_found" ? "refused" : kind;
};

/**
 * Classifies a failure with the SDK. A mutation the Node never answered is
 * `outcome_unknown`, because it may have committed.
 */
export const toCockpitError = (
  operation: string,
  error: unknown,
  mutation = false,
): CockpitError => {
  if (error instanceof CockpitError) return error;
  // A remote Node's bridge reports an opening or failed bridge before the
  // request left, with ssh's reason; the SDK has no word for that.
  if (error instanceof MaiaClientError) {
    const native = nativeReason(error);
    if (native === "node_connecting" || native === "node_unreachable")
      return remoteFailure(operation, native, error);
  }
  const { code, kind } = classifyClientError(error, { mutation });
  if (code === "confirmation_unavailable")
    return failure(operation, "sheet_busy", code);
  const reason = reasonFor(kind);
  return reason === "refused" &&
    error instanceof MaiaClientError &&
    error.remoteError !== undefined
    ? refusedBy(operation, error)
    : failure(operation, reason, code);
};

type RequestOptions = {
  /** When the client stops waiting, on `Clock.monotonicTimeNanos`. */
  readonly deadlineAt: bigint;
  readonly messageId: string;
  readonly signal: AbortSignal;
};

type SendPolicy = {
  readonly deadline: Duration.Input;
  readonly mutation: boolean;
};

/**
 * Admits a read before its deadline starts, so a wait for a permit never
 * counts against the deadline. It never admits a mutation. The default admits
 * every read at once, as the Desktop does; a client that must bound reads in
 * flight provides one, such as a `Semaphore`'s `withPermits(1)`.
 */
export type ReadAdmissionService = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
) => Effect.Effect<TValue, TError>;

const admitAtOnce: ReadAdmissionService = (effect) => effect;

export class ReadAdmission extends Context.Reference<ReadAdmissionService>(
  "@maiaos/client-core/ReadAdmission",
  { defaultValue: () => admitAtOnce },
) {}

const send = <T>(
  operation: CockpitOperation,
  request: (options: RequestOptions) => Promise<T>,
  { deadline, mutation }: SendPolicy,
): Effect.Effect<T, CockpitError> => {
  // One monotonic read sets the cutoff, then the timeout starts: the cutoff is
  // never later than the timeout, and a wall clock that steps back moves neither.
  const attempt = Effect.flatMap(Clock.monotonicTimeNanos, (now) =>
    Effect.flatMap(nextCompactId("cockpit"), (messageId) =>
      Effect.tryPromise({
        catch: (error) => toCockpitError(operation, error, mutation),
        try: (signal) =>
          request({
            deadlineAt: now + Duration.toNanosUnsafe(deadline),
            messageId,
            signal,
          }),
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: deadline,
        orElse: () => Effect.fail(failure(operation, "offline", "timed_out")),
      }),
    ),
  );
  return mutation
    ? attempt
    : Effect.flatMap(Effect.service(ReadAdmission), (admit) => admit(attempt));
};

/** A read: a fresh message ID, the client deadline and bounded errors. */
export const read = <T>(
  operation: CockpitOperation,
  request: (options: RequestOptions) => Promise<T>,
): Effect.Effect<T, CockpitError> =>
  send(operation, request, {
    deadline: REQUEST_DEADLINE_MILLISECONDS,
    mutation: false,
  });

const unknownOnTimeout = <T>(
  operation: CockpitOperation,
  effect: Effect.Effect<T, CockpitError>,
): Effect.Effect<T, CockpitError> =>
  effect.pipe(
    Effect.catchIf(
      (error) =>
        error.code === "timed_out" || error.code === "deadline_exceeded",
      () => Effect.fail(failure(operation, "outcome_unknown")),
    ),
  );

/**
 * A mutation: a timeout is `outcome_unknown`, never a failure, because the
 * Node may have committed it; callers reconcile with the same command ID.
 */
export const mutate = <T>(
  operation: CockpitOperation,
  request: (options: RequestOptions) => Promise<T>,
): Effect.Effect<T, CockpitError> =>
  unknownOnTimeout(
    operation,
    send(operation, request, {
      deadline: REQUEST_DEADLINE_MILLISECONDS,
      mutation: true,
    }),
  );

/**
 * A mutation behind the native confirmation sheet: the client waits as long
 * as the sheet may stay open, and a timeout is `outcome_unknown` as above.
 */
export const confirmMutation = <T>(
  operation: CockpitOperation,
  request: (options: RequestOptions) => Promise<T>,
): Effect.Effect<T, CockpitError> =>
  unknownOnTimeout(
    operation,
    send(operation, request, {
      deadline: CONFIRMATION_DEADLINE_MILLISECONDS,
      mutation: true,
    }),
  );

export const unavailable = (operation: string): CockpitError =>
  failure(operation, "unavailable");
