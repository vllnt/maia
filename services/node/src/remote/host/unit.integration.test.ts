import { existsSync, readdirSync, readFileSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import {
  Clock,
  Effect,
  FileSystem,
  Metric,
  Schedule,
  Schema,
  type Scope,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { afterAll, describe, expect } from "vitest";

import {
  captureCliOutput,
  spoolDiagnostics,
} from "../../testing/built-cli-output.js";
import { interactionTestPlatform } from "../../testing/built-interaction.js";
import { writeBuiltNodeHome } from "../../testing/built-node-environment.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../testing/fake-codex-app-server.js";
import { describeContained, reason } from "../../testing/native-host/index.js";

import { serviceDefinition } from "./plan.js";
import { renderCliLauncher, renderReleaseLaunch, renderUnit } from "./unit.js";

/**
 * The always-on Node: the built `maia-node`, laid out as an installed release
 * and run by the product's own systemd user unit, keeps a Session's turn
 * running after every client left. The unit runs in a user service manager
 * the test starts for itself, in a cgroup of its own, under a scratch home:
 * every command the test runs gets that home and runtime folder alone, and
 * the test stops before it installs anything unless that manager answers
 * with the scratch home. A stand-in Codex a person approved streams the
 * turn's answer.
 */

const nodeBundle = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBundle = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const SYSTEMD = "/usr/lib/systemd/systemd";
const SYSTEMCTL = "/usr/bin/systemctl";
/** Set, it runs the suite; CI sets it inside a unit delegated to it. */
const REQUIRED_VARIABLE = "MAIA_NODE_RUN_LINUX_HOST";
/** The subgroup of a delegated unit the suite runs in (`DelegateSubgroup=driver`). */
const DELEGATED_LEAF = "driver";
/** The prefix of every scratch folder and cgroup a run makes. */
const SCRATCH_PREFIX = "maia-always-on-";
const PROFILE = "always-on";
const UNIT = `maia-node-${PROFILE}.service`;
const RELEASE = "0.0.0-always-on-000000000000";
const RUNTIME = "node-always-on";
/** The chunks the stand-in streams, 50 ms apart, before it completes. */
const STREAMED_CHUNKS = 80;
const ANSWER = `streamed ${String(STREAMED_CHUNKS)} chunks`;
const PROMPT = "Stream a long answer.";
/**
 * How long the Node stays with no client after the turn completed, before a
 * client connects: a Node that stops some time after its last client left
 * no longer answers with the same process.
 */
const NO_CLIENT_WINDOW = "30 seconds";
const TIMEOUT_MILLISECONDS = 240_000;
const CGROUP_ROOT = "/sys/fs/cgroup";

/** Whether the suite runs here, and why not. */
type SuiteGate = {
  readonly mode: "fail" | "run" | "skip";
  readonly reason?: string;
};

/**
 * The suite starts a user service manager in a cgroup beside its own, so it
 * runs when asked to and from the leaf of a delegated unit alone: it never
 * writes to a slice of the account's own service manager.
 */
const suiteGate = (host: {
  /** `/proc/self/cgroup` of the test process. */
  readonly cgroup: string;
  readonly required: boolean;
  readonly systemd: boolean;
}): SuiteGate => {
  if (!host.required) {
    return { mode: "skip", reason: `${REQUIRED_VARIABLE} is unset` };
  }
  if (!host.systemd) {
    return {
      mode: "skip",
      reason: `this host has no ${SYSTEMD} and ${SYSTEMCTL}`,
    };
  }
  const own = host.cgroup.trim().replace(/^0::/u, "");
  return basename(own) === DELEGATED_LEAF &&
    /\.(?:scope|service)$/u.test(basename(dirname(own)))
    ? { mode: "run" }
    : {
        mode: "fail",
        reason: `the suite runs only in the '${DELEGATED_LEAF}' subgroup of a delegated unit (systemd-run -p Delegate=yes -p DelegateSubgroup=${DELEGATED_LEAF}), not in '${own}'`,
      };
};

const ownCgroup = (): string => {
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return "";
  }
};

const gate = suiteGate({
  cgroup: ownCgroup(),
  required: process.env[REQUIRED_VARIABLE] !== undefined,
  systemd: existsSync(SYSTEMD) && existsSync(SYSTEMCTL),
});

/** The variables a command gets, and nothing else. */
type Environment = Readonly<Record<string, string>>;

/** Where a command runs: the scratch folder, and the environment it gets there. */
type Target = { readonly base: string; readonly environment: Environment };

/** Every folder of one run, under one scratch folder. */
type Rig = {
  readonly base: string;
  /** What the test's CLI calls get: the installed CLI's home and runtime folder. */
  readonly cliEnvironment: Environment;
  /** What the run's service manager gets, and so the Node's unit. */
  readonly managerEnvironment: Environment;
  readonly path: (name: string) => string;
  /** The Node's state folder, as its unit sets it. */
  readonly stateHome: string;
};

/** Retries `check` every 50 ms for `seconds`; fails naming `what` after that. */
const until = <TError, TRequirements>(
  check: Effect.Effect<boolean, TError, TRequirements>,
  what: string,
  seconds = 30,
) =>
  check.pipe(
    Effect.flatMap((holds) =>
      holds ? Effect.void : Effect.fail(new Error(`Not yet: ${what}.`)),
    ),
    Effect.retry({
      schedule: Schedule.spaced("50 millis"),
      times: seconds * 20,
    }),
  );

/**
 * Refuses an environment whose home or runtime folder is not in the run's
 * scratch folder, and a scratch folder outside `~/.cache`, before anything
 * runs with it.
 */
const requireScratch = (base: string, environment: Environment) => {
  const inside = (path: string | undefined) =>
    path?.startsWith(`${base}/`) === true;
  return base.startsWith(join(homedir(), ".cache", SCRATCH_PREFIX)) &&
    inside(environment.HOME) &&
    inside(environment.XDG_RUNTIME_DIR)
    ? Effect.void
    : Effect.die(
        new Error(
          "The always-on test runs commands only with a scratch HOME and XDG_RUNTIME_DIR.",
        ),
      );
};

/** Runs one command to its end with `environment` alone. */
const run = (
  { base, environment }: Target,
  [command, ...arguments_]: readonly [string, ...string[]],
  input?: string,
) =>
  requireScratch(base, environment).pipe(
    Effect.andThen(
      ChildProcess.make(command, arguments_, {
        env: environment,
        extendEnv: false,
        forceKillAfter: "5 seconds",
        stderr: "pipe",
        stdin: input === undefined ? "ignore" : Stream.make(Buffer.from(input)),
        stdout: "pipe",
      }),
    ),
    Effect.flatMap((handle) =>
      Effect.all(
        [
          captureCliOutput(handle.stdout, `${command} stdout`),
          captureCliOutput(handle.stderr, `${command} stderr`),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ),
    ),
    Effect.map(([stdout, stderr, code]) => ({
      code: Number(code),
      stderr,
      stdout,
    })),
    Effect.scoped,
    Effect.timeout("60 seconds"),
  );

/** One `systemctl --user` call to the run's own service manager. */
const systemctl = (rig: Rig, arguments_: readonly string[]) =>
  run({ base: rig.base, environment: rig.managerEnvironment }, [
    SYSTEMCTL,
    "--user",
    ...arguments_,
  ]);

/** One call of the installed CLI, as a person on the host makes it. */
const cli = (rig: Rig, arguments_: readonly string[], input?: string) =>
  run(
    { base: rig.base, environment: rig.cliEnvironment },
    [
      rig.path("maia/current/bin/maia"),
      "--profile",
      PROFILE,
      "--json",
      ...arguments_,
    ],
    input,
  ).pipe(
    Effect.flatMap((output) =>
      output.code === 0
        ? Effect.succeed(output.stdout)
        : Effect.fail(
            new Error(
              `maia ${arguments_.slice(0, 3).join(" ")} exited ${String(output.code)}: ${output.stdout} ${output.stderr}`,
            ),
          ),
    ),
  );

/** The stand-in `codex`: the fake app server in its streaming mode. */
const standInCodex = (path: Rig["path"]) =>
  `#!/bin/sh\nexec '${process.execPath}' '${path("codex.mjs")}' '${path("codex.log")}' stream "$@"\n`;

/**
 * The installed layout the unit runs: the release's entry script and CLI
 * launcher as the installer renders them, its bundle and runtime linked to
 * this checkout's build, the `current` link, and the unit itself. A drop-in
 * sends the Node's output to a file of the run instead of the host's journal.
 */
const installRelease = (rig: Rig) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = rig.path("maia");
    const service = serviceDefinition({
      home: rig.path("home"),
      pathDirectories: [rig.path("bin")],
      profile: PROFILE,
      releaseId: RELEASE,
      root,
      runtimeId: RUNTIME,
    });
    const release = join(root, "versions", RELEASE);
    const [runtime = "", bundle = ""] = service.execStart;
    yield* Effect.forEach(
      [
        join(release, "bin"),
        dirname(runtime),
        service.workingDirectory,
        dirname(service.unitPath),
      ],
      (folder) => fs.makeDirectory(folder, { recursive: true }),
    );
    yield* fs.makeDirectory(join(root, "run"), { mode: 0o700 });
    yield* fs.symlink(process.execPath, runtime);
    yield* fs.symlink(nodeBundle, bundle);
    yield* fs.writeFileString(
      join(release, "launch"),
      renderReleaseLaunch(service),
      { mode: 0o755 },
    );
    yield* fs.writeFileString(
      join(release, "bin", "maia"),
      renderCliLauncher({ cli: cliBundle, runtime }),
      { mode: 0o755 },
    );
    yield* fs.symlink(release, join(root, "current"));
    yield* fs.writeFileString(
      service.unitPath,
      renderUnit(service, "Maia Node always-on test"),
    );
    yield* fs.makeDirectory(`${service.unitPath}.d`);
    yield* fs.writeFileString(
      `${service.unitPath}.d/output.conf`,
      `[Service]\nStandardOutput=append:${rig.path("units.log")}\nStandardError=inherit\n`,
    );
    yield* Effect.sync(() => writeBuiltNodeHome(root));
  });

