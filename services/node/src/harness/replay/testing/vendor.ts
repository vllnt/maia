import { join } from "node:path";

import { query } from "@anthropic-ai/claude-agent-sdk";
import { type Connection, EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect, FileSystem, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  makeTestProcessResourceManager,
  type ProcessResourceManagerService,
} from "../../../runtime/process/resource/index.js";
import { gatewayKeyRef } from "../../../secret-store/index.js";
import type { SessionRuntimeAdmission } from "../../../session/runtime/index.js";
import { makeMemorySecretStore } from "../../../testing/memory-secret-store.js";
import {
  claudeCodeRegistration,
  makeClaudeExecutorRuntime,
} from "../../claude/index.js";
import {
  codexCliRegistration,
  makeCodexExecutorRuntime,
} from "../../codex/index.js";

import {
  makeRegistry,
  REPLAY_CONNECTION,
  runScenario,
  type World,
} from "./drive.js";
import { SCRIPTED_FILE, SCRIPTED_MODEL, scriptedModel } from "./model.js";
import type { Rig } from "./rig.js";
import type { Scenario } from "./scenarios.js";
import type { Trace, TraceEvent } from "./trace.js";
import {
  makeWireCodec,
  type Place,
  type PlacedLine,
  splitTape,
  traceLine,
  type WireCodec,
  type WireLine,
} from "./wire.js";
import { recordingManager } from "./wire-record.js";
import { makeWirePlayer, type WirePlayer } from "./wire-replay.js";

/**
 * The vendor executors: each runs a vendor CLI as a process, so a recording
 * taps that process's boundary and a replay puts the recording in its place.
 */
export const VENDOR_EXECUTORS: readonly string[] = [
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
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

/** What a vendor run stands on: its folders, its CLI and its model. */
type Stage = {
  readonly account: string;
  readonly baseUrl: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly executable: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly folders: World["folders"];
  readonly root: string;
};

/** The parts of a world that differ between a recording and a replay. */
type WorldParts = Pick<
  World,
  "beforeStep" | "header" | "registry" | "settle" | "steered"
>;

/** Fails a replay that stops moving, so a broken adapter fails the test instead of hanging it. */
const REPLAY_LIMIT = "20 seconds";

/** A recording takes its next step once nothing crossed the wire or the trace for this count of polls. */
const CALM_POLLS = 12;
const POLL = "50 millis";

/** The key that reaches the scripted model: it opens nothing and no service knows it. */
const SCRIPTED_KEY = "maia-replay-scripted-key";

/** A replay's model address; nothing listens there and nothing connects. */
const REPLAY_MODEL = "http://127.0.0.1:9";

/** The variables a replay's adapter starts from; it launches nothing with them. */
const REPLAY_ENVIRONMENT = {
  ["HOME"]: "/",
  ["PATH"]: "/usr/bin:/bin",
  ["USER"]: "maia",
};

/**
 * Variables a recording adds to the vendor process alone, so the CLI reaches
 * the scripted model and nothing else: no update check, telemetry or error
 * report.
 */
const EGRESS_OFF = {
  ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]: "1",
  ["DISABLE_ERROR_REPORTING"]: "1",
  ["DISABLE_TELEMETRY"]: "1",
};

const RECORDED_AT = "2026-01-01T00:00:00.000Z";

const nullValue: null = JSON.parse("null");

/** A gateway Connection to the model: the Node's own way to point a vendor CLI at an endpoint. */
const connectionOf = (stage: Stage): Connection => ({
  configRoot: { kind: "maia-managed", path: stage.account },
  connectionId: REPLAY_CONNECTION,
  createdAt: RECORDED_AT,
  executor: "gateway",
  gateway: { baseUrl: stage.baseUrl },
  limitedUntil: nullValue,
  maxConcurrentSessions: 2,
  name: "replay",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: RECORDED_AT,
});

/**
 * The folders of a run, real because the adapters prepare and check them, and
 * removed with the scope. A replay has no CLI, so an empty file stands where
 * the adapter expects one.
 */
const makeStage = Effect.fn("HarnessReplay.stage")(function* (
  input: Pick<Stage, "environment"> & { readonly executable?: string },
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "mr-" }),
  );
  const workingDirectory = join(root, "worktree");
  yield* fileSystem.makeDirectory(workingDirectory);
  yield* fileSystem.writeFileString(
    join(workingDirectory, SCRIPTED_FILE),
    "hello\n",
  );
  const standIn = join(root, "cli");
  if (input.executable === undefined)
    yield* fileSystem.writeFileString(standIn, "");
  return {
    account: join(root, "account"),
    environment: input.environment,
    executable: input.executable ?? standIn,
    fileSystem,
    folders: {
      nodePrivateRoot: join(root, "private"),
      runtimeDirectory: join(root, "run", "maia", "0".repeat(16)),
      workingDirectory,
    },
    root,
  };
});

