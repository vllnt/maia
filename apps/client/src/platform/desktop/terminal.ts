import {
  makeTerminalClientService,
  type TerminalClientService,
} from "@maiaos/client-core/terminal";
import { unavailableTerminalClient } from "@maiaos/client-core/terminal-unavailable";
import {
  createLocalNodeClient,
  MaiaClientError,
  type MaiaTransport,
  protocolErrorEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
} from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";
import { Effect, FiberSet } from "effect";

import { nextCompactId, runEffectPromise } from "../runtime/index.ts";

export const desktopTerminalBridgePolicy = {
  cancellationDeadline: "1 second",
  deadlineMs: 5000,
  maximumRequestBytes: 512 * 1024,
} as const;

export type DesktopTerminalPlatform = {
  readonly availability: "desktop-local" | "unavailable";
  readonly service: TerminalClientService;
};

export type DesktopTerminalInvoke = <T>(
  command: "node_cancel" | "node_request",
  parameters: Record<string, unknown>,
) => Promise<T>;

type NativeBridgeReason =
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

type DesktopTerminalEnvelope = Parameters<MaiaTransport["request"]>[0];

type NativeBridgeErrorPolicy = {
  readonly code: MaiaClientError["code"];
  readonly message: string;
};

const nativeBridgeErrorPolicies: Record<
  NativeBridgeReason,
  NativeBridgeErrorPolicy
> = {
  ["cancelled_before_dispatch"]: {
    code: "cancelled",
    message: "The Desktop request was cancelled before dispatch.",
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
    message: "The Desktop request credentials are unavailable or rejected.",
  },
  ["deadline_before_dispatch"]: {
    code: "deadline_exceeded",
    message: "The Desktop request deadline expired before dispatch.",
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
    message: "The Desktop request outcome is unknown.",
  },
  ["request_denied"]: {
    code: "invalid_request",
    message: "The Desktop request was denied before dispatch.",
  },
  saturated: {
    code: "saturated",
    message: "The Desktop request bridge is saturated.",
  },
};

const isNativeBridgeReason = (value: unknown): value is NativeBridgeReason =>
  typeof value === "string" && Object.hasOwn(nativeBridgeErrorPolicies, value);

const nativeReason = (error: unknown): NativeBridgeReason | undefined => {
  if (error === null || typeof error !== "object") return undefined;
  const reason = Reflect.get(error, "reason");
  return isNativeBridgeReason(reason) ? reason : undefined;
};

const bridgeClientError = (error: unknown): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  const reason = nativeReason(error);
  const policy =
    reason === undefined
      ? {
          code: "transport_failure" as const,
          message: "The Desktop request transport failed.",
        }
      : nativeBridgeErrorPolicies[reason];
  return new MaiaClientError(policy.code, policy.message, { cause: error });
};

const outcomeUnknown = (cause: unknown): MaiaClientError =>
  new MaiaClientError(
    "outcome_unknown",
    "The Desktop response was invalid after native dispatch.",
    { cause },
  );

const validateNativeResponse = (
  response: unknown,
  envelope: DesktopTerminalEnvelope,
): unknown => {
  const success = protocolSuccessEnvelopeSchema.safeParse(response);
  const parsed = success.success
    ? success
    : protocolErrorEnvelopeSchema.safeParse(response);
  if (!parsed.success || parsed.data.correlationId !== envelope.messageId)
    throw outcomeUnknown(response);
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
      "The Desktop request could not be bounded.",
      { cause: error },
    );
  }
};

const admitDesktopTerminalRequest = (
  envelope: DesktopTerminalEnvelope,
  signal?: AbortSignal,
): void => {
  if (
    encodedRequestSize(envelope) >
    desktopTerminalBridgePolicy.maximumRequestBytes
  )
    throw new MaiaClientError(
      "invalid_request",
      "The terminal renderer request exceeds its byte bound.",
    );
  if (signal?.aborted === true)
    throw new MaiaClientError(
      "cancelled",
      "The Desktop request was cancelled before dispatch.",
    );
};

/**
 * Which Node a request addresses: the local Node, or a remote Node by the
 * name its local Node registered. The native bridge resolves the name; the
 * renderer never names a host.
 */
export type DesktopNodeTarget = "local" | `remote:${string}`;

/** The native commands and the Node every request of a transport addresses. */
type NativeBridge = {
  readonly invoke: DesktopTerminalInvoke;
  readonly target?: DesktopNodeTarget;
};

const invokeTerminalRequest = (
  bridge: NativeBridge,
  currentRequestId: string,
  envelope: DesktopTerminalEnvelope,
) =>
  Effect.tryPromise({
    catch: bridgeClientError,
    try: () =>
      bridge.invoke<unknown>("node_request", {
        deadlineMs: desktopTerminalBridgePolicy.deadlineMs,
        envelope,
        requestId: currentRequestId,
        ...(bridge.target === undefined ? {} : { target: bridge.target }),
      }),
  }).pipe(
    Effect.flatMap((response) =>
      Effect.try({
        catch: bridgeClientError,
        try: () => validateNativeResponse(response, envelope),
      }),
    ),
  );

const invokeTerminalCancellation = (
  invokeNative: DesktopTerminalInvoke,
  currentRequestId: string,
) =>
  Effect.tryPromise({
    catch: () => false,
    try: () =>
      invokeNative<boolean>("node_cancel", {
        requestId: currentRequestId,
      }),
  });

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

const makeCancellationCallback = (
  invokeNative: DesktopTerminalInvoke,
  id: string,
) =>
  Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime();
    return (): void => {
      run(
        invokeTerminalCancellation(invokeNative, id).pipe(
          Effect.timeout(desktopTerminalBridgePolicy.cancellationDeadline),
          Effect.ignoreCause,
        ),
      );
    };
  });

const requestThroughNativeBridge = (
  bridge: NativeBridge,
  envelope: DesktopTerminalEnvelope,
  signal?: AbortSignal,
) =>
  Effect.gen(function* () {
    yield* Effect.try({
      catch: bridgeClientError,
      try: () => {
        admitDesktopTerminalRequest(envelope, signal);
      },
    });
    const currentRequestId = yield* nextCompactId("renderer");
    const cancel = yield* makeCancellationCallback(
      bridge.invoke,
      currentRequestId,
    );
    if (yield* ownAbortListener(signal, cancel))
      return yield* Effect.fail(
        new MaiaClientError(
          "cancelled",
          "The Desktop request was cancelled before dispatch.",
        ),
      );
    return yield* invokeTerminalRequest(bridge, currentRequestId, envelope);
  }).pipe(Effect.scoped);

export const makeDesktopTerminalTransport = (
  invokeNative: DesktopTerminalInvoke,
  target?: DesktopNodeTarget,
): MaiaTransport => {
  const bridge: NativeBridge = {
    invoke: invokeNative,
    ...(target === undefined ? {} : { target }),
  };
  return {
    request: (envelope, options) =>
      runEffectPromise(
        requestThroughNativeBridge(bridge, envelope, options?.signal),
      ),
  };
};

const tauriAvailable = (): boolean => "__TAURI_INTERNALS__" in globalThis;

export const createDesktopTerminalClient = (
  invokeNative: DesktopTerminalInvoke,
) => createLocalNodeClient(makeDesktopTerminalTransport(invokeNative));

export const createDesktopTerminalPlatform = (): DesktopTerminalPlatform =>
  tauriAvailable()
    ? {
        availability: "desktop-local",
        service: makeTerminalClientService(createDesktopTerminalClient(invoke)),
      }
    : { availability: "unavailable", service: unavailableTerminalClient };
