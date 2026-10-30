import { Buffer } from "node:buffer";

import { MAIA_PROTOCOL_VERSION, type RemoteNodeRecord } from "@maiaos/sdk";
import { decodeRequestFrame } from "@maiaos/sdk/node/effect";
import type * as Cause from "effect/Cause";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { NODE_STATUS } from "../../testing/node-status.js";

/** What a host does when `ssh` reaches it: greet as a Node, report no Node, refuse, or stay silent. */
export type FakeHost =
  | {
      /** The Node's answer to a request frame; without one, it answers `node.status` alone. */
      readonly answer?: (frame: BridgeRequestFrame) => unknown;
      readonly kind: "ready";
      /** A bridge that greets `after` this long by the Effect clock, opening `waiting` as it starts to wait; at once without it. */
      readonly late?: {
        readonly after: Duration.Input;
        readonly waiting: Latch.Latch;
      };
      readonly status?: unknown;
      readonly version: string;
    }
  | { readonly kind: "refuse"; readonly stderr: readonly string[] | string }
  | { readonly kind: "silent" }
  | {
      readonly kind: "unavailable";
      readonly message: string;
      readonly reason: "credential_unavailable" | "node_unavailable";
    };

export type SpawnedSsh = {
  readonly args: readonly string[];
  readonly command: string;
  /** The word after `--`: the host that `ssh` must reach. */
  readonly host: string;
  /** The script the fixed bootstrap decodes and runs on the host. */
  readonly script: string;
};

/** One request frame as the bridge client wrote it. */
export type BridgeRequestFrame = NonNullable<
  ReturnType<typeof decodeRequestFrame>
>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const frameLine = (frame: object): Uint8Array =>
  encoder.encode(`${JSON.stringify(frame)}\n`);

const greeting = (host: Extract<FakeHost, { kind: "ready" }>): Uint8Array =>
  frameLine({
    protocol: "maia.node.stdio/v1",
    status: host.status ?? NODE_STATUS,
    type: "ready",
    version: host.version,
  });

const unavailableFrame = (
  host: Extract<FakeHost, { kind: "unavailable" }>,
): Uint8Array =>
  frameLine({
    message: host.message,
    protocol: "maia.node.stdio/v1",
    reason: host.reason,
    type: "unavailable",
  });

/** The answer of a Node with no script: `node.status` alone. */
const statusAnswer = (
  host: Extract<FakeHost, { kind: "ready" }>,
  { envelope: { payload } }: BridgeRequestFrame,
): unknown =>
  typeof payload === "object" &&
  payload !== null &&
  "method" in payload &&
  payload.method === "node.status"
    ? { ok: true, result: host.status ?? NODE_STATUS }
    : undefined;

