import { rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Deferred, Effect, FileSystem, Schedule, Schema, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";

import { captureCliOutput, spoolDiagnostics } from "./built-cli-output.js";
import { builtNodeConfig } from "./built-node-environment.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "./fake-codex-app-server.js";

/**
 * A product Node killed with SIGKILL in the middle of a turn: the built
 * `maia-node` executable with the process host it embeds, a stand-in Codex
 * a person approved, and the built CLI. Nothing runs in test mode, so the
 * agent runs where production runs it and the restart recovers from what
 * production records.
 */

const nodeBin = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBin = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROFILE = "kill-restart";
/** The stand-in streams this answer in chunks 50 ms apart. */
export const STREAMED_CHUNKS = 80;
/** The kill lands once the stand-in streamed this part of its answer. */
export const CHUNKS_BEFORE_KILL = 10;
export const KILL_RESTART_TIMEOUT_MILLISECONDS = 150_000;
const POLL = Schedule.spaced("50 millis");
/** 20 seconds of polls: a Node start or a stream on a loaded host. */
const POLLS = 400;

/** A private root outside /tmp, which a Linux Node refuses for Codex: Codex's sandbox hides /tmp. */
export type KillRestartRoot = {
  readonly environment: Readonly<Record<string, string>>;
  /** The `cgroup.procs` the Node joins before it runs. */
  readonly nodeCgroup: string;
  readonly path: (name: string) => string;
};

const environmentOf = (path: KillRestartRoot["path"]) => ({
  ["HOME"]: path("home"),
  ["LANG"]: "C.UTF-8",
  ["MAIA_HOME"]: path("home/.maia"),
  ["PATH"]: `${path("bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
  ["TMPDIR"]: "/tmp",
  ["XDG_CACHE_HOME"]: path("cache"),
  ["XDG_CONFIG_HOME"]: path("config"),
  ["XDG_DATA_HOME"]: path("data"),
  ["XDG_RUNTIME_DIR"]: path("run"),
  ["XDG_STATE_HOME"]: path("state"),
});

/** The stand-in `codex`: the fake app server in its streaming mode. */
const standInCodex = (path: KillRestartRoot["path"]) =>
  `#!/bin/sh\nexec '${process.execPath}' '${path("codex.mjs")}' '${path("codex.log")}' stream "$@"\n`;

const FOLDERS = ["home/.maia", "state", "config", "data", "cache", "bin"];

/** Runs one command to its end with the root's environment alone. */
const run = (
  environment: Readonly<Record<string, string>>,
  [command, ...arguments_]: readonly [string, ...string[]],
  input?: string,
) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(command, arguments_, {
      detached: false,
      env: environment,
      extendEnv: false,
      stderr: "pipe",
      stdin: input === undefined ? "ignore" : Stream.make(Buffer.from(input)),
      stdout: "pipe",
    });
    const [stdout, stderr, code] = yield* Effect.all(
      [
        captureCliOutput(handle.stdout, `${command} stdout`),
        captureCliOutput(handle.stderr, `${command} stderr`),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return { code: Number(code), stderr, stdout };
  }).pipe(Effect.scoped, Effect.timeout("60 seconds"));

/** A repository with one commit, for the Project the Session works in. */
const createRepository = (root: KillRestartRoot) =>
  Effect.forEach(
    [
      ["init", "-q", "-b", "main"],
      ["-c", "user.email=test@example.com", "-c", "user.name=Test", "commit"],
    ],
    (arguments_) =>
      run(root.environment, [
        "/usr/bin/git",
        "-C",
        root.path("repo"),
        ...arguments_,
        ...(arguments_.includes("commit")
          ? ["-q", "--allow-empty", "-m", "init"]
          : []),
      ]),
    { discard: true },
  );

const CGROUP_ROOT = "/sys/fs/cgroup";

/**
 * A cgroup of the Node's own, laid out as a Node unit with
 * `DelegateSubgroup=node` lays it out: the Node in `node`, its agents' trees
 * beside it. Recovery reads every tree under that parent, so a tree another
 * suite runs in parallel never reads as this Node's. The scope removes both.
 */
const createNodeCgroup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const own = (yield* fs.readFileString("/proc/self/cgroup")).trim();
  const parent = `${CGROUP_ROOT}${dirname(own.slice("0::".length))}`;
  yield* fs
    .writeFileString(`${parent}/cgroup.subtree_control`, "+cpu +memory +pids")
    .pipe(Effect.ignore);
  const group = yield* fs.makeTempDirectory({
    directory: parent,
    prefix: "maia-kill-restart-",
  });
  yield* Effect.addFinalizer(() =>
    Effect.forEach([`${group}/node`, group], (path) =>
      Effect.tryPromise(() => rmdir(path)).pipe(Effect.ignore),
    ),
  );
  yield* fs.makeDirectory(`${group}/node`);
  return `${group}/node/cgroup.procs`;
});

/**
 * Its own home and XDG folders under `~/.cache`, the stand-in on PATH, a
 * repository and the Node's cgroup. The scope removes them.
 */
export const createKillRestartRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const parent = join(homedir(), ".cache");
  yield* fs.makeDirectory(parent, { recursive: true });
  const directory = yield* fs.makeTempDirectoryScoped({
    directory: parent,
    prefix: "maia-kill-restart-",
  });
  const path = (name: string) => join(directory, name);
  yield* Effect.forEach(FOLDERS.concat("repo"), (name) =>
    fs.makeDirectory(path(name), { recursive: true }),
  );
  yield* fs.makeDirectory(path("run"), { mode: 0o700 });
  yield* fs.writeFileString(path("home/.maia/config.toml"), builtNodeConfig);
  yield* fs.writeFileString(path("codex.mjs"), FAKE_CODEX_APP_SERVER_SOURCE);
  yield* fs.writeFileString(path("bin/codex"), standInCodex(path), {
    mode: 0o755,
  });
  const root = {
    environment: environmentOf(path),
    nodeCgroup: yield* createNodeCgroup,
    path,
  };
  yield* createRepository(root);
  return root;
});

