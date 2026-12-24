import {
  protocolErrorEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
} from "@maiaos/protocol";
import { Effect, FiberSet } from "effect";

import {
  isReadRequest,
  requestDeadlineMs,
} from "../../node/deadlines/index.js";
import { MaiaClientError, type MaiaTransport } from "../../request/index.js";

/**
 * The bounds of one request over the shell's bridge. `deadlineMs` is what a
 * quick shell command gets; a Node request gets `shellDeadlineMs`, which stays
 * within `maximumDeadlineMs`: the iOS shell clamps a longer deadline and the
 * Desktop bridge refuses it.
 */
export const shellBridgePolicy = {
  cancellationDeadline: "1 second",
  deadlineMs: 5000,
  maximumDeadlineMs: 30_000,
  maximumRequestBytes: 512 * 1024,
} as const;

/**
 * The deadline a request gets over the bridge. A read takes its operation's
 * (`requestDeadlineMs`). A write takes the longest the shells allow: a send
 * cut short reads as unsent while the Node may still commit it. No request
 * asks for more than `maximumDeadlineMs`.
 */
export const shellDeadlineMs = (
  envelope: Parameters<MaiaTransport["request"]>[0],
): number =>
  isReadRequest(envelope)
    ? Math.min(requestDeadlineMs(envelope), shellBridgePolicy.maximumDeadlineMs)
    : shellBridgePolicy.maximumDeadlineMs;

/** The shell's two request commands, as the host's `invoke` offers them; the SDK checks each answer itself. */
export type ShellInvoke = (
  command: "node_cancel" | "node_request",
  parameters: Record<string, unknown>,
) => Promise<unknown>;

/**
 * Which Node a request addresses: the local Node, a remote Node by the name
 * its local Node registered, or a Node the shell paired with by the ID it
 * listed (`listShellNodes`). The shell resolves the name or ID; the page
 * never names a host.
 */
export type ShellNodeTarget = "local" | `paired:${string}` | `remote:${string}`;

/** What a host gives the shell transport besides `invoke`. */
export type ShellTransportOptions = {
  /**
   * A fresh request ID per request, from the host's generator:
   * `renderer_` followed by letters and digits, the form the shell admits.
   */
  readonly newId: (prefix: "renderer") => string;
  /** The Node every request of this transport addresses; the local one when absent. */
  readonly target?: ShellNodeTarget;
};

type ShellBridgeReason =
  | "cancelled_before_dispatch"
  | "confirmation_declined"
  | "confirmation_unavailable"
  | "credential_invalid"
  | "deadline_before_dispatch"
  | "node_connecting"
  | "node_unreachable"
  | "outcome_unknown"
  | "request_denied"
  | "saturated";

type ShellEnvelope = Parameters<MaiaTransport["request"]>[0];

type ShellErrorPolicy = {
  readonly code: MaiaClientError["code"];
  readonly message: string;
};

const CANCELLED_BEFORE_DISPATCH =
  "The shell request was cancelled before dispatch.";

const shellErrorPolicies: Record<ShellBridgeReason, ShellErrorPolicy> = {
  ["cancelled_before_dispatch"]: {
    code: "cancelled",
    message: CANCELLED_BEFORE_DISPATCH,
  },
  ["confirmation_declined"]: {
    code: "cancelled",
    message:
      "The request was declined in the native confirmation; nothing was sent.",
  },
  ["confirmation_unavailable"]: {
    code: "saturated",
    message:
      "A native confirmation is unavailable or already open; nothing was sent.",
  },
  ["credential_invalid"]: {
    code: "invalid_request",
    message: "The shell request credentials are unavailable or rejected.",
  },
  ["deadline_before_dispatch"]: {
    code: "deadline_exceeded",
    message: "The shell request deadline expired before dispatch.",
  },
  ["node_connecting"]: {
    code: "transport_failure",
    message: "The remote Node is still connecting; nothing was sent.",
  },
  ["node_unreachable"]: {
    code: "transport_failure",
    message: "The remote Node is unreachable; nothing was sent.",
  },
  ["outcome_unknown"]: {
    code: "outcome_unknown",
    message: "The shell request outcome is unknown.",
  },
  ["request_denied"]: {
    code: "invalid_request",
    message: "The shell request was denied before dispatch.",
  },
  saturated: {
    code: "saturated",
    message: "The shell request bridge is saturated.",
  },
};

const isShellBridgeReason = (value: unknown): value is ShellBridgeReason =>
  typeof value === "string" && Object.hasOwn(shellErrorPolicies, value);

const shellReason = (error: unknown): ShellBridgeReason | undefined => {
  if (error === null || typeof error !== "object") return undefined;
  const reason: unknown = Reflect.get(error, "reason");
  return isShellBridgeReason(reason) ? reason : undefined;
};

/** Whether a rejection carries a reason the shell declares: the shell then admitted nothing. */
export const isShellRefusal = (error: unknown): boolean =>
  shellReason(error) !== undefined;

/** The shell's typed refusal as the SDK's error; anything else is a transport failure. */
export const bridgeClientError = (error: unknown): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  const reason = shellReason(error);
  const policy =
    reason === undefined
      ? {
          code: "transport_failure" as const,
          message: "The shell request transport failed.",
        }
      : shellErrorPolicies[reason];
  return new MaiaClientError(policy.code, policy.message, { cause: error });
};

