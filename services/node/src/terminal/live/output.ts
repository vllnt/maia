import { Effect, type Scope } from "effect";

import {
  appendOutput,
  markScreenTruncatedOutput,
  openOutput,
  recordInitialViewportOutput,
  recordResizeOutput,
} from "./append.js";
import { readOutput, screenReplayOutput, snapshotOutput } from "./read.js";
import {
  closeOutput,
  type LiveTerminalOutputPolicy,
  liveTerminalOutputPolicy,
  type LiveTerminalOutputService,
  makeLiveMetadata,
  notifyTerminal,
  type OutputState,
  registerWaiter,
} from "./state.js";

/** The bounded output buffer of every live terminal, released with its scope. */
export const makeLiveTerminalOutput = Effect.fn("LiveTerminalOutput.make")(
  function* (
    policy: LiveTerminalOutputPolicy = liveTerminalOutputPolicy,
  ): Effect.fn.Return<LiveTerminalOutputService, never, Scope.Scope> {
    const state: OutputState = {
      order: 0,
      policy,
      retainedBytes: 0,
      retainedChunks: 0,
      terminals: new Map(),
      waiters: new Map(),
    };
    yield* Effect.addFinalizer(() => closeOutput(state));
    return {
      append: appendOutput(state),
      liveMetadata: makeLiveMetadata(state),
      markScreenTruncated: markScreenTruncatedOutput(state),
      notifyExit: (terminalId) =>
        Effect.sync(() => {
          state.terminals.get(terminalId)?.live.reset(false);
        }).pipe(Effect.andThen(notifyTerminal(state, terminalId))),
      open: openOutput(state),
      read: readOutput(state),
      recordInitialViewport: recordInitialViewportOutput(state),
      recordResize: recordResizeOutput(state),
      registerWaiter: (terminalId) => registerWaiter(state, terminalId),
      screenReplay: screenReplayOutput(state),
      snapshot: snapshotOutput(state),
      waiterCount: () => state.waiters.size,
    };
  },
);

export type {
  LiveTerminalMetadataReader,
  LiveTerminalOutputChunk,
  LiveTerminalOutputPolicy,
  LiveTerminalOutputService,
  LiveTerminalOutputSnapshot,
  LiveTerminalResizeEvent,
  LiveTerminalScreenReplay,
  LiveTerminalViewport,
} from "./state.js";
export { liveTerminalOutputPolicy } from "./state.js";
