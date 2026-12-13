import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  type Connection,
  EXECUTOR_IDS,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/protocol";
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
  makeMaiaAgentExecutorRegistration,
  makePiExecutorRegistration,
} from "../../pi-executor/index.js";
import { directGatewayProxy } from "../../testing/gateway-proxy.js";
import { nativeRealpath } from "../../worker-folders/index.js";
import type { WorkerCli } from "../../worker-mcp/index.js";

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
  hostHook,
  type Launcher,
  makeWireCodec,
  mergeTape,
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
 * The executors that run a CLI as a process: the vendor CLIs, `maia agent
 * --rpc` and `pi --mode rpc`. A recording taps that process's boundary and a
 * replay puts the recording in its place.
 */
export const VENDOR_EXECUTORS: readonly string[] = [
  ...VENDOR_EXECUTOR_IDS,
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
];

/** The reading executors that ask a person through Maia's question tool. */
const QUESTION_EXECUTORS: ReadonlySet<string> = new Set([
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
]);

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
  /** The one folder on the Node's `PATH`: it holds the stand-in `maia`. */
  readonly commands: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly executable: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly folders: World["folders"];
  readonly root: string;
  /** The Node's own runtime and CLI bundle, as worker MCP runs them: the stand-in's. */
  readonly workerCli: WorkerCli;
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

/**
 * What every run hands a Session's worker MCP entry: a fixed credential file,
 * which no run writes, and the Node's origin. Nothing listens at the origin,
 * which is no model address, so a launch line tells the two apart.
 */
const SESSION_CREDENTIAL = {
  credentialFile: "/maia-replay/session-credentials/session/credential",
  origin: "http://127.0.0.1:1",
};

/** The variables a replay's adapter starts from, beside its stage's; it launches nothing with them. */
const REPLAY_ENVIRONMENT = { ["USER"]: "maia" };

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
 * Where a replay's folders go when the system has it. A Session that may
 * write binds its sandbox's sockets under the runtime folder, and a socket
 * path holds 107 bytes: the temporary folder some systems give each user is
 * too long for one. A recording's folders stay in its clean home.
 */
const SHORT_TEMPORARY = "/tmp";

/**
 * Stands in for the Maia CLI on the Node's `PATH`. A Session that may write
 * gets Maia's worker server, which the vendor CLI starts as `maia mcp
 * --worker`; a recording has no Node, so the stand-in answers the handshake
 * and lists no tool, and no CLI installed on the recording host runs.
 */
const WORKER_STAND_IN = fileURLToPath(
  new URL("../../../../scripts/harness-worker-stand-in.mjs", import.meta.url),
);

/**
 * Where a vendor's npm package keeps its launcher, for an adapter that reads
 * the launcher's place: a Codex profile grants the folder of packages around
 * it, not the launcher alone. A replay's empty stand-in sits at the same
 * place under its root, so its adapter launches as the recording's did.
 */
const PACKAGED_CLI: Readonly<Record<string, readonly string[]>> = {
  [EXECUTOR_IDS.codex]: ["node_modules", "@openai", "codex", "bin", "codex.js"],
};

/** The count of those folders that make the folder of packages: `node_modules` and the scope under it. */
const PACKAGES_DEPTH = 2;

/**
 * The folder of packages around a CLI installed as its npm package, which a
 * fixture names by a placeholder; none for a CLI installed any other way.
 */
const packagesOf = (
  executorId: string,
  executable: string,
): readonly Place[] => {
  const layout = PACKAGED_CLI[executorId] ?? [];
  const tail = `/${layout.join("/")}`;
  return layout.length === 0 || !executable.endsWith(tail)
    ? []
    : [
        {
          live: join(
            executable.slice(0, -tail.length),
            ...layout.slice(0, PACKAGES_DEPTH),
          ),
          placeholder: "<cli-packages>",
        },
      ];
};

/**
 * The checkout the recording runs from. Pi's system prompt names where its
 * package keeps its documentation, which sits under the checkout's packages,
 * so a fixture names the checkout by a placeholder.
 */
