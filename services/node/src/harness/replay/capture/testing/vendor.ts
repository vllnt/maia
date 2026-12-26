import { EXECUTOR_IDS, VENDOR_EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import {
  type Adapter,
  launcherOf,
  registrationOf,
  worldOf,
} from "../../testing/adapters.js";
import { makeRegistry, runScenario } from "../../testing/drive.js";
import { scriptedModel } from "../../testing/model.js";
import type { Rig } from "../../testing/rig.js";
import type { Scenario } from "../../testing/scenarios.js";
import {
  codecOf,
  EGRESS_OFF,
  makeStage,
  placesOf,
  REPLAY_ENVIRONMENT,
  REPLAY_LIMIT,
  REPLAY_MODEL,
  type Stage,
  type WorldParts,
} from "../../testing/stage.js";
import type { Trace, TraceEvent } from "../../testing/tape/index.js";
import type { recordingManager } from "../../testing/tape/index.js";
import {
  type PlacedLine,
  splitTape,
  traceLine,
  type WireCodec,
} from "../../testing/tape/index.js";
import { makeWirePlayer, type WirePlayer } from "../../testing/tape/index.js";

import { recordingParts, tapOf, tracedBy, withTapeEnd } from "./tap.js";

/**
 * The executors that run a CLI as a process: the vendor CLIs, `maia agent
 * --rpc` and `pi --mode rpc`. A recording taps that process's boundary and a
 * replay puts the recording in its place.
 */
export const VENDOR_EXECUTORS: readonly string[] = [
  ...VENDOR_EXECUTOR_IDS,
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
];

/** The CLI a recording ran: where the recording host keeps it, and its version. */
export type VendorCli = {
  readonly executable: string;
  readonly version: string;
};

/** A recording: the trace lines of the run and the wire lines that crossed, each placed in the trace. */
export type VendorRecording = {
  readonly events: readonly TraceEvent[];
  readonly wire: readonly PlacedLine[];
};

/** What a recording runs: the CLI, the recorder's clean variables, and the kit's redaction. */
type RecordInput = {
  readonly cli: VendorCli;
  readonly environment: Readonly<Record<string, string>>;
  readonly executorId: string;
  readonly redact: (text: string) => string;
  readonly scenario: Scenario;
};

/**
 * What a recording adds to the vendor process, and what its launch lines read
 * from the stage. The CLI finds its own tools on the recording host's `PATH`,
 * which the Node's `PATH` leaves out.
 */
const recordingOf = (
  stage: Stage,
  path: string | undefined,
): Parameters<typeof recordingManager>[2] => ({
  environment: { ...EGRESS_OFF, ["PATH"]: `${stage.commands}:${path ?? ""}` },
  launcher: launcherOf(stage),
});

/** The failure of a recording during which a hook of the host's own settings printed text. */
const hostWorded = (label: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `A hook of this host's own settings printed text while ${label} ran. A fixture keeps no host's text: record where such a hook prints nothing.`,
  );

/**
 * Runs one scenario on a vendor executor with the real CLI behind its adapter
 * and the scripted model behind the CLI, and answers what crossed the
 * adapter's process boundary. The CLI runs in `environment`, the recorder's
 * clean one, and reaches the loopback model alone.
 */
export const recordVendorScenario = Effect.fn("HarnessReplay.recordVendor")(
  function* (input: RecordInput) {
    const { cli, environment, executorId, redact, scenario } = input;
    const folders = yield* makeStage({
      environment,
      executable: cli.executable,
      executorId,
    });
    const { baseUrl, release } = yield* scriptedModel(
      folders.folders.workingDirectory,
    );
    const stage: Stage = { ...folders, baseUrl };
    const codec = codecOf(placesOf(stage, scenario, executorId), redact);
    const { manager, tap } = tapOf(codec, recordingOf(stage, environment.PATH));
    const parts = recordingParts(
      tap,
      { executorId, manager, stage },
      { release, version: cli.version },
    );
    const events = yield* runScenario(
      executorId,
      scenario,
      worldOf({ executorId, scenario, stage }, parts),
    ).pipe(Effect.mapError((error) => withTapeEnd(error, tap, redact)));
    if (tap.worded)
      return yield* Effect.fail(hostWorded(`${executorId} ${scenario.name}`));
    const wire: readonly PlacedLine[] = tap.wire;
    return { events: tracedBy(codec, events), wire };
  },
);

/** A replay of one fixture: its recorded tape, and the player once the run built it. */
type Replay = Omit<Adapter, "manager" | "rig"> & {
  readonly codec: WireCodec;
  readonly label: string;
  readonly player: Deferred.Deferred<WirePlayer>;
  readonly recorded: ReturnType<typeof splitTape>;
  readonly relaunch: boolean;
};

/** Waits for the trace to hold `lines` lines, and fails naming `what` when it never does. */
const reach = (
  replay: Replay,
  trace: Trace,
  target: { lines: number; what: string },
) =>
  trace
    .until(() => trace.events.length >= target.lines)
    .pipe(
      Effect.timeoutOrElse({
        duration: REPLAY_LIMIT,
        orElse: () =>
          Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              `The replay of ${replay.label} never reached ${target.what}.`,
            ),
          ),
      }),
    );