/** Spools the Node's output to files in the root; answers when it reports readiness. */
const spoolNodeOutput = (
  root: KillRestartRoot,
  tag: string,
  handle: ChildProcessHandle,
) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true>();
    yield* Effect.all(
      [
        spoolDiagnostics(
          handle.stdout,
          root.path(`${tag}-stdout.log`),
          (tail) =>
            tail.includes('"maia.node-api.ready"')
              ? Deferred.succeed(ready, true)
              : Effect.void,
        ),
        spoolDiagnostics(handle.stderr, root.path(`${tag}-stderr.log`)),
      ],
      { concurrency: 2 },
    ).pipe(Effect.forkScoped);
    return ready;
  });

/** Joins the cgroup named first, then becomes the command: the same process ID. */
const JOIN_THEN_EXEC = 'echo "$$" > "$0" && exec "$@"';

const spawnNode = (root: KillRestartRoot) =>
  ChildProcess.make(
    "/bin/sh",
    [
      "-c",
      JOIN_THEN_EXEC,
      root.nodeCgroup,
      process.execPath,
      nodeBin,
      "--desktop",
      "--profile",
      PROFILE,
      "--json",
    ],
    {
      detached: false,
      env: root.environment,
      extendEnv: false,
      forceKillAfter: "5 seconds",
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    },
  );

/**
 * Starts the built `maia-node` as a person does, in its own cgroup, and
 * waits for its readiness line. Its own process alone: a kill signals that
 * process ID and nothing else, and the scope ends it if the test did not.
 */
export const startProductNode = (root: KillRestartRoot, tag: string) =>
  Effect.gen(function* () {
    const handle = yield* spawnNode(root);
    const ready = yield* spoolNodeOutput(root, tag, handle);
    yield* Deferred.await(ready).pipe(
      Effect.raceFirst(
        handle.exitCode.pipe(
          Effect.andThen(Effect.fail(new Error(`The ${tag} ended.`))),
        ),
      ),
      Effect.timeout("20 seconds"),
    );
    return handle;
  });

const cliEnvelope = Schema.Struct({
  result: Schema.Struct({ result: Schema.Unknown }),
});

/** The built CLI under this Node's profile, with `--json`. */
const cliCommand = (
  arguments_: readonly string[],
): readonly [string, ...string[]] => [
  process.execPath,
  cliBin,
  "--profile",
  PROFILE,
  "--json",
  ...arguments_,
];

/** One CLI call as a person types it: its `--json` result, or a failure that names what it printed. */
const cli = (
  root: KillRestartRoot,
  arguments_: readonly string[],
  input?: string,
) =>
  run(root.environment, cliCommand(arguments_), input).pipe(
    Effect.flatMap((output) =>
      output.code === 0
        ? Effect.succeed(output.stdout)
        : Effect.fail(
            new Error(
              `maia ${arguments_.slice(0, 3).join(" ")} exited ${String(output.code)}: ${output.stdout} ${output.stderr}`,
            ),
          ),
    ),
    Effect.map(
      (stdout) =>
        Schema.decodeUnknownSync(cliEnvelope)(JSON.parse(stdout)).result.result,
    ),
  );