const REPOSITORY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);

/** The owner alone writes the folders and the file the worker server launches from. */
const OWNER_WRITES = { mode: 0o755 };

/** What a stage starts from: the Node's variables, the executor and, for a recording, its CLI. */
type StageInput = Pick<Stage, "environment"> & {
  readonly executable?: string;
  readonly executorId: string;
};

/**
 * The root of a run's folders, removed with the scope. An adapter names the
 * folder around the root too, so the root sits in a folder of the run's own.
 * A replay's root is short: see `SHORT_TEMPORARY`.
 */
const makeRoot = Effect.fn("HarnessReplay.stageRoot")(function* (
  fileSystem: FileSystem.FileSystem,
  replay: boolean,
) {
  const short = replay && (yield* fileSystem.exists(SHORT_TEMPORARY));
  const root = join(
    yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({
        prefix: "mr-",
        ...(short ? { directory: SHORT_TEMPORARY } : {}),
      }),
    ),
    "s",
  );
  yield* fileSystem.makeDirectory(root);
  return root;
});

/** The CLI of a run: the recording's own, or an empty file where a replay's adapter expects one. */
const stagedCli = Effect.fn("HarnessReplay.stageCli")(function* (
  fileSystem: FileSystem.FileSystem,
  root: string,
  input: StageInput,
) {
  if (input.executable !== undefined) return input.executable;
  const standIn = join(root, ...(PACKAGED_CLI[input.executorId] ?? ["cli"]));
  yield* fileSystem.makeDirectory(dirname(standIn), { recursive: true });
  yield* fileSystem.writeFileString(standIn, "");
  return standIn;
});

/**
 * The Node's own variables, a home of the run's own and a `PATH` that holds
 * the stand-in `maia` alone, and the Node's own CLI bundle, which runs the
 * stand-in too.
 */
const stagedNode = Effect.fn("HarnessReplay.stageNode")(function* (
  fileSystem: FileSystem.FileSystem,
  root: string,
  environment: Stage["environment"],
) {
  const home = join(root, "home");
  yield* fileSystem.makeDirectory(home, OWNER_WRITES);
  const commands = join(root, "bin");
  yield* fileSystem.makeDirectory(commands, OWNER_WRITES);
  yield* fileSystem.writeFileString(
    join(commands, "maia"),
    `#!/bin/sh\nexec "${process.execPath}" "${WORKER_STAND_IN}" --serve\n`,
    OWNER_WRITES,
  );
  const entry = join(commands, "maia.mjs");
  yield* fileSystem.writeFileString(
    entry,
    `process.argv.push("--serve");\nawait import(${JSON.stringify(pathToFileURL(WORKER_STAND_IN).href)});\n`,
    OWNER_WRITES,
  );
  return {
    commands,
    environment: { ...environment, ["HOME"]: home, ["PATH"]: commands },
    workerCli: {
      entries: [entry],
      node: yield* fileSystem.realPath(process.execPath),
    },
  };
});

/**
 * The folders of a run, real because the adapters prepare and check them, and
 * removed with the scope.
 */
const makeStage = Effect.fn("HarnessReplay.stage")(function* (
  input: StageInput,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* makeRoot(fileSystem, input.executable === undefined);
  const workingDirectory = join(root, "worktree");
  yield* fileSystem.makeDirectory(workingDirectory);
  yield* fileSystem.writeFileString(
    join(workingDirectory, SCRIPTED_FILE),
    "hello\n",
  );
  return {
    ...(yield* stagedNode(fileSystem, root, input.environment)),
    account: join(root, "account"),
    executable: yield* stagedCli(fileSystem, root, input),
    fileSystem,
    folders: {
      nodePrivateRoot: join(root, "private"),
      runtimeDirectory: join(root, "run", "0"),
      workingDirectory,
    },
    root,
  };
});

