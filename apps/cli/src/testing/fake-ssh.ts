import { Buffer } from "node:buffer";

import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { systemError } from "effect/PlatformError";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import {
  encoder,
  exitOf,
  type FakeHost,
  readFrames,
  type Recorded,
  type SpawnedSsh,
  stderrChunks,
  stdoutOf,
} from "./fake-ssh-frames.js";

export type {
  AttachScript,
  BridgeRequestFrame,
  BridgeStreamFrame,
  FakeHost,
  SpawnedSsh,
} from "./fake-ssh-frames.js";

type Count = {
  peak: number;
  /** The stderr streams that a reader still reads. */
  readers: number;
  running: number;
  /** The stdin sinks that a writer still writes. */
  writers: number;
};

/** What one process shares with the fake: its counts, the frames it recorded, the Node's answers. */
type Pipes = {
  readonly count: Count;
  readonly recorded: Recorded;
  readonly replies: Queue.Queue<Uint8Array, Cause.Done>;
};

/** Counts `key` while the stream or sink that acquires it runs. */
const whileRunning = (count: Count, key: "readers" | "writers") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      count[key] += 1;
    }),
    () =>
      Effect.sync(() => {
        count[key] -= 1;
      }),
  );

/** What ssh prints: a refusal's lines, or nothing on a stream that stays open while the process runs. */
const stderrOf = (host: FakeHost, count: Count) =>
  host.kind === "refuse"
    ? Stream.fromIterable(stderrChunks(host.stderr))
    : Stream.unwrap(Effect.as(whileRunning(count, "readers"), Stream.never));

const handleFor = (host: FakeHost, { count, recorded, replies }: Pipes) =>
  Spawner.makeHandle({
    all: Stream.empty,
    exitCode: exitOf(host),
    exitStatus: Effect.map(exitOf(host), (code): Spawner.ExitStatus => ({
      _tag: "Exited",
      code,
    })),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    isRunning: Effect.succeed(host.kind !== "refuse"),
    kill: () => Effect.void,
    pid: Spawner.ProcessId(1),
    stderr: stderrOf(host, count),
    stdin: Sink.unwrap(
      Effect.as(
        whileRunning(count, "writers"),
        readFrames(host, recorded, replies),
      ),
    ),
    stdout: stdoutOf(host, replies),
    unref: Effect.succeed(Effect.void),
  });

/** A command word as the process sees it: a redacted word's own value. */
const plainWord = (word: Redacted.Redacted | string): string =>
  Redacted.isRedacted(word) ? Redacted.value(word) : word;

/** What a spawn asked `ssh` to do: the host after `--` and the script in the last word. */
const spawnOf = (command: ChildProcess.Command): SpawnedSsh => {
  const { args: words, command: program } =
    command._tag === "StandardCommand"
      ? { args: command.args.map(plainWord), command: command.command }
      : { args: [] as readonly string[], command: "" };
  return {
    args: words,
    command: program,
    host: words[words.indexOf("--") + 1] ?? "",
    script: Buffer.from(words.at(-1) ?? "", "base64").toString("utf8"),
  };
};

/** A host outside the fake's list: ssh refuses it as it refuses an unknown host key. */
const UNKNOWN_HOST: FakeHost = {
  kind: "refuse",
  stderr: "Host key verification failed.",
};

/** Opens a process that counts as running until the scope it opened in closes. */
const counted = (
  count: Count,
  open: (
    replies: Queue.Queue<Uint8Array, Cause.Done>,
  ) => ReturnType<typeof handleFor>,
) =>
  Effect.acquireRelease(
    Effect.map(Queue.unbounded<Uint8Array, Cause.Done>(), (replies) => {
      count.running += 1;
      count.peak = Math.max(count.peak, count.running);
      return open(replies);
    }),
    () =>
      Effect.sync(() => {
        count.running -= 1;
      }),
  );

type Output = Queue.Queue<Uint8Array, Cause.Done>;

/** What the fake keeps across spawns. */
type Kept = {
  readonly count: Count;
  readonly outputs: Output[];
  readonly recorded: Recorded;
  readonly spawned: SpawnedSsh[];
};

/** Answers each spawn from the host named after `--`, recording it. */
const spawnerFor = (
  byHost: ReadonlyMap<string, FakeHost>,
  { count, outputs, recorded, spawned }: Kept,
) =>
  Layer.succeed(
    Spawner.ChildProcessSpawner,
    Spawner.make((command) => {
      const spawn = spawnOf(command);
      spawned.push(spawn);
      return counted(count, (replies) => {
        outputs.push(replies);
        const host = byHost.get(spawn.host) ?? UNKNOWN_HOST;
        return handleFor(host, { count, recorded, replies });
      });
    }),
  );

/** Ends the newest process's output, or sends it a malformed frame. */
const hangUpNewest =
  (outputs: readonly Output[]) =>
  (how: "end" | "malformed"): Effect.Effect<void> => {
    const output = outputs.at(-1);
    if (output === undefined) return Effect.void;
    return Effect.asVoid(
      how === "end"
        ? Queue.end(output)
        : Queue.offer(output, encoder.encode("{not a frame\n")),
    );
  };

/**
 * A deterministic stand-in for `ssh`: a Layer that answers each spawn from the
 * host named after `--` and records the command it runs and, in `frames`,
 * each request frame it carries. A host outside `hosts` refuses like an
 * unknown host key does. `running()` counts the processes whose scope is
 * still open, and `peak()` the most that ran at once; `alive()` also counts
 * the stdin writers and stderr readers still running. `hangUp` ends the
 * newest process's output, or sends it a malformed frame.
 */
export const fakeSsh = (
  hosts: readonly (readonly [host: string, behavior: FakeHost])[],
) => {
  const kept: Kept = {
    count: { peak: 0, readers: 0, running: 0, writers: 0 },
    outputs: [],
    recorded: { frames: [], streamFrames: [] },
    spawned: [],
  };
  const { count, outputs, recorded, spawned } = kept;
  return {
    alive: () => ({
      processes: count.running,
      readers: count.readers,
      writers: count.writers,
    }),
    frames: recorded.frames,
    hangUp: hangUpNewest(outputs),
    layer: spawnerFor(new Map(hosts), kept),
    peak: () => count.peak,
    running: () => count.running,
    spawned,
    streamFrames: recorded.streamFrames,
  };
};

/**
 * An `ssh` that cannot start, as on a computer with no ssh executable: the
 * platform error names the whole command line, host included.
 */
export const missingSsh = () => ({
  layer: Layer.succeed(
    Spawner.ChildProcessSpawner,
    Spawner.make(() =>
      Effect.fail(
        systemError({
          _tag: "NotFound",
          description:
            "ssh -o BatchMode=yes -l maia ubuntu@a exec /home/u/bridge",
          method: "spawn",
          module: "ChildProcess",
        }),
      ),
    ),
  ),
});