const planResult = Schema.Struct({
  plan: Schema.Struct({ planId: Schema.String }),
});
const projectResult = Schema.Struct({ projectId: Schema.String });
const workspaceResult = Schema.Struct({
  items: Schema.Tuple([Schema.Struct({ id: Schema.String })]),
});
const sessionResult = Schema.Struct({
  items: Schema.Tuple([Schema.Struct({ sessionId: Schema.String })]),
});

/** Approves the stand-in Codex: plan, then apply that plan. */
const approveCodex = (root: KillRestartRoot) =>
  cli(root, ["integration", "plan", "codex"]).pipe(
    Effect.map(Schema.decodeUnknownSync(planResult)),
    Effect.flatMap(({ plan }) =>
      cli(root, ["integration", "apply", "codex", "--plan", plan.planId]),
    ),
  );

const GRANT = ["connection", "grant", "set"];

/** Adds a Codex account and grants it to the Project: preview, then confirm the preview. */
const grantCodexAccount = (root: KillRestartRoot, projectId: string) =>
  Effect.gen(function* () {
    yield* cli(root, [
      "connection",
      "create",
      "--name",
      "codex-1",
      "--harness",
      "codex-cli",
      "--root",
      "maia-managed",
    ]);
    const preview = yield* run(
      root.environment,
      cliCommand([...GRANT, "codex-1", "--project", projectId, "--dry-run"]),
    );
    yield* cli(root, [...GRANT, "--confirm-stdin"], preview.stdout);
  });

/**
 * What a person does once: approve Codex, add the repository and a Codex
 * account. Answers the Workspace the Project made.
 */
export const setUpAsPerson = (root: KillRestartRoot) =>
  Effect.gen(function* () {
    yield* approveCodex(root);
    const { projectId } = Schema.decodeUnknownSync(projectResult)(
      yield* cli(root, ["project", "register", root.path("repo")]),
    );
    yield* grantCodexAccount(root, projectId);
    const { items } = Schema.decodeUnknownSync(workspaceResult)(
      yield* cli(root, ["workspace", "list", "--project", projectId]),
    );
    return items[0].id;
  });

/** Starts a Codex Session whose first turn streams a long answer. */
export const startCodexSession = (root: KillRestartRoot, workspaceId: string) =>
  cli(root, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--harness",
    "codex-cli",
    "--text",
    "Stream a long answer.",
  ]).pipe(
    Effect.map(Schema.decodeUnknownSync(sessionResult)),
    Effect.map(({ items }) => items[0].sessionId),
  );

/** Sends the person's next message and waits until its turn ends. */
export const sendTurn = (
  root: KillRestartRoot,
  sessionId: string,
  message: string,
) =>
  cli(
    root,
    [
      "session",
      "turn",
      "send",
      "--session",
      sessionId,
      "--prompt-stdin",
      "--wait",
    ],
    message,
  );

const lines = (root: KillRestartRoot, name: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(root.path(name))).pipe(
    Effect.map((text) => text.split("\n").filter((line) => line !== "")),
    Effect.orElseSucceed((): readonly string[] => []),
  );

/** The chunks the stand-in streamed so far. */
export const streamedChunks = (root: KillRestartRoot) =>
  Effect.map(lines(root, "codex.log.emitted"), (all) => all.length);

/** The process of each stand-in turn, as it wrote it when the turn began. */
export const standInProcesses = (root: KillRestartRoot) =>
  Effect.map(lines(root, "codex.log.pids"), (all) => all.map(Number));

/** Retries `check` every 50 ms for 20 seconds; fails naming `what` after that. */
export const until = <TError, TRequirements>(
  check: Effect.Effect<boolean, TError, TRequirements>,
  what: string,
) =>
  check.pipe(
    Effect.flatMap((holds) =>
      holds ? Effect.void : Effect.fail(new Error(`Not yet: ${what}.`)),
    ),
    Effect.retry({ schedule: POLL, times: POLLS }),
  );

/** Whether a process of that ID runs; signal 0 delivers nothing. */
export const running = (processId: number) =>
  Effect.try(() => process.kill(processId, 0)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