/** A repository with one commit, for the Project the Session works in. */
const createRepository = (rig: Rig) =>
  Effect.forEach(
    [
      ["init", "-q", "-b", "main"],
      [
        "-c",
        "user.email=test@example.com",
        "-c",
        "user.name=Test",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      ],
    ],
    (arguments_) =>
      run({ base: rig.base, environment: rig.cliEnvironment }, [
        "/usr/bin/git",
        "-C",
        rig.path("repo"),
        ...arguments_,
      ]),
    { discard: true },
  );

/**
 * A scratch folder under `~/.cache`, which a Linux Node accepts for Codex
 * (Codex's sandbox hides /tmp), with the home, the runtime folder and the
 * manager's configuration, the stand-in on the unit's PATH, the installed
 * release and a repository. `owner` names the test process, so a later run
 * removes the folder once that process has ended. The scope removes it.
 */
const createRig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const parent = join(homedir(), ".cache");
  yield* fs.makeDirectory(parent, { recursive: true });
  const base = yield* fs.makeTempDirectoryScoped({
    directory: parent,
    prefix: SCRATCH_PREFIX,
  });
  const path = (name: string) => join(base, name);
  yield* fs.writeFileString(path("owner"), String(process.pid));
  const home = path("home");
  const path_ = `${dirname(process.execPath)}:/usr/bin:/bin`;
  const managerEnvironment = {
    ["HOME"]: home,
    ["LANG"]: "C.UTF-8",
    ["PATH"]: path_,
    ["XDG_CONFIG_HOME"]: join(home, ".config"),
    ["XDG_RUNTIME_DIR"]: path("run"),
  };
  const rig: Rig = {
    base,
    cliEnvironment: {
      ...managerEnvironment,
      ["XDG_RUNTIME_DIR"]: path("maia/run"),
    },
    managerEnvironment,
    path,
    stateHome: path(`maia/profiles/${PROFILE}/state`),
  };
  yield* Effect.forEach(
    [join(home, ".config/systemd"), path("bin"), path("repo")],
    (folder) => fs.makeDirectory(folder, { recursive: true }),
  );
  yield* fs.makeDirectory(path("run"), { mode: 0o700 });
  yield* fs.writeFileString(path("codex.mjs"), FAKE_CODEX_APP_SERVER_SOURCE);
  yield* fs.writeFileString(path("bin/codex"), standInCodex(path), {
    mode: 0o755,
  });
  yield* installRelease(rig);
  yield* createRepository(rig);
  return rig;
});

