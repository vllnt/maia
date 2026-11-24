import { Buffer } from "node:buffer";

import { Deferred, Effect, Stream } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import type {
  ManagedInteractiveTerminalProcess,
  ManagedProcessExit,
  ManagedProcessResourceSnapshot,
} from "../runtime/process/resource/contract/index.js";
import { nativeHostCapability } from "../runtime/process/resource/native-host/index.js";

export const terminalOutputMarker = Buffer.from(
  "MAIA-TM2A-OUTPUT-MARKER-7f3c9a1e\n",
  "utf8",
);
const nullValue: null = JSON.parse("null");
export const cleanTerminalExit: ManagedProcessExit = {
  code: 0,
  signal: nullValue,
  state: "exited",
};
const capability = nativeHostCapability(
  0n,
  "local_user_interactive_terminal",
  "darwin-arm64",
);
const unavailableResource = {
  reason: "not_exposed",
  semantic: "test fixture metric",
  state: "unavailable",
} as const;
const resources: ManagedProcessResourceSnapshot = {
  cpuTimeMilliseconds: unavailableResource,
  fileDescriptorCount: unavailableResource,
  ioReadBytes: unavailableResource,
  ioWriteBytes: unavailableResource,
  memoryBytes: unavailableResource,
  observedPeakRssBytes: unavailableResource,
  processCount: unavailableResource,
  rssBytes: unavailableResource,
  wallTimeMilliseconds: unavailableResource,
};

export const terminalControlUnavailable = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "The test terminal control is unavailable.",
    ),
  );

const printedSnapshot = {
  capability,
  cleanup: { reason: "manual", state: "terminated" },
  exit: cleanTerminalExit,
  host: resources,
  observedAt: "2026-08-12T02:00:00.000Z",
  target: resources,
  treeId: "tree_output_test",
} as const;

const unavailableTerminalControl = {
  close: terminalControlUnavailable,
  resize: terminalControlUnavailable,
  signal: terminalControlUnavailable,
  write: terminalControlUnavailable,
};

/** A PTY that prints `terminalOutputMarker` once and exits cleanly with every member gone. */
export const printingTerminalProcess =
  (): ManagedInteractiveTerminalProcess => ({
    capability,
    cleanup: Effect.succeed({
      proof: "cooperative_known_descendants_absent",
      state: "clean",
    }),
    control: "interactive-terminal",
    exit: Effect.succeed(cleanTerminalExit),
    latestSnapshot: Effect.succeed(printedSnapshot),
    recentSnapshots: Effect.succeed([printedSnapshot]),
    samplingDiagnostics: Effect.succeed({
      host: {
        cpuTimeMilliseconds: unavailableResource,
        fileDescriptorCount: unavailableResource,
        observedPeakRssBytes: unavailableResource,
      },
      observedAtMilliseconds: [],
      retainedSampleCount: 0,
      sampleCount: 0,
    }),
    standardError: Stream.empty,
    standardOutput: Stream.make(new Uint8Array(terminalOutputMarker)),
    terminalControl: unavailableTerminalControl,
    treeId: "tree_output_test",
  });

/**
 * A PTY that loses its helper once `lose` completes: its output fails the way
 * a connection that failed closed does, and the lost helper never answers its
 * exit or its cleanup.
 */
export const lostHelperTerminalProcess = (
  lose: Deferred.Deferred<true>,
): ManagedInteractiveTerminalProcess => ({
  ...printingTerminalProcess(),
  cleanup: Effect.never,
  exit: Effect.never,
  standardOutput: Stream.fromEffectDrain(
    Deferred.await(lose).pipe(
      Effect.andThen(
        Effect.fail(
          makeNodeRuntimeError(
            "frame_invalid",
            "The Maia native process-host protocol failed closed.",
          ),
        ),
      ),
    ),
  ),
});

/** A PTY that prints `terminalOutputMarker`, says so through `printed`, and runs until its Node stops. */
export const runningTerminalProcess = (
  printed: Deferred.Deferred<true>,
): ManagedInteractiveTerminalProcess => ({
  ...printingTerminalProcess(),
  exit: Effect.never,
  standardOutput: Stream.concat(
    Stream.make(new Uint8Array(terminalOutputMarker)),
    Stream.fromEffectDrain(Deferred.succeed(printed, true)),
  ),
});