const cancelledBeforeDispatch = (): MaiaClientError =>
  new MaiaClientError("cancelled", CANCELLED_BEFORE_DISPATCH);

/** A response the shell dispatched for must be this request's envelope; otherwise the outcome is unknown. */
const validateResponse = (
  response: unknown,
  envelope: ShellEnvelope,
): unknown => {
  const success = protocolSuccessEnvelopeSchema.safeParse(response);
  const parsed = success.success
    ? success
    : protocolErrorEnvelopeSchema.safeParse(response);
  if (!parsed.success || parsed.data.correlationId !== envelope.messageId)
    throw new MaiaClientError(
      "outcome_unknown",
      "The shell response was invalid after native dispatch.",
      { cause: response },
    );
  return parsed.data;
};

const encodedRequestSize = (envelope: unknown): number => {
  try {
    const encoded = JSON.stringify(envelope);
    if (encoded === undefined) throw new Error("The request is not JSON.");
    return new TextEncoder().encode(encoded).byteLength;
  } catch (error) {
    throw new MaiaClientError(
      "invalid_request",
      "The shell request could not be bounded.",
      { cause: error },
    );
  }
};

/** Refuses an oversized or already cancelled request before any native call. */
const admitRequest = (envelope: ShellEnvelope, signal?: AbortSignal): void => {
  if (encodedRequestSize(envelope) > shellBridgePolicy.maximumRequestBytes)
    throw new MaiaClientError(
      "invalid_request",
      "The shell request exceeds its byte bound.",
    );
  if (signal?.aborted === true) throw cancelledBeforeDispatch();
};

/** The host's commands, its ID source and the Node every request addresses. */
type ShellBridge = ShellTransportOptions & { readonly invoke: ShellInvoke };

const invokeRequest = (
  bridge: ShellBridge,
  requestId: string,
  envelope: ShellEnvelope,
) =>
  Effect.tryPromise({
    catch: bridgeClientError,
    try: () =>
      bridge.invoke("node_request", {
        deadlineMs: shellDeadlineMs(envelope),
        envelope,
        requestId,
        ...(bridge.target === undefined ? {} : { target: bridge.target }),
      }),
  }).pipe(
    Effect.flatMap((response) =>
      Effect.try({
        catch: bridgeClientError,
        try: () => validateResponse(response, envelope),
      }),
    ),
  );

/** Listens for the caller's abort while the request runs; answers whether it already aborted. */
const ownAbortListener = (
  signal: AbortSignal | undefined,
  cancel: () => void,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      signal?.addEventListener("abort", cancel, { once: true });
      return signal?.aborted === true;
    }),
    () =>
      Effect.sync(() => {
        signal?.removeEventListener("abort", cancel);
      }),
  );

/** Asks the shell to cancel this request within the cancellation deadline, whatever it answers. */
const makeCancellation = (invoke: ShellInvoke, requestId: string) =>
  Effect.map(FiberSet.makeRuntime(), (run) => (): void => {
    run(
      Effect.tryPromise(() => invoke("node_cancel", { requestId })).pipe(
        Effect.timeout(shellBridgePolicy.cancellationDeadline),
        Effect.ignoreCause,
      ),
    );
  });

/** The host's next request ID. A source that throws names no request, so nothing reaches the shell. */
const newRequestId = (bridge: ShellBridge) =>
  Effect.try({
    catch: (cause) =>
      new MaiaClientError(
        "invalid_request",
        "The shell request could not be named.",
        { cause },
      ),
    try: () => bridge.newId("renderer"),
  });

const requestThroughBridge = (
  bridge: ShellBridge,
  envelope: ShellEnvelope,
  signal?: AbortSignal,
) =>
  Effect.gen(function* () {
    yield* Effect.try({
      catch: bridgeClientError,
      try: () => {
        admitRequest(envelope, signal);
      },
    });
    const requestId = yield* newRequestId(bridge);
    const cancel = yield* makeCancellation(bridge.invoke, requestId);
    if (yield* ownAbortListener(signal, cancel))
      return yield* Effect.fail(cancelledBeforeDispatch());
    return yield* invokeRequest(bridge, requestId, envelope);
  }).pipe(Effect.scoped);

/**
 * The transport of a page that a native shell hosts: each envelope goes to
 * the shell's `node_request` command, which adds the credential, so the page
 * never holds one. A request over the byte bound or already cancelled never
 * reaches the shell; an abort asks the shell to cancel through `node_cancel`;
 * the shell's typed refusals become `MaiaClientError` codes, and a response
 * that is not this request's envelope reads as an unknown outcome.
 *
 * @param invoke - The host's command call.
 * @param options - The host's request ID source and the Node to address.
 * @returns A transport for `createLocalNodeClient`.
 * @example
 * const client = createLocalNodeClient(createShellTransport(invoke, { newId }));
 */
export const createShellTransport = (
  invoke: ShellInvoke,
  options: ShellTransportOptions,
): MaiaTransport => {
  const bridge: ShellBridge = { ...options, invoke };
  return {
    request: (envelope, requestOptions) =>
      Effect.runPromise(
        requestThroughBridge(bridge, envelope, requestOptions?.signal),
      ),
  };
};
