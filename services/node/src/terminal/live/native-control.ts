import { Buffer } from "node:buffer";

import {
  type LiveTerminalCloseResult,
  liveTerminalCloseResultSchema,
  type LiveTerminalResizeResult,
  liveTerminalResizeResultSchema,
  type LiveTerminalSignalResult,
  liveTerminalSignalResultSchema,
  type LiveTerminalWriteResult,
  liveTerminalWriteResultSchema,
  MAX_TERMINAL_CLOSE_WAIT_MS,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_MUTATION_WAIT_MS,
} from "@maiaos/protocol";
import { Effect, Exit } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { liveTerminalCommandRequestDigest } from "../storage/commands/index.js";
import type { LiveTerminalMutationRecord } from "../storage/live/index.js";

import {
  type ActiveTerminal,
  type LiveTerminalRuntimeState,
  mutationIdentity,
  type NativeParameters,
  persistedLiveTerminalResult,
  recordLiveTerminalInterrupted,
  recordLiveTerminalUnknown,
  sha256,
} from "./runtime-state.js";

export type NativeResult =
  | LiveTerminalCloseResult
  | LiveTerminalResizeResult
  | LiveTerminalSignalResult
  | LiveTerminalWriteResult;

export type NativeMethod =
  | "terminal.input.write"
  | "terminal.session.close"
  | "terminal.session.resize"
  | "terminal.session.signal";

const requireActive = (
  state: LiveTerminalRuntimeState,
  parameters: NativeParameters,
) => {
  const entry = state.active.get(parameters.terminalId);
  return entry?.generation === parameters.controller.terminalGeneration
    ? Effect.succeed(entry)
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The live Terminal process authority is not active in this node generation.",
          true,
        ),
      );
};

type NativeControlContext = {
  readonly bytes?: Uint8Array;
  readonly entry: ActiveTerminal;
  readonly method: NativeMethod;
  readonly mutation: LiveTerminalMutationRecord;
  readonly parameters: NativeParameters;
};

const nativeControlIdentity = (
  mutation: LiveTerminalMutationRecord,
  nativeOperationSequence: number,
) => ({
  generation: mutation.generation,
  nativeOperationSequence,
  terminalId: mutation.terminalId,
});

const invokeWrite = Effect.fn("LiveTerminal.invokeWrite")(function* (
  context: NativeControlContext,
  nativeOperationSequence: number,
) {
  const { bytes, entry, mutation, parameters } = context;
  if (bytes === undefined || !("inputId" in parameters))
    return yield* Effect.fail(
      makeNodeRuntimeError("frame_invalid", "Terminal input is invalid."),
    );
  const acknowledgement = yield* entry.process.terminalControl.write({
    ...nativeControlIdentity(mutation, nativeOperationSequence),
    bytes,
    inputId: parameters.inputId,
    inputSequence: parameters.inputSequence,
    sha256: sha256(bytes),
  });
  return {
    acceptedBytes: acknowledgement.acceptedBytes,
    byteLength: acknowledgement.byteLength,
    fact: "pty_master_all_bytes_accepted" as const,
    inputId: acknowledgement.inputId,
    inputSequence: acknowledgement.inputSequence,
    sha256: acknowledgement.sha256,
  };
});

const invokeResize = Effect.fn("LiveTerminal.invokeResize")(function* (
  context: NativeControlContext,
  nativeOperationSequence: number,
) {
  const { entry, mutation, parameters } = context;
  if (!("columns" in parameters))
    return yield* Effect.fail(
      makeNodeRuntimeError("frame_invalid", "Terminal resize is invalid."),
    );
  const acknowledgement = yield* entry.process.terminalControl.resize({
    ...nativeControlIdentity(mutation, nativeOperationSequence),
    columns: parameters.columns,
    rows: parameters.rows,
  });
  return {
    columns: acknowledgement.columns,
    fact: "tiocswinsz_succeeded" as const,
    rows: acknowledgement.rows,
  };
});