/** Removes a cgroup and the cgroups under it, deepest first. */
const removeTree = (
  group: string,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const names = yield* fs.readDirectory(group);
    yield* Effect.forEach(names, (name) =>
      fs
        .stat(join(group, name))
        .pipe(
          Effect.flatMap((info) =>
            info.type === "Directory"
              ? removeTree(join(group, name))
              : Effect.void,
          ),
        ),
    );
    yield* Effect.tryPromise(() => rmdir(group));
  }).pipe(Effect.ignore);

/**
 * Kills every process left in a cgroup and its subtree, waits until the
 * cgroup empties, and removes it.
 */
const removeCgroup = (group: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs.writeFileString(join(group, "cgroup.kill"), "1").pipe(
      Effect.andThen(
        until(
          Effect.map(fs.readFileString(join(group, "cgroup.events")), (text) =>
            text.split("\n").includes("populated 0"),
          ),
          "the cgroup empties",
          10,
        ),
      ),
      Effect.ignore,
      Effect.andThen(removeTree(group)),
    ),
  );

/** The cgroup the test runs in has this parent: the delegated unit's own. */
const managerParent = FileSystem.FileSystem.use((fs) =>
  Effect.map(fs.readFileString("/proc/self/cgroup"), (own) =>
    join(CGROUP_ROOT, dirname(own.trim().replace(/^0::/u, ""))),
  ),
);