/**
 * The untrusted folders a Codex launch names above the stage are the
 * temporary folder's ancestors (`/tmp` and `/` on Linux, `/private/tmp`,
 * `/private` and `/` on macOS, a recording home's own elsewhere). Every
 * folder of the run is a placeholder by then, so the entries still spelled
 * as absolute paths are those ancestors: a fixture keeps them as one. They
 * collapse before the kit's redaction, which would turn the ones under a
 * filesystem root (`/private/var/folders/...`) into `<path>` entries that no
 * Linux recording holds.
 */
const STAGE_ANCESTORS =
  /\\"\/[^"\\]*\\"=\{trust_level=\\"untrusted\\"\}(?:,\\"\/[^"\\]*\\"=\{trust_level=\\"untrusted\\"\})*/gu;

/** The kit's redaction, applied after the stage's ancestors became one placeholder. */
const withStageAncestors =
  (redact: (text: string) => string) =>
  (text: string): string =>
    redact(
      text.replaceAll(
        STAGE_ANCESTORS,
        String.raw`\"<stage-ancestors>\"={trust_level=\"untrusted\"}`,
      ),
    );

/** Codex's profile denies the shared temporary folder where it lies: `/tmp` on Linux, `/private/tmp` on macOS. */
const temporaryRootDenial = (): Place => ({
  live: String.raw`\"${nativeRealpath("/tmp") ?? "/tmp"}\"=\"deny\"`,
  placeholder: String.raw`\"<temporary-root>\"=\"deny\"`,
});

/** The live values a fixture names by a placeholder: the stage's folders and the scenario's prompts. */
const placesOf = (
  stage: Stage,
  scenario: Scenario,
  executorId: string,
): readonly Place[] => [
  ...packagesOf(executorId, stage.executable),
  { live: stage.folders.workingDirectory, placeholder: "<worktree>" },
  { live: stage.folders.nodePrivateRoot, placeholder: "<private>" },
  { live: stage.folders.runtimeDirectory, placeholder: "<runtime>" },
  { live: stage.account, placeholder: "<account>" },
  { live: stage.executable, placeholder: "<cli>" },
  { live: stage.root, placeholder: "<root>" },
  { live: stage.workerCli.node, placeholder: "<node>" },
  { live: dirname(stage.root), placeholder: "<stage>" },
  { live: REPOSITORY, placeholder: "<repository>" },
  { live: stage.baseUrl, placeholder: "<model>" },
  temporaryRootDenial(),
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

/** The run's wire codec: its places, and the kit's redaction after the stage's ancestors became one. */
const codecOf = (places: readonly Place[], redact: (text: string) => string) =>
  makeWireCodec(places, withStageAncestors(redact));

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
      /* The fixtures hold the launch a Session made straight to the scripted model. */
      gatewayProxy: directGatewayProxy,
      maiaVersion: "0.0.0",
      manager,
      /* A recording runs on Linux, and a replay launches as the recording did wherever it runs. */
      platform: "linux" as const,
      readConnection: () => Effect.succeed(connectionOf(stage)),
      recordLimit: () => Effect.void,
      secrets,
      sessionCredential: () => Effect.succeed(SESSION_CREDENTIAL),
      workerCli: stage.workerCli,
    };
  });

/**
 * What a launch line reads from a run's Node: the model key, which keeps its
 * name alone, and the variables the adapter starts from.
 */
const launcherOf = (stage: Stage): Launcher => ({
  credentials: [SCRIPTED_KEY],
  inherited: stage.environment,
});

type RuntimeOptions = {
  readonly admission: SessionRuntimeAdmission;
  readonly streams: Rig["streams"];
};

type Shared = Effect.Success<ReturnType<typeof dependenciesOf>>;

const claudeAdapter = (
  executable: string,
  shared: Shared,
  options: RuntimeOptions,
) =>
  Effect.map(
    makeClaudeExecutorRuntime(
      {
        ...shared,
        query: (request) => query(request),
        resolveExecutable: () => Effect.succeed({ executable }),
      },
      options,
    ),
    claudeCodeRegistration,
  );

