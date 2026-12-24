import { Buffer } from "node:buffer";

import {
  MAX_TERMINAL_CLOSE_WAIT_MS,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_MUTATION_WAIT_MS,
} from "@maiaos/protocol";
import { Effect, Exit } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { LiveTerminalMutationRecord } from "../../storage/live/index.js";
import {
  type ActiveTerminal,
  type LiveTerminalRuntimeState,
  mutationIdentity,
  type NativeParameters,
  recordLiveTerminalInterrupted,
  recordLiveTerminalUnknown,
  sha256,
} from "../runtime-state/index.js";

import {
  decodeNativeResult,
  invokeNativeControl,
  type NativeMethod,
  nativeRequestDigest,
  type NativeResult,
  persistedNativeResult,
  requireActive,
} from "./native-invoke.js";
export { type NativeMethod, type NativeResult } from "./native-invoke.js";

const inputBytes = (
  method: NativeMethod,
  parameters: NativeParameters,
): Uint8Array | undefined =>
  method === "terminal.input.write" && "bytesBase64" in parameters
    ? Buffer.from(parameters.bytesBase64, "base64")
    : undefined;

type NativePreparationContext = {
  readonly bytes?: Uint8Array;
  readonly method: NativeMethod;
  readonly parameters: NativeParameters;
  readonly requestDigest: string;
};

const nativePreparation = (context: NativePreparationContext) => {
  const { bytes, method, parameters, requestDigest } = context;
  return {
    method,
    parameters,
    requestDigest,
    ...(method === "terminal.input.write" &&
    "inputId" in parameters &&
    bytes !== undefined
      ? {
          write: {
            byteLength: bytes.byteLength,
            inputDigest: sha256(bytes),
            inputId: parameters.inputId,
            inputSequence: parameters.inputSequence,
          },
        }
      : {}),
    ...(method === "terminal.session.resize" && "columns" in parameters
      ? { resize: { columns: parameters.columns, rows: parameters.rows } }
      : {}),
    ...(method === "terminal.session.signal" && "signal" in parameters
      ? { signal: { signal: parameters.signal } }
      : {}),
  };
};

type PerformNativeContext = {
  readonly bytes?: Uint8Array;
  readonly entry: ActiveTerminal;
  readonly method: NativeMethod;
  readonly parameters: NativeParameters;
  readonly requestDigest: string;
  readonly state: LiveTerminalRuntimeState;
};

const persistedNativeControlResult = (context: PerformNativeContext) =>
  persistedNativeResult(context.state, {
    commandId: context.parameters.commandId,
    method: context.method,
    requestDigest: context.requestDigest,
  });

const prepareNativeControl = Effect.fn("LiveTerminal.prepareNativeControl")(
  function* (context: PerformNativeContext) {
    const { bytes, method, parameters, requestDigest, state } = context;
    return yield* state.database.prepareLiveTerminalNativeMutation(
      nativePreparation({ bytes, method, parameters, requestDigest }),
    );
  },
);

const claimPreparedNative = Effect.fn("LiveTerminal.claimPreparedNative")(
  function* (
    context: PerformNativeContext,
    mutation: LiveTerminalMutationRecord,
  ) {
    const { parameters, state } = context;
    const claimed = yield* state.database.claimLiveTerminalMutationDispatch({
      ...mutationIdentity(mutation),
      verifyAuthority: requireActive(state, parameters).pipe(Effect.asVoid),
    });
    return yield* state.database.markLiveTerminalMutationAttempted(
      mutationIdentity(claimed),
    );
  },
);

const removeClosedTerminal = (
  context: PerformNativeContext,
  result: NativeResult,
) =>
  context.method === "terminal.session.close" &&
  result.outcome === "acknowledged"
    ? Effect.sync(() => {
        context.state.active.delete(context.parameters.terminalId);
      })
    : Effect.void;

const nativeControlWithDeadline = (
  context: PerformNativeContext,
  attempted: LiveTerminalMutationRecord,
) => {
  const timeout =
    context.method === "terminal.session.close"
      ? MAX_TERMINAL_CLOSE_WAIT_MS
      : MAX_TERMINAL_MUTATION_WAIT_MS;
  return invokeNativeControl({
    bytes: context.bytes,
    entry: context.entry,
    method: context.method,
    mutation: attempted,
    output: context.state.output,
    parameters: context.parameters,
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The live Terminal native acknowledgement deadline expired.",
            true,
          ),
        ),
    }),
  );
};

const attemptedNativeControl = (
  context: PerformNativeContext,
  attempted: LiveTerminalMutationRecord,
) => {
  return nativeControlWithDeadline(context, attempted).pipe(
    Effect.flatMap((acknowledgement) =>
      context.state.database.acknowledgeLiveTerminalNativeMutation({
        acknowledgement,
        commandId: context.parameters.commandId,
        requestDigest: context.requestDigest,
      }),
    ),
    Effect.tap((result) => removeClosedTerminal(context, result)),
    Effect.catch((error) =>
      recordLiveTerminalUnknown({
        error,
        mutation: attempted,
        requestDigest: context.requestDigest,
        state: context.state,
        step: "run",
      }),
    ),
    Effect.map((result) => decodeNativeResult(context.method, result)),
  );
};

const executeNativeControl = Effect.fn("LiveTerminal.executeNativeControl")(
  function* (context: PerformNativeContext) {
    const duplicate = yield* persistedNativeControlResult(context);
    if (duplicate !== undefined) return duplicate;
    const prepared = yield* prepareNativeControl(context);
    return yield* Effect.acquireUseRelease(
      claimPreparedNative(context, prepared.mutation),
      (attempted) => attemptedNativeControl(context, attempted),
      (attempted, exit) =>
        Exit.hasInterrupts(exit)
          ? persistedNativeControlResult(context).pipe(
              Effect.flatMap((settled) =>
                settled === undefined
                  ? recordLiveTerminalInterrupted(
                      context.state,
                      attempted,
                      context.requestDigest,
                    )
                  : Effect.void,
              ),
            )
          : Effect.void,
    );
  },
);

const validateInputBytes = (bytes: Uint8Array | undefined) =>
  bytes !== undefined && bytes.byteLength > MAX_TERMINAL_INPUT_CHUNK_BYTES
    ? Effect.fail(
        makeNodeRuntimeError("frame_invalid", "Terminal input exceeds 32 KiB."),
      )
    : Effect.void;

export const performLiveTerminalNative = Effect.fn(
  "LiveTerminal.performNative",
)(function* (
  state: LiveTerminalRuntimeState,
  method: NativeMethod,
  parameters: NativeParameters,
): Effect.fn.Return<NativeResult, ReturnType<typeof makeNodeRuntimeError>> {
  const bytes = inputBytes(method, parameters);
  yield* validateInputBytes(bytes);
  const requestDigest = nativeRequestDigest(method, parameters, bytes);
  const duplicate = yield* persistedNativeResult(state, {
    commandId: parameters.commandId,
    method,
    requestDigest,
  });
  if (duplicate !== undefined) return duplicate;
  const entry = yield* requireActive(state, parameters);
  return yield* entry.mutationAdmission.withPermit(
    executeNativeControl({
      bytes,
      entry,
      method,
      parameters,
      requestDigest,
      state,
    }),
  );
});