/**
 * A cgroup of the run's own beside the test's, in the delegated unit the
 * gate requires, so the run's service manager can own one.
 */
const createManagerCgroup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const parent = yield* managerParent;
  yield* fs
    .writeFileString(`${parent}/cgroup.subtree_control`, "+cpu +memory +pids")
    .pipe(Effect.ignore);
  const group = yield* fs.makeTempDirectory({
    directory: parent,
    prefix: SCRATCH_PREFIX,
  });
  yield* Effect.addFinalizer(() => removeCgroup(group));
  return group;
});

/** Joins the cgroup named first, then becomes the command: the same process ID. */
const JOIN_THEN_EXEC = 'echo "$$" > "$0" && exec "$@"';

/** Opens the folders a service manager seals in its runtime folder `runtime`, so the scratch folder can go. */
const unseal = (runtime: string) =>
  FileSystem.FileSystem.use((fs) => {
    const sealed = join(runtime, "systemd/inaccessible");
    return fs.readDirectory(sealed).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(names, (name) => fs.chmod(join(sealed, name), 0o700)),
      ),
      Effect.andThen(fs.chmod(sealed, 0o700)),
      Effect.ignore,
    );
  });

/**
 * Starts the run's user service manager in a cgroup of its own, as a login
 * does, and waits until it runs. The run stops unless `show-environment`
 * names the scratch home, so every later request reaches this manager alone.
 * It stays in the test's process group, so an interrupt of the run reaches
 * it too. `stop` ends it as a logout does, which stops its units; the scope
 * stops it too.
 */
const startManager = (rig: Rig, login: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* requireScratch(rig.base, rig.managerEnvironment);
    const group = yield* createManagerCgroup;
    const log = rig.path(`manager-${String(login)}.log`);
    const handle = yield* ChildProcess.make(
      "/bin/sh",
      ["-c", JOIN_THEN_EXEC, `${group}/cgroup.procs`, SYSTEMD, "--user"],
      {
        detached: false,
        env: rig.managerEnvironment,
        extendEnv: false,
        forceKillAfter: "30 seconds",
        stderr: "pipe",
        stdin: "ignore",
        stdout: "ignore",
      },
    );
    yield* spoolDiagnostics(handle.stderr, log).pipe(Effect.forkScoped);
    const stop = handle
      .kill({ killSignal: "SIGTERM" })
      .pipe(
        Effect.andThen(handle.exitCode),
        Effect.timeout("40 seconds"),
        Effect.ignore,
        Effect.andThen(unseal(rig.path("run"))),
      );
    yield* Effect.addFinalizer(() => stop);
    yield* until(
      Effect.map(systemctl(rig, ["is-system-running"]), ({ stdout }) =>
        ["degraded", "running"].includes(stdout.trim()),
      ),
      "the run's service manager runs",
    ).pipe(
      Effect.catch(() =>
        fs.readFileString(log).pipe(
          Effect.orElseSucceed(() => ""),
          Effect.flatMap((text) =>
            Effect.fail(
              new Error(`The run's service manager did not run: ${text}`),
            ),
          ),
        ),
      ),
    );
    const { stdout } = yield* systemctl(rig, ["show-environment"]);
    if (
      !stdout.split("\n").includes(`HOME=${rig.managerEnvironment.HOME ?? ""}`)
    ) {
      return yield* Effect.die(
        new Error("The service manager that answered is not the run's own."),
      );
    }
    return { stop };
  });