/** The real adapter of one vendor executor over the run's dependencies. */
const adapterRegistration = (
  adapter: Adapter,
  shared: Shared,
  options: RuntimeOptions,
) => {
  const { executable, fileSystem } = adapter.stage;
  const dependencies = {
    ...shared,
    fileSystem,
    resolveExecutable: () =>
      Effect.succeed({ executable, prefixArguments: [] }),
  };
  switch (adapter.executorId) {
    case EXECUTOR_IDS.claudeCode:
      return claudeAdapter(executable, shared, options);
    case EXECUTOR_IDS.maiaAgent:
      return makeMaiaAgentExecutorRegistration(dependencies, options);
    case EXECUTOR_IDS.pi:
      return makePiExecutorRegistration(dependencies, options);
    default:
      return Effect.map(
        makeCodexExecutorRuntime(dependencies, options),
        codexCliRegistration,
      );
  }
};

/** The real adapter of a vendor executor, launching through the adapter's manager. */
const registrationOf =
  (adapter: Adapter) => (admission: SessionRuntimeAdmission) =>
    Effect.gen(function* () {
      const shared = yield* dependenciesOf(adapter);
      const options = { admission, streams: adapter.rig.streams };
      return [yield* adapterRegistration(adapter, shared, options)];
    });

const worldOf = (
  {
    executorId,
    scenario,
    stage,
  }: {
    readonly executorId: string;
    readonly scenario: Scenario;
    readonly stage: Stage;
  },
  parts: WorldParts,
): World => ({
  ...parts,
  /*
   * A vendor adapter holds a request for a person when the Session may write,
   * and never otherwise. The Maia agent and pi run reading Sessions alone
   * and ask through Maia's question tool.
   */
  access:
    scenario.needs.includes("approvals") && !QUESTION_EXECUTORS.has(executorId)
      ? "write"
      : "read",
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
  /** Whether a hook of the host's own settings printed text: see `hostHook`. */
  worded: boolean;
};

const take = (tap: Tap, codec: WireCodec, line: WireLine) => {
  if (tap.closed) return;
  tap.moved = true;
  const hook = hostHook(line);
  if (hook === "worded") tap.worded = true;
  if (hook !== undefined) return;
  tap.wire.push({
    at: tap.trace?.events.length ?? 0,
    text: codec.recorded(line),
  });
};

/** A recording's tap, and the manager that launches the real CLI through it. */
const tapOf = (
  codec: WireCodec,
  recording: Parameters<typeof recordingManager>[2],
) => {
  const tap: Tap = {
    closed: false,
    moved: false,
    seen: 0,
    wire: [],
    worded: false,
  };
  const manager = recordingManager(
    makeTestProcessResourceManager().manager,
    (line) => {
      take(tap, codec, line);
    },
    recording,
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

/** A run's trace lines with each id the run minted named as its wire names it. */
const tracedBy = (
  codec: WireCodec,
  events: readonly TraceEvent[],
): readonly TraceEvent[] =>
  events.map((event) =>
    Object.fromEntries(
      Object.entries(event).flatMap(([key, value]) =>
        typeof value === "string" ? [[key, codec.traced(value)]] : [],
      ),
    ),
  );

/** How much of a failed recording its failure shows: the last lines, each cut short. */
const TAPE_END = { characters: 600, lines: 30 };

/**
 * A recording's failure with the end of what it had recorded, redacted as a
 * fixture is, so whoever records sees where the CLI and the adapter stopped.
 */
const withTapeEnd = (
  error: NodeRuntimeError,
  tap: Tap,
  redact: (text: string) => string,
) => {
  const tape = mergeTape(
    (tap.trace?.events ?? []).map((event) => redact(JSON.stringify(event))),
    tap.wire,
  );
  const end = tape
    .slice(-TAPE_END.lines)
    .map((line) => line.slice(0, TAPE_END.characters));
  return makeNodeRuntimeError(
    error.code,
    `${error.message}\nThe recording ended with:\n${end.join("\n")}`,
  );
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