/** A replay's registry: the real adapter over a player of the recorded wire. */
const replayRegistry = (replay: Replay, rig: Rig) =>
  Effect.gen(function* () {
    const player = yield* makeWirePlayer({
      codec: replay.codec,
      label: replay.label,
      launcher: launcherOf(replay.stage),
      relaunch: replay.relaunch,
      trace: rig.trace,
      wire: replay.recorded.wire,
    });
    yield* Deferred.succeed(replay.player, player);
    const { executorId, stage } = replay;
    return yield* makeRegistry(
      rig,
      registrationOf({ executorId, manager: player.manager, rig, stage }),
    );
  });

/** The player's end: every recorded line crossed, or the failure where the adapter left. */
const played = (replay: Replay) =>
  Effect.flatMap(Deferred.await(replay.player), ({ finished }) => finished);

/** A replay's end: the whole wire crossed, and the trace as long as the recorded one. */
const settled = (replay: Replay, live: Trace) =>
  played(replay).pipe(
    Effect.timeoutOrElse({
      duration: REPLAY_LIMIT,
      orElse: () =>
        reach(replay, live, { lines: Infinity, what: "the end of its wire" }),
    }),
    Effect.andThen(
      reach(replay, live, {
        lines: replay.recorded.trace.length,
        what: "its last recorded line",
      }),
    ),
  );

/**
 * The world of a replay: each step waits for the trace lines recorded before
 * it, and the run ends once the whole wire crossed and the trace is as long as
 * the recorded one.
 */
const replayParts = (replay: Replay): WorldParts => {
  const { trace } = replay.recorded;
  /** The index of each driver line in the recorded trace: where the driver took a step. */
  const steps = trace.flatMap((line, index) =>
    traceLine(line).do === undefined ? [] : [index],
  );
  const { cli } = traceLine(trace[0] ?? "{}");
  return {
    beforeStep: (live, acted) =>
      reach(replay, live, {
        lines: steps[acted - 1] ?? trace.length,
        what: `the lines recorded before step ${String(acted)}`,
      }),
    header: cli === undefined ? {} : { cli },
    registry: (rig) => replayRegistry(replay, rig),
    settle: (live) => settled(replay, live),
    steered: () => Effect.void,
  };
};

/** What a replay runs: the fixture's text and the kit's redaction. */
type ReplayInput = {
  readonly executorId: string;
  readonly fixture: string;
  readonly redact: (text: string) => string;
  /** Accepts each launch the adapter makes, and answers the wire with it. */
  readonly relaunch?: boolean;
  readonly scenario: Scenario;
};

/**
 * Runs one scenario on a vendor executor from a fixture: the real adapter,
 * with the fixture's wire lines in place of the vendor process. No process
 * starts, no model answers and no network connection opens. Answers the trace
 * lines the adapter produced; it fails where the adapter leaves the recorded
 * wire.
 */
export const replayVendorScenario = Effect.fn("HarnessReplay.replayVendor")(
  function* (input: ReplayInput) {
    const { executorId, fixture, redact, relaunch = false, scenario } = input;
    const recorded = splitTape(fixture);
    const folders = yield* makeStage({
      environment: REPLAY_ENVIRONMENT,
      executorId,
    });
    const stage: Stage = { ...folders, baseUrl: REPLAY_MODEL };
    const replay: Replay = {
      codec: codecOf(placesOf(stage, scenario, executorId), redact),
      executorId,
      label: `${executorId} ${scenario.name}`,
      player: yield* Deferred.make<WirePlayer>(),
      recorded,
      relaunch,
      stage,
    };
    const world = worldOf({ executorId, scenario, stage }, replayParts(replay));
    /* The adapter leaving the recording ends the run at once, with the line it left at. */
    const left: Effect.Effect<never, NodeRuntimeError> = Effect.flatMap(
      Deferred.await(replay.player),
      ({ finished, strayed }) => Effect.andThen(finished, strayed),
    );
    const events: readonly TraceEvent[] = yield* Effect.raceFirst(
      runScenario(executorId, scenario, world),
      left,
    );
    const player = yield* Deferred.await(replay.player);
    yield* player.kept;
    return { events: tracedBy(replay.codec, events), wire: player.wire() };
  },
);