/** The process the service manager runs as the Node's main process; 0 while none runs. */
const mainProcess = (rig: Rig) =>
  Effect.map(
    systemctl(rig, ["show", "--property=MainPID", "--value", UNIT]),
    ({ stdout }) => Number(stdout.trim()),
  );

/** Whether a process of that ID runs; never signals a group, so 0 and below are no process. */
const isRunning = (pid: number) =>
  Number.isSafeInteger(pid) &&
  pid > 0 &&
  Effect.runSync(
    Effect.try(() => process.kill(pid, 0)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    ),
  );

/** Kills the Node's main process as a crash does, once one runs; answers its ID. */
const crashNode = (rig: Rig) =>
  Effect.gen(function* () {
    yield* until(
      Effect.map(mainProcess(rig), (pid) => pid > 0),
      "the Node runs",
    );
    const pid = yield* mainProcess(rig);
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      return yield* Effect.die(
        new Error(`No Node process to kill: ${String(pid)}.`),
      );
    }
    yield* Effect.sync(() => process.kill(pid, "SIGKILL"));
    return pid;
  });

/**
 * Removes what an interrupted run left: every `maia-always-on-*` cgroup in
 * the delegated unit, its processes killed first, and every scratch folder
 * whose `owner` process has ended. A folder that names no owner stays.
 */
const sweepStale = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const parent = yield* managerParent;
  const groups = yield* fs.readDirectory(parent);
  yield* Effect.forEach(
    groups.filter((name) => name.startsWith(SCRATCH_PREFIX)),
    (name) => removeCgroup(join(parent, name)),
  );
  const cache = join(homedir(), ".cache");
  const folders = yield* fs.readDirectory(cache);
  yield* Effect.forEach(
    folders.filter((name) => name.startsWith(SCRATCH_PREFIX)),
    (name) =>
      fs.readFileString(join(cache, name, "owner")).pipe(
        Effect.flatMap((owner) =>
          isRunning(Number(owner))
            ? Effect.void
            : unseal(join(cache, name, "run")).pipe(
                Effect.andThen(
                  fs.remove(join(cache, name), { recursive: true }),
                ),
              ),
        ),
        Effect.ignore,
      ),
  );
}).pipe(Effect.ignore);

const decodeDescriptor = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ lifecycle: Schema.String, pid: Schema.Number }),
  ),
);

/**
 * Waits until the unit's main process announced itself ready in its
 * connection descriptor: what the Node writes for its clients, read as a
 * file, so no client connects.
 */
const nodeReady = (rig: Rig) =>
  until(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const pid = yield* mainProcess(rig);
      const runtime = rig.path("maia/run/maia");
      const folders = yield* fs.readDirectory(runtime);
      const descriptors = yield* Effect.forEach(folders, (folder) =>
        fs
          .readFileString(join(runtime, folder, "connection.json"))
          .pipe(Effect.map(decodeDescriptor), Effect.option),
      );
      return (
        pid !== 0 &&
        descriptors.some(
          (descriptor) =>
            descriptor._tag === "Some" &&
            descriptor.value.pid === pid &&
            descriptor.value.lifecycle === "ready",
        )
      );
    }).pipe(Effect.orElseSucceed(() => false)),
    "the Node is ready",
    60,
  );

const lines = (rig: Rig, name: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(rig.path(name))).pipe(
    Effect.map((text) => text.split("\n").filter((line) => line !== "")),
    Effect.orElseSucceed((): readonly string[] => []),
  );

/** The chunks the stand-in streamed so far, in the order it streamed them. */
const streamedChunks = (rig: Rig) =>
  Effect.map(lines(rig, "codex.log.emitted"), (all) => all.map(Number));

/** One line per stand-in process a turn started. */
const standInProcesses = (rig: Rig) =>
  Effect.map(lines(rig, "codex.log.pids"), (all) => all.length);

const envelope = Schema.decodeUnknownSync(
  Schema.Struct({ result: Schema.Struct({ result: Schema.Unknown }) }),
);
const resultOf = (stdout: string): unknown =>
  envelope(JSON.parse(stdout)).result.result;
