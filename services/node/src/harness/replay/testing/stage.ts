import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { type Connection, EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";

import { nativeRealpath } from "../../worker-folders/index.js";
import type { WorkerCli } from "../../worker-mcp/index.js";

import { REPLAY_CONNECTION, type World } from "./drive.js";
import { SCRIPTED_FILE } from "./model.js";
import type { Scenario } from "./scenarios.js";
import { makeWireCodec, type Place } from "./tape/index.js";

/** What a vendor run stands on: its folders, its CLI and its model. */
export type Stage = {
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
export type WorldParts = Pick<
  World,
  "beforeStep" | "header" | "registry" | "settle" | "steered"
>;

/** Fails a replay that stops moving, so a broken adapter fails the test instead of hanging it. */
export const REPLAY_LIMIT = "20 seconds";

/** A recording takes its next step once nothing crossed the wire or the trace for this count of polls. */
export const CALM_POLLS = 12;

export const POLL = "50 millis";

/** The key that reaches the scripted model: it opens nothing and no service knows it. */
export const SCRIPTED_KEY = "maia-replay-scripted-key";

/** A replay's model address; nothing listens there and nothing connects. */
export const REPLAY_MODEL = "http://127.0.0.1:9";

/**
 * What every run hands a Session's worker MCP entry: a fixed credential file,
 * which no run writes, and the Node's origin. Nothing listens at the origin,
 * which is no model address, so a launch line tells the two apart.
 */
export const SESSION_CREDENTIAL = {
  credentialFile: "/maia-replay/session-credentials/session/credential",
  origin: "http://127.0.0.1:1",
};

/** The variables a replay's adapter starts from, beside its stage's; it launches nothing with them. */
export const REPLAY_ENVIRONMENT = { ["USER"]: "maia" };

/**
 * Variables a recording adds to the vendor process alone, so the CLI reaches
 * the scripted model and nothing else: no update check, telemetry or error
 * report.
 */
export const EGRESS_OFF = {
  ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]: "1",
  ["DISABLE_ERROR_REPORTING"]: "1",
  ["DISABLE_TELEMETRY"]: "1",
};

const RECORDED_AT = "2026-01-01T00:00:00.000Z";

const nullValue: null = JSON.parse("null");

/** A gateway Connection to the model: the Node's own way to point a vendor CLI at an endpoint. */
export const connectionOf = (stage: Stage): Connection => ({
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
  new URL(
    "../../../../scripts/harness/harness-worker-stand-in.mjs",
    import.meta.url,
  ),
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
export const makeStage = Effect.fn("HarnessReplay.stage")(function* (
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
export const placesOf = (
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
export const codecOf = (
  places: readonly Place[],
  redact: (text: string) => string,
) => makeWireCodec(places, withStageAncestors(redact));