const invokeSignal = Effect.fn("LiveTerminal.invokeSignal")(function* (
  context: NativeControlContext,
  nativeOperationSequence: number,
) {
  const { entry, mutation, parameters } = context;
  if (!("signal" in parameters))
    return yield* Effect.fail(
      makeNodeRuntimeError("frame_invalid", "Terminal signal is invalid."),
    );
  const acknowledgement = yield* entry.process.terminalControl.signal({
    ...nativeControlIdentity(mutation, nativeOperationSequence),
    signal: parameters.signal,
  });
  return {
    fact: "tiocsig_succeeded" as const,
    signal: acknowledgement.signal,
  };
});

const invokeClose = Effect.fn("LiveTerminal.invokeClose")(function* (
  context: NativeControlContext,
  nativeOperationSequence: number,
) {
  const acknowledgement = yield* context.entry.process.terminalControl.close(
    nativeControlIdentity(context.mutation, nativeOperationSequence),
  );
  if (acknowledgement.cleanup.state !== "clean")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "outcome_unknown",
        "The live Terminal close cleanup outcome is unknown.",
      ),
    );
  return {
    fact: "known_identity_members_complete" as const,
    unknownSurvivorExclusion: "unavailable" as const,
  };
});

const nativeRequestDigest = (
  method: string,
  parameters: NativeParameters,
  bytes?: Uint8Array,
): string =>
  liveTerminalCommandRequestDigest(
    method,
    bytes === undefined
      ? parameters
      : {
          ...parameters,
          byteLength: bytes.byteLength,
          bytesBase64: undefined,
          sha256: sha256(bytes),
        },
  );

const decodeNativeResult = (method: string, value: unknown): NativeResult => {
  switch (method) {
    case "terminal.input.write":
      return liveTerminalWriteResultSchema.parse(value);
    case "terminal.session.resize":
      return liveTerminalResizeResultSchema.parse(value);
    case "terminal.session.signal":
      return liveTerminalSignalResultSchema.parse(value);
    case "terminal.session.close":
      return liveTerminalCloseResultSchema.parse(value);
    default:
      throw new TypeError("Unsupported native Terminal method.");
  }
};

const persistedNativeResult = (
  state: LiveTerminalRuntimeState,
  input: {
    readonly commandId: string;
    readonly method: string;
    readonly requestDigest: string;
  },
) =>
  persistedLiveTerminalResult(state, {
    ...input,
    schema: {
      parse: (value: unknown) => decodeNativeResult(input.method, value),
    },
  });

const invokeNativeControl = Effect.fn("LiveTerminal.invokeNativeControl")(
  function* (context: NativeControlContext) {
    const nativeOperationSequence = context.mutation.nativeOperationSequence;
    if (nativeOperationSequence === null) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_corrupt",
          "The live Terminal native sequence is unavailable.",
        ),
      );
    }
    switch (context.method) {
      case "terminal.input.write":
        return yield* invokeWrite(context, nativeOperationSequence);
      case "terminal.session.resize":
        return yield* invokeResize(context, nativeOperationSequence);
      case "terminal.session.signal":
        return yield* invokeSignal(context, nativeOperationSequence);
      case "terminal.session.close":
        return yield* invokeClose(context, nativeOperationSequence);
    }
  },
);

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

const recordResizeApplied = (
  context: PerformNativeContext,
  attempted: LiveTerminalMutationRecord,
  result: NativeResult,
) =>
  context.method === "terminal.session.resize" &&
  result.outcome === "acknowledged" &&
  "columns" in context.parameters
    ? context.state.output.recordResize(
        attempted.terminalId,
        attempted.generation,
        {
          columns: context.parameters.columns,
          rows: context.parameters.rows,
        },
      )
    : Effect.void;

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
    Effect.tap((result) =>
      removeClosedTerminal(context, result).pipe(
        Effect.andThen(recordResizeApplied(context, attempted, result)),
      ),
    ),
    Effect.catch((error) =>
      recordLiveTerminalUnknown({
        error,
        mutation: attempted,
        requestDigest: context.requestDigest,
        state: context.state,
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