const decodePlan = Schema.decodeUnknownSync(
  Schema.Struct({ plan: Schema.Struct({ planId: Schema.String }) }),
);
const decodeProject = Schema.decodeUnknownSync(
  Schema.Struct({ projectId: Schema.String }),
);
const decodeItems = Schema.decodeUnknownSync(
  Schema.Struct({
    items: Schema.Tuple([
      Schema.Struct({
        id: Schema.optional(Schema.String),
        sessionId: Schema.optional(Schema.String),
      }),
    ]),
  }),
);
const GRANT = ["connection", "grant", "set"];

/** What a person does once: approve Codex, add the repository and a Codex account. Answers the Workspace. */
const setUpAsPerson = (rig: Rig) =>
  Effect.gen(function* () {
    const { plan } = decodePlan(
      resultOf(yield* cli(rig, ["integration", "plan", "codex"])),
    );
    yield* cli(rig, ["integration", "apply", "codex", "--plan", plan.planId]);
    const { projectId } = decodeProject(
      resultOf(yield* cli(rig, ["project", "register", rig.path("repo")])),
    );
    yield* cli(rig, [
      "connection",
      "create",
      "--name",
      "codex-1",
      "--harness",
      "codex-cli",
      "--root",
      "maia-managed",
    ]);
    const preview = yield* cli(rig, [
      ...GRANT,
      "codex-1",
      "--project",
      projectId,
      "--dry-run",
    ]);
    yield* cli(rig, [...GRANT, "--confirm-stdin"], preview);
    const { items } = decodeItems(
      resultOf(yield* cli(rig, ["workspace", "list", "--project", projectId])),
    );
    return items[0].id ?? "";
  });

/** Starts a Codex Session whose first turn streams; the CLI ends once the Node took it. */
const startSession = (rig: Rig, workspaceId: string) =>
  cli(rig, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--harness",
    "codex-cli",
    "--text",
    PROMPT,
  ]).pipe(
    Effect.map(
      (stdout) => decodeItems(resultOf(stdout)).items[0].sessionId ?? "",
    ),
  );

/**
 * How long a read waits for the Node's own database work, such as the log
 * recovery after a kill, before it reports a lock error.
 */
const DATABASE_WAIT_MILLISECONDS = 10_000;

/** Reads the Node's database as an operator would, through a connection that cannot write. */
const readDatabase = <TValue>(
  rig: Rig,
  read: (database: DatabaseSync) => TValue,
) =>
  Effect.sync(() => {
    const state = join(rig.stateHome, "maia/state");
    const [profile = ""] = readdirSync(state);
    const database = new DatabaseSync(join(state, profile, "maia.sqlite"), {
      readOnly: true,
      timeout: DATABASE_WAIT_MILLISECONDS,
    });
    try {
      return read(database);
    } finally {
      database.close();
    }
  });

/** The Session's turns in order, and whether a restart resumed each. */
const sessionTurns = (rig: Rig, sessionId: string) =>
  readDatabase(rig, (database) =>
    database
      .prepare(
        `SELECT input_text AS input, response_text AS response, state,
           resume_text IS NOT NULL AS resumed
         FROM session_turns WHERE session_id = ? ORDER BY sequence`,
      )
      .all(sessionId)
      .map((row) => ({ ...row })),
  );

/** Codex's permits in issue order: how each ended. */
const codexPermits = (rig: Rig) =>
  readDatabase(rig, (database) =>
    database
      .prepare(
        `SELECT state, coalesce(terminal_reason, 'open') AS reason
         FROM integration_authorization_permits
         WHERE integration = 'codex' ORDER BY sequence`,
      )
      .all()
      .map((row) => ({ ...row })),
  );

/** Waits, with no client, until the Node recorded the Session's turns as completed. */
const turnsCompleted = (rig: Rig, sessionId: string, count: number) =>
  until(
    Effect.map(
      sessionTurns(rig, sessionId).pipe(
        Effect.orElseSucceed((): readonly Record<string, unknown>[] => []),
      ),
      (turns) =>
        turns.length === count &&
        turns.every(({ state }) => state === "completed"),
    ),
    "the turn completes on the Node",
    60,
  );

const decodeFrame = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.optional(
      Schema.Struct({
        records: Schema.optional(
          Schema.Array(
            Schema.Struct({
              item: Schema.optional(
                Schema.Struct({
                  kind: Schema.String,
                  text: Schema.optional(Schema.String),
                }),
              ),
              resumed: Schema.optional(Schema.String),
              sequence: Schema.Number,
              status: Schema.optional(Schema.String),
              type: Schema.String,
            }),
          ),
        ),
      }),
    ),
    kind: Schema.String,
  }),
);

