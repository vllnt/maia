import {
  type Cause,
  Deferred,
  Effect,
  Queue,
  type Scope,
  Stream,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import {
  makeScriptedTestProcess,
  type ManagedProcessExit,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
} from "../../../../runtime/process/resource/index.js";

import type { Trace } from "./trace.js";
import {
  frameOf,
  type Launcher,
  launchLine,
  lineReader,
  type PlacedLine,
  type WireCodec,
  type WireLine,
} from "./wire.js";

/** One recorded process as the adapter sees it: its two outputs and its exit. */
type Stage = {
  readonly errors: Queue.Queue<Uint8Array, Cause.Done>;
  readonly exit: Deferred.Deferred<ManagedProcessExit>;
  readonly output: Queue.Queue<Uint8Array, Cause.Done>;
};

/** What a replay plays from, and what its adapter did so far. */
type Playing = {
  /** Each thing the adapter did to a process, in order. */
  readonly actions: Queue.Queue<WireLine>;
  readonly codec: WireCodec;
  readonly label: string;
  /** What a launch line reads from the Node that launches. */
  readonly launcher: Launcher;
  /** How long the recording is, in wire lines. */
  readonly lines: number;
  /**
   * In a refresh of the launches, the launch line each recorded one becomes,
   * by its index: the player takes the adapter's launch and compares none.
   */
  readonly relaunched?: Map<number, string>;
  readonly stages: Map<number, Stage>;
  /** Fails with the first thing the adapter wrote or launched after the recording's last line. */
  readonly strayed: Deferred.Deferred<never, NodeRuntimeError>;
  readonly trace: Trace;
};

/** A recording played back in place of the vendor process. */
export type WirePlayer = {
  /** Ends once every recorded line has crossed; fails where the adapter leaves the recording. */
  readonly finished: Effect.Effect<void, NodeRuntimeError>;
  /**
   * A run's end: the whole recording crossed and the adapter did nothing more
   * to a process than close or stop it. Counts what the adapter did and the
   * player has yet to read.
   */
  readonly kept: Effect.Effect<void, NodeRuntimeError>;
  /** Launches nothing: each launch answers with the next recorded process. */
  readonly manager: ProcessResourceManagerService;
  /** Never ends; fails once the adapter writes to a process or launches one after the recording's last line. */
  readonly strayed: Effect.Effect<never, NodeRuntimeError>;
  /** The recording's wire lines, with each launch line a refresh of the launches accepted. */
  readonly wire: () => readonly PlacedLine[];
};

const ADAPTER_LINE = /"wire":"(?:launch|in|in-close|stop)"\}$/u;
const LAUNCHED = '"wire":"launch"}';

const nullValue: null = JSON.parse("null");

const encoder = new TextEncoder();

const bytesOf = (frame: unknown) =>
  encoder.encode(
    `${typeof frame === "string" ? frame : JSON.stringify(frame)}\n`,
  );

const leftRecording = (label: string, index: number, detail: string) =>
  makeNodeRuntimeError(
    "frame_invalid",
    `The ${label} adapter left its recording at wire line ${String(index + 1)}: ${detail}`,
  );

const endStage = (stage: Stage, exit: ManagedProcessExit) =>
  Effect.all(
    [
      Deferred.succeed(stage.exit, exit),
      Queue.end(stage.output),
      Queue.end(stage.errors),
    ],
    { discard: true },
  );

/** Hands one recorded process line to the adapter. */
const deliver = (stage: Stage, line: WireLine) => {
  if (line.wire === "exit")
    return endStage(stage, {
      code: line.code,
      signal: line.signal,
      state: "exited",
    });
  if (line.wire === "out")
    return Effect.asVoid(Queue.offer(stage.output, bytesOf(line.frame)));
  return line.wire === "err"
    ? Effect.asVoid(Queue.offer(stage.errors, bytesOf(line.frame)))
    : Effect.void;
};

