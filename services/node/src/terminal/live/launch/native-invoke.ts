import {
  type LiveTerminalCloseResult,
  liveTerminalCloseResultSchema,
  type LiveTerminalResizeResult,
  liveTerminalResizeResultSchema,
  type LiveTerminalSignalResult,
  liveTerminalSignalResultSchema,
  type LiveTerminalWriteResult,
  liveTerminalWriteResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { liveTerminalCommandRequestDigest } from "../../storage/commands/index.js";
import type { LiveTerminalMutationRecord } from "../../storage/live/index.js";
import {
  type ActiveTerminal,
  type LiveTerminalRuntimeState,
  type NativeParameters,
  persistedLiveTerminalResult,
  sha256,
} from "../runtime-state/index.js";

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

export const requireActive = (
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
  readonly output: LiveTerminalRuntimeState["output"];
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
  const { entry, mutation, output, parameters } = context;
  if (!("columns" in parameters))
    return yield* Effect.fail(
      makeNodeRuntimeError("frame_invalid", "Terminal resize is invalid."),
    );
  const acknowledgement = yield* entry.process.terminalControl.resize({
    ...nativeControlIdentity(mutation, nativeOperationSequence),
    columns: parameters.columns,
    rows: parameters.rows,
  });
  yield* output.recordResize(mutation.terminalId, mutation.generation, {
    columns: acknowledgement.columns,
    rows: acknowledgement.rows,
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

export const nativeRequestDigest = (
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

export const decodeNativeResult = (
  method: string,
  value: unknown,
): NativeResult => {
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

export const persistedNativeResult = (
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

export const invokeNativeControl = Effect.fn(
  "LiveTerminal.invokeNativeControl",
)(function* (context: NativeControlContext) {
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
});