/** The live values a fixture names by a placeholder: the stage's folders and the scenario's prompts. */
const placesOf = (stage: Stage, scenario: Scenario): readonly Place[] => [
  { live: stage.folders.workingDirectory, placeholder: "<worktree>" },
  { live: stage.folders.nodePrivateRoot, placeholder: "<private>" },
  { live: stage.folders.runtimeDirectory, placeholder: "<runtime>" },
  { live: stage.account, placeholder: "<account>" },
  { live: stage.executable, placeholder: "<cli>" },
  { live: stage.root, placeholder: "<root>" },
  { live: stage.baseUrl, placeholder: "<model>" },
  /* A CLI names a folder of its own after the worktree's path, each separator a dash. */
  {
    live: stage.folders.workingDirectory.replaceAll(/[^A-Za-z0-9]/gu, "-"),
    placeholder: "<worktree-name>",
  },
  ...[
    ...new Set(
      scenario.steps.flatMap((step) => ("text" in step ? [step.text] : [])),
    ),
  ].map((live, index) => ({
    live,
    placeholder: `<prompt-${String(index + 1)}>`,
  })),
];

/** Whose adapter to build, and what it launches through. */
type Adapter = {
  readonly executorId: string;
  readonly manager: ProcessResourceManagerService;
  readonly rig: Rig;
  readonly stage: Stage;
};

/** What both adapters depend on: the stage, the manager and a key no service knows. */
const dependenciesOf = ({ manager, rig, stage }: Adapter) =>
  Effect.gen(function* () {
    const secrets = makeMemorySecretStore();
    yield* secrets.put(
      gatewayKeyRef(REPLAY_CONNECTION),
      Redacted.make(SCRIPTED_KEY),
    );
    return {
      approvals: rig.approvals,
      environment: stage.environment,
      maiaVersion: "0.0.0",
      manager,
      /* A recording runs on Linux, and a replay launches as the recording did wherever it runs. */
      platform: "linux" as const,
      readConnection: () => Effect.succeed(connectionOf(stage)),
      recordLimit: () => Effect.void,
      secrets,
      sessionCredential: () =>
        Effect.succeed({
          ["MAIA_NODE_ORIGIN"]: REPLAY_MODEL,
          ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
        }),
    };
  });

/** The real adapter of a vendor executor, launching through the adapter's manager. */
const registrationOf =
  (adapter: Adapter) => (admission: SessionRuntimeAdmission) =>
    Effect.gen(function* () {
      const shared = yield* dependenciesOf(adapter);
      const options = { admission, streams: adapter.rig.streams };
      const { executable, fileSystem } = adapter.stage;
      if (adapter.executorId === EXECUTOR_IDS.claudeCode)
        return [
          claudeCodeRegistration(
            yield* makeClaudeExecutorRuntime(
              {
                ...shared,
                query: (request) => query(request),
                resolveExecutable: () => Effect.succeed({ executable }),
              },
              options,
            ),
          ),
        ];
      const resolveExecutable = () =>
        Effect.succeed({ executable, prefixArguments: [] });
      return [
        codexCliRegistration(
          yield* makeCodexExecutorRuntime(
            { ...shared, fileSystem, resolveExecutable },
            options,
          ),
        ),
      ];
    });

const worldOf = (
  scenario: Scenario,
  stage: Stage,
  parts: WorldParts,
): World => ({
  ...parts,
  /* A vendor adapter holds a request for a person when the Session may write, and never otherwise. */
  access: scenario.needs.includes("approvals") ? "write" : "read",
  folders: stage.folders,
  model: SCRIPTED_MODEL,
});

/** What a recording's tap collects, and whether anything moved since the last look. */
type Tap = {
  closed: boolean;
  moved: boolean;
  seen: number;
  /** The run's trace, so a wire line knows the count of trace lines before it. */
  trace?: Trace;
  readonly wire: PlacedLine[];
};

const take = (tap: Tap, codec: WireCodec, line: WireLine) => {
  if (tap.closed) return;
  tap.moved = true;
  tap.wire.push({
    at: tap.trace?.events.length ?? 0,
    text: codec.recorded(line),
  });
};

/** A recording's tap, and the manager that launches the real CLI through it. */
const tapOf = (codec: WireCodec) => {
  const tap: Tap = { closed: false, moved: false, seen: 0, wire: [] };
  const manager = recordingManager(
    makeTestProcessResourceManager().manager,
    (line) => {
      take(tap, codec, line);
    },
    EGRESS_OFF,
  );
  return { manager, tap };
};