/** In a refresh of the launches, the adapter's launch takes the recorded one's place. */
const relaunch = (
  playing: Playing,
  relaunched: Map<number, string>,
  { index, observed, text }: { index: number; observed: string; text: string },
) => {
  const next = playing.codec.relaunched(text, observed);
  if (next === undefined)
    return Effect.fail(
      leftRecording(
        playing.label,
        index,
        `it launched with other ids than the recording, so only a new recording settles\n${observed}`,
      ),
    );
  relaunched.set(index, next);
  return Effect.void;
};

/** The adapter's next action must match the recorded line; a refresh of the launches accepts its launch. */
const expectAction = (playing: Playing, text: string, index: number) =>
  Effect.gen(function* () {
    const observed = playing.codec.observed(yield* Queue.take(playing.actions));
    if (
      playing.relaunched !== undefined &&
      text.endsWith(LAUNCHED) &&
      observed.endsWith(LAUNCHED)
    )
      return yield* relaunch(playing, playing.relaunched, {
        index,
        observed,
        text,
      });
    if (!playing.codec.same(text, observed))
      return yield* Effect.fail(
        leftRecording(
          playing.label,
          index,
          `it did\n${observed}\nwhere the recording holds\n${text}`,
        ),
      );
  });

/** A process line crosses once the adapter has reported the trace lines recorded before it. */
const play = (playing: Playing, { at, text }: PlacedLine, index: number) =>
  Effect.gen(function* () {
    yield* playing.trace.until(() => playing.trace.events.length >= at);
    const line = playing.codec.played(text);
    const stage = playing.stages.get(line.process);
    if (stage === undefined)
      return yield* Effect.fail(
        leftRecording(playing.label, index, "nothing launched that process."),
      );
    yield* deliver(stage, line);
  });

/** Every recorded line in order: the adapter's lines compared, the process's lines delivered. */
const playAll = (playing: Playing, wire: readonly PlacedLine[]) =>
  Effect.forEach(
    wire,
    (placed, index) =>
      ADAPTER_LINE.test(placed.text)
        ? expectAction(playing, placed.text, index)
        : play(playing, placed, index),
    { discard: true },
  );

/**
 * After the recording an adapter may close or stop a process, which has then
 * ended. A write or a launch leaves the recording, as it would in its middle.
 */
const afterRecording = (playing: Playing, line: WireLine) => {
  if (line.wire === "in" || line.wire === "launch")
    return Effect.asVoid(
      Deferred.fail(
        playing.strayed,
        leftRecording(
          playing.label,
          playing.lines,
          `after the recording's last line it did\n${playing.codec.observed(line)}`,
        ),
      ),
    );
  const stage = playing.stages.get(line.process);
  return stage === undefined
    ? Effect.void
    : endStage(stage, { code: 0, signal: nullValue, state: "exited" });
};

/** Answers the adapter's shutdown, and keeps the first thing it does that is no shutdown. */
const answerShutdown = (playing: Playing) =>
  Effect.forever(
    Effect.flatMap(Queue.take(playing.actions), (line) =>
      afterRecording(playing, line),
    ),
  );

/** Reads what the adapter did and no one has read yet, then fails if any of it left the recording. */
const requireKept = (playing: Playing) =>
  Effect.gen(function* () {
    const unread = yield* Queue.clear(playing.actions);
    yield* Effect.forEach(unread, (line) => afterRecording(playing, line), {
      discard: true,
    });
    if (yield* Deferred.isDone(playing.strayed))
      yield* Deferred.await(playing.strayed);
  });

