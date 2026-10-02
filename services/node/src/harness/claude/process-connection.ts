import { Effect, FiberSet, type Scope, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ManagedProcessExit,
  ManagedProcessInput,
} from "../../runtime/process/resource/contract/index.js";

import type {
  ClaudeProcessBridge,
  ClaudeProcessControl,
} from "./process-bridge.js";
import { sdkNull } from "./sdk-values.js";

/** Manager input writes stay under its per-write pending-input bound. */
const INPUT_CHUNK_BYTES = 16 * 1024;

type RunFork = Effect.Success<
  ReturnType<typeof FiberSet.makeRuntime<never, unknown, never>>
>;

const chunksOf = (bytes: Uint8Array): readonly Uint8Array[] =>
  Array.from(
    { length: Math.ceil(bytes.byteLength / INPUT_CHUNK_BYTES) },
    (_, index) =>
      bytes.subarray(
        index * INPUT_CHUNK_BYTES,
        (index + 1) * INPUT_CHUNK_BYTES,
      ),
  );

const reportExit = (bridge: ClaudeProcessBridge, exit: ManagedProcessExit) => {
  if (exit.state === "exited")
    bridge.exited(exit.code, exit.signal as NodeJS.Signals | null);
  else bridge.exited(sdkNull, sdkNull);
};

/** Node's Writable calls one write at a time, so input chunks stay ordered. */
const controlFor = (input: {
  readonly process_: ManagedOrdinaryProcess;
  readonly runFork: RunFork;
  readonly standardInput: ManagedProcessInput;
}): ClaudeProcessControl => ({
  closeInput: () => input.runFork(Effect.ignore(input.standardInput.close)),
  terminate: () => input.runFork(Effect.ignore(input.process_.terminate)),
  write: (bytes, done) =>
    input.runFork(
      Effect.forEach(
        chunksOf(bytes),
        (chunk) => input.standardInput.write(chunk),
        { discard: true },
      ).pipe(
        Effect.match({
          onFailure: (error) => {
            done(new Error(error.message));
          },
          onSuccess: () => {
            done();
          },
        }),
      ),
    ),
});

const forwardOutput = (
  process_: ManagedOrdinaryProcess,
  bridge: ClaudeProcessBridge,
) =>
  Effect.all(
    [
      Effect.forkScoped(
        Stream.runForEach(process_.standardOutput, (bytes) =>
          Effect.sync(() => bridge.stdout.write(bytes)),
        ).pipe(Effect.ignore),
      ),
      Effect.forkScoped(Effect.ignore(Stream.runDrain(process_.standardError))),
      Effect.forkScoped(
        process_.exit.pipe(
          Effect.match({
            onFailure: () => {
              bridge.exited(sdkNull, sdkNull);
            },
            onSuccess: (exit) => {
              reportExit(bridge, exit);
            },
          }),
        ),
      ),
    ],
    { discard: true },
  );

/** Carries the SDK's stdin and the manager's stdout and exit across the bridge. */
export const connectClaudeProcess = Effect.fn("ClaudeProcess.connect")(
  function* (
    process_: ManagedOrdinaryProcess,
    bridge: ClaudeProcessBridge,
  ): Effect.fn.Return<void, NodeRuntimeError, Scope.Scope> {
    const standardInput = process_.standardInput;
    if (standardInput === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Claude process has no standard input.",
        ),
      );
    const runFork = yield* FiberSet.makeRuntime<never, unknown, never>();
    bridge.connect(controlFor({ process_, runFork, standardInput }));
    yield* forwardOutput(process_, bridge);
  },
);