/** The Node's response frame to a request, when it answers one. */
const replyTo = (
  host: FakeHost,
  frame: BridgeRequestFrame,
): Uint8Array | undefined => {
  if (host.kind !== "ready") return undefined;
  const answer =
    host.answer === undefined ? statusAnswer(host, frame) : host.answer(frame);
  return answer === undefined
    ? undefined
    : frameLine({
        envelope: {
          correlationId: frame.envelope.messageId,
          kind: "response",
          messageId: "response_01",
          payload: answer,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        type: "response",
      });
};

/** Records each request frame the bridge client writes, and queues the Node's answer, if any. */
const readFrames = (
  host: FakeHost,
  frames: BridgeRequestFrame[],
  replies: Queue.Queue<Uint8Array, Cause.Done>,
) =>
  Sink.forEach((chunk: Uint8Array) =>
    Effect.forEach(
      decoder
        .decode(chunk)
        .split("\n")
        .flatMap((line) => decodeRequestFrame(line) ?? []),
      (frame) => {
        frames.push(frame);
        const reply = replyTo(host, frame);
        return reply === undefined ? Effect.void : Queue.offer(replies, reply);
      },
      { discard: true },
    ),
  );

/** A Node's bridge stays open after it greets; a refusal ends the output after ssh printed why. */
const stdoutOf = (
  host: FakeHost,
  replies: Queue.Queue<Uint8Array, Cause.Done>,
) => {
  if (host.kind === "ready")
    return Stream.concat(
      host.late === undefined
        ? Stream.make(greeting(host))
        : Stream.fromEffect(
            host.late.waiting.open.pipe(
              Effect.andThen(Effect.sleep(host.late.after)),
              Effect.as(greeting(host)),
            ),
          ),
      Stream.fromQueue(replies),
    );
  if (host.kind === "unavailable")
    return Stream.concat(Stream.make(unavailableFrame(host)), Stream.never);
  return host.kind === "silent"
    ? Stream.never
    : Stream.unwrap(Effect.yieldNow.pipe(Effect.as(Stream.empty)));
};

/** A string is one line ssh printed; a list is the chunks it arrived in, as given. */
const stderrChunks = (stderr: readonly string[] | string): Uint8Array[] =>
  (typeof stderr === "string" ? [`${stderr}\n`] : stderr).map((chunk) =>
    encoder.encode(chunk),
  );

type Count = {
  peak: number;
  /** The stderr streams that a reader still reads. */
  readers: number;
  running: number;
  /** The stdin sinks that a writer still writes. */
  writers: number;
};

/** What one process shares with the fake: its counts, the request frames, the Node's answers. */
type Pipes = {
  readonly count: Count;
  readonly frames: BridgeRequestFrame[];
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

const handleFor = (host: FakeHost, { count, frames, replies }: Pipes) =>
  Spawner.makeHandle({
    all: Stream.empty,
    exitCode:
      host.kind === "refuse"
        ? Effect.succeed(Spawner.ExitCode(255))
        : Effect.never,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    isRunning: Effect.succeed(host.kind !== "refuse"),
    kill: () => Effect.void,
    pid: Spawner.ProcessId(1),
    stderr: stderrOf(host, count),
    stdin: Sink.unwrap(
      Effect.as(
        whileRunning(count, "writers"),
        readFrames(host, frames, replies),
      ),
    ),
    stdout: stdoutOf(host, replies),
    unref: Effect.succeed(Effect.void),
  });

/** What a spawn asked `ssh` to do: the host after `--` and the script in the last word. */
const spawnOf = (command: ChildProcess.Command): SpawnedSsh => {
  const { args: words, command: program } =
    command._tag === "StandardCommand"
      ? command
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
  readonly frames: BridgeRequestFrame[];
  readonly outputs: Output[];
  readonly spawned: SpawnedSsh[];
};

/** Answers each spawn from the host named after `--`, recording it. */
const spawnerFor = (
  byHost: ReadonlyMap<string, FakeHost>,
  { count, frames, outputs, spawned }: Kept,
) =>
  Layer.succeed(
    Spawner.ChildProcessSpawner,
    Spawner.make((command) => {
      const spawn = spawnOf(command);
      spawned.push(spawn);
      return counted(count, (replies) => {
        outputs.push(replies);
        const host = byHost.get(spawn.host) ?? UNKNOWN_HOST;
        return handleFor(host, { count, frames, replies });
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
    frames: [],
    outputs: [],
    spawned: [],
  };
  const { count, frames, outputs, spawned } = kept;
  return {
    alive: () => ({
      processes: count.running,
      readers: count.readers,
      writers: count.writers,
    }),
    frames,
    hangUp: hangUpNewest(outputs),
    layer: spawnerFor(new Map(hosts), kept),
    peak: () => count.peak,
    running: () => count.running,
    spawned,
  };
};

/** A registered remote Node as `node.remote.list` reports it; `ready` unless an override says otherwise. */
export const registeredNode = (
  name: string,
  overrides: Partial<RemoteNodeRecord> = {},
): RemoteNodeRecord => ({
  createdAt: "2026-10-02T12:00:00.000Z",
  executors: [],
  host: `ubuntu@${name}`,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-nightly.20261023.1",
  name,
  profile: "default",
  releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: "2026-10-02T12:00:00.000Z",
  ...overrides,
});