/**
 * What a client that connects now sees of the Session: `session attach
 * --no-follow` replays its stream up to the present and ends. The frames'
 * kinds, and the stream's records in the order the Node sent them.
 */
const attachLater = (rig: Rig, sessionId: string) =>
  Effect.map(
    cli(rig, ["session", "attach", sessionId, "--no-follow"]),
    (stdout) => {
      const frames = stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => decodeFrame(JSON.parse(line)));
      return {
        kinds: [...new Set(frames.map(({ kind }) => kind))],
        records: frames.flatMap(({ data }) => data?.records ?? []),
      };
    },
  );

type Seen = Effect.Success<ReturnType<typeof attachLater>>;

/** The parts of the replayed stream the claim is about. */
const outputOf = ({ kinds, records }: Seen) => ({
  answers: records
    .filter(
      ({ item, type }) => type === "item.completed" && item?.kind === "message",
    )
    .map(({ item, status }) => ({ status, text: item?.text })),
  inOrder: records.every(
    ({ sequence }, index) =>
      index === 0 || sequence > (records[index - 1]?.sequence ?? 0),
  ),
  kinds,
  turnsCompleted: records
    .filter(({ type }) => type === "turn.completed")
    .map(({ status }) => status),
  turnsStarted: records
    .filter(({ type }) => type === "turn.started")
    .map(({ resumed }) => resumed ?? "first start"),
});

const EVERY_CHUNK = Array.from(
  { length: STREAMED_CHUNKS },
  (_, index) => index + 1,
);

/** The rig, its manager in a cgroup of its own, the Node unit enabled and running, and the person's setup. */
const startedRig = Effect.gen(function* () {
  yield* sweepStale;
  const rig = yield* createRig;
  const manager = yield* startManager(rig, 1);
  const enabled = yield* systemctl(rig, ["enable", "--now", UNIT]);
  if (enabled.code !== 0) {
    return yield* Effect.fail(
      new Error(
        `enable ${UNIT} exited ${String(enabled.code)}: ${enabled.stderr}`,
      ),
    );
  }
  yield* nodeReady(rig);
  const workspaceId = yield* setUpAsPerson(rig);
  return { manager, rig, workspaceId };
});

/** Runs a case in a scope, on the platform the built Node and CLI need. */
const live = <TValue, TError>(
  effect: Effect.Effect<
    TValue,
    TError,
    ChildProcessSpawner | FileSystem.FileSystem | Scope.Scope
  >,
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(interactionTestPlatform),
    Effect.provideService(Metric.MetricRegistry, new Map()),
  );

describe("whether the always-on suite runs", () => {
  const delegated = "0::/user.slice/run-u7.service/driver\n";
  it("skips without MAIA_NODE_RUN_LINUX_HOST, wherever the test runs", () => {
    expect(
      suiteGate({ cgroup: delegated, required: false, systemd: true }),
    ).toEqual({ mode: "skip", reason: "MAIA_NODE_RUN_LINUX_HOST is unset" });
  });
  it("skips on a host without systemd, and says why", () => {
    expect(
      suiteGate({ cgroup: delegated, required: true, systemd: false }),
    ).toEqual({
      mode: "skip",
      reason:
        "this host has no /usr/lib/systemd/systemd and /usr/bin/systemctl",
    });
  });
  it("fails outside the leaf of a delegated unit, so it writes to no user slice", () => {
    expect(
      [
        "0::/user.slice/user-1000.slice/session-3.scope\n",
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/driver\n",
        "0::/user.slice/run-u7.service\n",
      ].map(
        (cgroup) => suiteGate({ cgroup, required: true, systemd: true }).mode,
      ),
    ).toEqual(["fail", "fail", "fail"]);
  });
  it("runs in the leaf of a delegated unit", () => {
    expect(
      suiteGate({ cgroup: delegated, required: true, systemd: true }),
    ).toEqual({ mode: "run" });
    expect(
      suiteGate({
        cgroup: "0::/user.slice/run-u7.scope/driver\n",
        required: true,
        systemd: true,
      }),
    ).toEqual({ mode: "run" });
  });
});