/** The process an adapter holds at replay: recorded outputs, and input the player reads back. */
const stagedProcess = (playing: Playing, process: number, stage: Stage) => {
  const act = (line: WireLine) =>
    Effect.asVoid(Queue.offer(playing.actions, line));
  const written = lineReader((line) => {
    const frame = frameOf(line);
    Queue.offerUnsafe(playing.actions, { frame, process, wire: "in" });
  });
  const write = (bytes: Uint8Array) =>
    Effect.sync(() => {
      written(bytes);
    });
  return makeScriptedTestProcess({
    exit: Deferred.await(stage.exit),
    standardError: Stream.fromQueue(stage.errors),
    standardInput: { close: act({ process, wire: "in-close" }), write },
    standardOutput: Stream.fromQueue(stage.output),
    terminate: act({ process, wire: "stop" }).pipe(
      Effect.andThen(Deferred.await(stage.exit)),
      Effect.as({
        proof: "cooperative_group_complete" as const,
        state: "clean" as const,
      }),
    ),
    treeId: `replay-${String(process)}`,
  });
};

/** A launch at replay: no process starts, and the launch joins the adapter's actions. */
const launch = (playing: Playing, request: ProcessResourceLaunchRequest) =>
  Effect.gen(function* () {
    const process = playing.stages.size + 1;
    const stage: Stage = {
      errors: yield* Queue.unbounded<Uint8Array, Cause.Done>(),
      exit: yield* Deferred.make<ManagedProcessExit>(),
      output: yield* Queue.unbounded<Uint8Array, Cause.Done>(),
    };
    playing.stages.set(process, stage);
    yield* Queue.offer(
      playing.actions,
      launchLine(request, process, playing.launcher),
    );
    return stagedProcess(playing, process, stage);
  });

/** A fixture's wire lines, and what turns them into live lines and back. */
type Recording = Pick<Playing, "codec" | "label" | "launcher" | "trace"> & {
  /** Accepts each launch the adapter makes in place of the recorded one. */
  readonly relaunch?: boolean;
  readonly wire: readonly PlacedLine[];
};

const makePlaying = (input: Recording) =>
  Effect.gen(function* () {
    const { relaunch: accepting = false, ...recording } = input;
    const playing: Playing = {
      ...recording,
      actions: yield* Queue.unbounded<WireLine>(),
      lines: input.wire.length,
      ...(accepting ? { relaunched: new Map<number, string>() } : {}),
      stages: new Map(),
      strayed: yield* Deferred.make<never, NodeRuntimeError>(),
    };
    return playing;
  });

/**
 * Plays a fixture's wire lines to the adapter in recorded order. A line the
 * process produced waits for the trace lines recorded before it, so the
 * adapter sees each frame after it has reported what came earlier. A line the
 * adapter produced must be the next thing the adapter does; anything else
 * fails the replay naming the line. Once the recording ends, the adapter may
 * close or stop a process and the player answers; a write or a launch then
 * fails the replay too, at the end of the run and when its scope closes.
 * With `relaunch`, the player takes each launch in place of the recorded one,
 * and `wire` answers the recording with the launches the adapter made.
 */
export const makeWirePlayer = Effect.fn("HarnessReplay.wirePlayer")(function* (
  input: Recording,
): Effect.fn.Return<WirePlayer, never, Scope.Scope> {
  const playing = yield* makePlaying(input);
  const finished = yield* Deferred.make<true, NodeRuntimeError>();
  /* Runs last, after the adapter's own shutdown: a write it made while closing fails the scope. */
  yield* Effect.addFinalizer(() => Effect.orDie(requireKept(playing)));
  yield* playAll(playing, input.wire).pipe(
    Effect.andThen(Effect.succeed<true>(true)),
    Effect.onExit((exit) => Deferred.done(finished, exit)),
    Effect.ignore,
    Effect.andThen(answerShutdown(playing)),
    Effect.forkScoped,
  );
  return {
    finished: Effect.asVoid(Deferred.await(finished)),
    kept: Effect.andThen(Deferred.await(finished), requireKept(playing)),
    manager: {
      activeCount: Effect.sync(() => playing.stages.size),
      health: Effect.die("A replay reads no process health."),
      refresh: Effect.void,
      spawn: (request) => launch(playing, request),
    },
    strayed: Deferred.await(playing.strayed),
    wire: () =>
      input.wire.map((placed, index) => {
        const text = playing.relaunched?.get(index);
        return text === undefined ? placed : { ...placed, text };
      }),
  };
});
