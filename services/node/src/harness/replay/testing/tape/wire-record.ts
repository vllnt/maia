import { Effect, Stream } from "effect";

import type {
  ManagedOrdinaryProcess,
  ProcessResourceManagerService,
} from "../../../../runtime/process/resource/index.js";

import {
  frameOf,
  type Launcher,
  launchLine,
  lineReader,
  type WireLine,
} from "./wire.js";

type Take = (line: WireLine) => void;

/** What a recording adds to each launch, and what its launch lines read from the Node. */
type Recording = {
  readonly environment: Readonly<Record<string, string>>;
  readonly launcher: Launcher;
};

/** A byte stream that hands each of its lines to `take` as it passes. */
const tapped = <TError>(
  stream: Stream.Stream<Uint8Array, TError>,
  take: (line: string) => void,
) => {
  const read = lineReader(take);
  return Stream.tap(stream, (bytes) =>
    Effect.sync(() => {
      read(bytes);
    }),
  );
};

/** The process's input, with each line the adapter writes and its close handed to `take`. */
const tappedInput = (
  input: NonNullable<ManagedOrdinaryProcess["standardInput"]>,
  process: number,
  take: Take,
): NonNullable<ManagedOrdinaryProcess["standardInput"]> => {
  const written = lineReader((line) => {
    take({ frame: frameOf(line), process, wire: "in" });
  });
  return {
    close: Effect.suspend(() => {
      take({ process, wire: "in-close" });
      return input.close;
    }),
    write: (bytes) =>
      Effect.suspend(() => {
        written(bytes);
        return input.write(bytes);
      }),
  };
};

/** The process's exit, handed to `take` the first time the adapter sees it. */
const tappedExit = (
  exit: ManagedOrdinaryProcess["exit"],
  process: number,
  take: Take,
) => {
  const ended = { seen: false };
  return Effect.tap(exit, (end) =>
    Effect.sync(() => {
      if (ended.seen || end.state !== "exited") return;
      ended.seen = true;
      take({ code: end.code, process, signal: end.signal, wire: "exit" });
    }),
  );
};

/** A launched process with every line that crosses its boundary handed to `take`. */
const tappedProcess = (
  spawned: ManagedOrdinaryProcess,
  process: number,
  take: Take,
): ManagedOrdinaryProcess => ({
  ...spawned,
  exit: tappedExit(spawned.exit, process, take),
  standardError: tapped(spawned.standardError, (line) => {
    take({ frame: line, process, wire: "err" });
  }),
  ...(spawned.standardInput === undefined
    ? {}
    : { standardInput: tappedInput(spawned.standardInput, process, take) }),
  standardOutput: tapped(spawned.standardOutput, (line) => {
    take({ frame: frameOf(line), process, wire: "out" });
  }),
  terminate: Effect.suspend(() => {
    take({ process, wire: "stop" });
    return spawned.terminate;
  }),
});

/**
 * A process manager that launches what the adapter asks through `inner` and
 * hands every line that crosses the process boundary to `take`: the tap of a
 * recording. `environment` joins the child's variables and stays out of the
 * recording; the launch line keeps the request the adapter made.
 */
export const recordingManager = (
  inner: ProcessResourceManagerService,
  take: Take,
  { environment, launcher }: Recording,
): ProcessResourceManagerService => {
  const launched = { count: 0 };
  const spawn: ProcessResourceManagerService["spawn"] = (request) =>
    Effect.suspend(() => {
      launched.count += 1;
      const process = launched.count;
      take(launchLine(request, process, launcher));
      const child = { ...request.environment, ...environment };
      return Effect.map(
        inner.spawn({ ...request, environment: child }),
        (spawned) =>
          spawned.control === "process"
            ? tappedProcess(spawned, process, take)
            : spawned,
      );
    });
  return { ...inner, spawn };
};