/** Ends once neither the wire nor the trace moved for the calm polls. */
const quiet = (tap: Tap, trace: Trace, calm = 0): Effect.Effect<void> =>
  Effect.sleep(POLL).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        const moved = tap.moved || trace.events.length !== tap.seen;
        tap.moved = false;
        tap.seen = trace.events.length;
        if (!moved && calm + 1 >= CALM_POLLS) return Effect.void;
        return quiet(tap, trace, moved ? 0 : calm + 1);
      }),
    ),
  );

/** The world of a recording: each step waits for quiet, and the tape closes once the run is quiet. */
const recordingParts = (
  tap: Tap,
  adapter: Omit<Adapter, "rig">,
  input: { readonly release: () => void; readonly version: string },
): WorldParts => ({
  beforeStep: (trace) => quiet(tap, trace),
  header: { cli: input.version },
  registry: (rig) => {
    tap.trace = rig.trace;
    return makeRegistry(rig, registrationOf({ ...adapter, rig }));
  },
  settle: (trace) =>
    Effect.andThen(
      quiet(tap, trace),
      Effect.sync(() => {
        tap.closed = true;
      }),
    ),
  steered: (trace) =>
    Effect.andThen(quiet(tap, trace), Effect.sync(input.release)),
});

/**
 * Runs one scenario on a vendor executor with the real CLI behind its adapter
 * and the scripted model behind the CLI, and answers what crossed the
 * adapter's process boundary. The CLI runs in `environment`, the recorder's
 * clean one, and reaches the loopback model alone.
 */
export const recordVendorScenario = Effect.fn("HarnessReplay.recordVendor")(
  function* (input: {
    readonly cli: VendorCli;
    readonly environment: Readonly<Record<string, string>>;
    readonly executorId: string;
    readonly redact: (text: string) => string;
    readonly scenario: Scenario;
  }) {
    const { cli, environment, executorId, redact, scenario } = input;
    const { executable, version } = cli;
    const folders = yield* makeStage({ environment, executable });
    const { baseUrl, release } = yield* scriptedModel(
      folders.folders.workingDirectory,
    );
    const stage: Stage = { ...folders, baseUrl };
    const tap = tapOf(makeWireCodec(placesOf(stage, scenario), redact));
    const adapter = { executorId, manager: tap.manager, stage };
    const parts = recordingParts(tap.tap, adapter, { release, version });
    const events = yield* runScenario(
      executorId,
      scenario,
      worldOf(scenario, stage, parts),
    );
    const recording: VendorRecording = {
      events: [...events],
      wire: tap.tap.wire,
    };
    return recording;
  },
);

/** A replay of one fixture: its recorded tape, and the player once the run built it. */
type Replay = Omit<Adapter, "manager" | "rig"> & {
  readonly codec: WireCodec;
  readonly label: string;
  readonly player: Deferred.Deferred<WirePlayer>;
  readonly recorded: ReturnType<typeof splitTape>;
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

/**
 * Runs one scenario on a vendor executor from a fixture: the real adapter,
 * with the fixture's wire lines in place of the vendor process. No process
 * starts, no model answers and no network connection opens. Answers the trace
 * lines the adapter produced; it fails where the adapter leaves the recorded
 * wire.
 */
export const replayVendorScenario = Effect.fn("HarnessReplay.replayVendor")(
  function* (input: {
    readonly executorId: string;
    readonly fixture: string;
    readonly redact: (text: string) => string;
    readonly scenario: Scenario;
  }) {
    const { executorId, fixture, redact, scenario } = input;
    const recorded = splitTape(fixture);
    const folders = yield* makeStage({ environment: REPLAY_ENVIRONMENT });
    const stage: Stage = { ...folders, baseUrl: REPLAY_MODEL };
    const replay: Replay = {
      codec: makeWireCodec(placesOf(stage, scenario), redact),
      executorId,
      label: `${executorId} ${scenario.name}`,
      player: yield* Deferred.make<WirePlayer>(),
      recorded,
      stage,
    };
    const world = worldOf(scenario, stage, replayParts(replay));
    /* The adapter leaving the recording ends the run at once, with the line it left at. */
    const left: Effect.Effect<never, NodeRuntimeError> = Effect.flatMap(
      Deferred.await(replay.player),
      ({ finished, strayed }) => Effect.andThen(finished, strayed),
    );
    const events: readonly TraceEvent[] = yield* Effect.raceFirst(
      runScenario(executorId, scenario, world),
      left,
    );
    yield* Effect.flatMap(Deferred.await(replay.player), ({ kept }) => kept);
    return { events, wire: recorded.wire };
  },
);