const SUITE = "A Node run by its user service with no client attached";
type Suite = (name: string, factory: () => void) => void;
const suite: Suite = (name, factory) => {
  if (gate.mode === "skip") {
    describe.skip(`${name} (skipped: ${gate.reason ?? ""})`, factory);
    return;
  }
  if (gate.mode === "fail") {
    describe(name, () => {
      it("needs the leaf of a delegated unit", () => {
        throw new Error(gate.reason);
      });
    });
    return;
  }
  describeContained(
    `${name}${reason === undefined ? "" : ` (skipped: ${reason})`}`,
    () => {
      afterAll(() =>
        Effect.runPromise(
          sweepStale.pipe(Effect.provide(interactionTestPlatform)),
        ),
      );
      factory();
    },
  );
};

suite(SUITE, () => {
  it.live(
    "finishes a turn after every client left, and a client that connects later sees it whole, once and in order",
    () =>
      live(
        Effect.gen(function* () {
          const { rig, workspaceId } = yield* startedRig;
          const node = yield* mainProcess(rig);
          const sessionId = yield* startSession(rig, workspaceId);
          const left = yield* Clock.currentTimeMillis;
          const atDisconnect = (yield* streamedChunks(rig)).length;

          yield* turnsCompleted(rig, sessionId, 1);
          const completed = yield* Clock.currentTimeMillis;
          yield* Effect.sleep(NO_CLIENT_WINDOW);

          const reconnected = yield* Clock.currentTimeMillis;
          const seen = yield* attachLater(rig, sessionId);
          const shown = yield* Clock.currentTimeMillis;
          yield* Effect.logInfo("always-on", {
            disconnectToCompletionMilliseconds: completed - left,
            reconnectToOutputMilliseconds: shown - reconnected,
          });

          expect({
            chunks: yield* streamedChunks(rig),
            fenced: (yield* codexPermits(rig)).filter(
              ({ reason: ended }) => ended === "cleanup_unknown",
            ),
            midTurnAtDisconnect: atDisconnect < STREAMED_CHUNKS,
            node: yield* mainProcess(rig),
            output: outputOf(seen),
            standIns: yield* standInProcesses(rig),
            turns: yield* sessionTurns(rig, sessionId),
          }).toEqual({
            chunks: EVERY_CHUNK,
            fenced: [],
            midTurnAtDisconnect: true,
            node,
            output: {
              answers: [{ status: "completed", text: ANSWER }],
              inOrder: true,
              kinds: ["attached", "records", "synchronized"],
              turnsCompleted: ["completed"],
              turnsStarted: ["first start"],
            },
            standIns: 1,
            turns: [
              {
                input: PROMPT,
                response: ANSWER,
                resumed: 0,
                state: "completed",
              },
            ],
          });
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );

  it.live(
    "restarts a killed Node with no client attached, resumes the cut turn, and starts the Node again at the next login",
    () =>
      live(
        Effect.gen(function* () {
          const { manager, rig, workspaceId } = yield* startedRig;
          const sessionId = yield* startSession(rig, workspaceId);
          yield* until(
            Effect.map(streamedChunks(rig), (all) => all.length >= 10),
            "the turn streams",
          );
          const killed = yield* crashNode(rig);
          const atKill = (yield* streamedChunks(rig)).length;
          yield* until(
            Effect.map(mainProcess(rig), (pid) => pid !== 0 && pid !== killed),
            "the service manager starts the Node again",
          );
          yield* turnsCompleted(rig, sessionId, 1);

          yield* manager.stop;
          yield* startManager(rig, 2);
          yield* nodeReady(rig);
          const afterLogin = yield* mainProcess(rig);
          const seen = yield* attachLater(rig, sessionId);

          expect({
            fenced: (yield* codexPermits(rig)).filter(
              ({ reason: ended }) => ended === "cleanup_unknown",
            ),
            midTurnAtKill: atKill < STREAMED_CHUNKS,
            nodeAfterLogin: afterLogin !== 0,
            output: outputOf(seen),
            turns: yield* sessionTurns(rig, sessionId),
          }).toEqual({
            fenced: [],
            midTurnAtKill: true,
            nodeAfterLogin: true,
            output: {
              answers: [
                { status: "incomplete", text: "" },
                { status: "completed", text: ANSWER },
              ],
              inOrder: true,
              kinds: ["attached", "records", "synchronized"],
              turnsCompleted: ["completed"],
              turnsStarted: ["first start", "node_restart"],
            },
            turns: [
              {
                input: PROMPT,
                response: ANSWER,
                resumed: 1,
                state: "completed",
              },
            ],
          });
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );
});
