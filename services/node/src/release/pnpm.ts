import { join } from "node:path";

import { Config, type Duration, Effect, FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { runProcess } from "./child-process.js";
import { quoted, refuse } from "./layout.js";
import { failedTo } from "./store.js";

export const NPM_REGISTRY = "https://registry.npmjs.org/";

/** The folder in staging that stands in for the user's home while pnpm runs. */
export const PNPM_HOME_DIRECTORY = ".maia-pnpm";

const INSTALL_DEADLINE = "10 minutes";

/** The settings of the staging project: npm's registry and no scripts, nothing the user chose. */
const PROJECT_SETTINGS = `registry=${NPM_REGISTRY}\nignore-scripts=true\naudit=false\nfund=false\n`;

const PGREP = "/usr/bin/pgrep";
const PROBE_DEADLINE = "30 seconds";

/**
 * The install names its directory in `--dir`, though it also runs there, so
 * the process list shows which directory a running pnpm belongs to.
 */
const installArguments = (staging: string): readonly string[] => [
  "install",
  "--frozen-lockfile",
  "--ignore-scripts",
  "--ignore-pnpmfile",
  "--package-import-method=clone-or-copy",
  `--registry=${NPM_REGISTRY}`,
  "--dir",
  staging,
];

const environmentFor = (staging: string) =>
  Config.String("PATH").pipe(
    Effect.orDie,
    Effect.map((path) => {
      const home = join(staging, PNPM_HOME_DIRECTORY);
      return {
        ["CI"]: "true",
        ["HOME"]: home,
        ["NPM_CONFIG_GLOBALCONFIG"]: join(home, "npmrc"),
        ["NPM_CONFIG_USERCONFIG"]: join(staging, ".npmrc"),
        ["PATH"]: path,
        ["XDG_CACHE_HOME"]: join(home, "cache"),
        ["XDG_CONFIG_HOME"]: join(home, "config"),
        ["XDG_DATA_HOME"]: join(home, "data"),
        ["XDG_STATE_HOME"]: join(home, "state"),
      };
    }),
  );

/**
 * Runs pnpm in `staging` with a home of its own and nothing else from the
 * user's environment. pnpm 11 reads global settings and a global hook file
 * from the home, so a user's registry override or hook would otherwise run
 * inside the install; this keeps them out.
 */
export const runPnpm = (
  staging: string,
  arguments_: readonly string[],
  deadline: Duration.Input = INSTALL_DEADLINE,
) =>
  Effect.gen(function* () {
    return yield* runProcess(
      "pnpm",
      ChildProcess.make("pnpm", arguments_, {
        cwd: staging,
        env: yield* environmentFor(staging),
        extendEnv: false,
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      }),
      deadline,
    );
  });

/**
 * The real path of a staging directory. The install names it to pnpm and
 * recovery searches for it, so both use this one spelling: a home reached
 * through a link (`/tmp` for `/private/tmp`) must not hide a running pnpm.
 */
const canonicalOf = (staging: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.realPath(staging)).pipe(
    Effect.mapError(failedTo("resolve the staging directory")),
  );

/** An extended regular expression for the command line of a pnpm run on `staging`, and on no other directory. */
const commandLineOf = (staging: string): string =>
  `(^| )--dir ${staging.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)}( |$)`;

/**
 * Proves that no pnpm of an earlier install still runs in `staging`. A dead
 * installer does not stop its pnpm: the child can outlive it and keep writing
 * into the directory the next install removes. This command runs without a
 * Node, so the Node's process manager does not exist here; the process list is
 * the evidence. It covers the pnpm process and any shim that passes `--dir`
 * on. A process list the command cannot read proves nothing, so that refuses
 * too.
 */
export const requireNoLivePnpm = (staging: string) =>
  canonicalOf(staging).pipe(
    Effect.flatMap((directory) =>
      runProcess(
        "pgrep",
        ChildProcess.make(PGREP, ["-f", "--", commandLineOf(directory)], {
          env: {},
          extendEnv: false,
          stderr: "pipe",
          stdin: "ignore",
          stdout: "pipe",
        }),
        PROBE_DEADLINE,
      ),
    ),
    Effect.flatMap(({ exitCode, stdout }) => {
      if (exitCode === 1) return Effect.void;
      return Effect.fail(
        exitCode === 0
          ? refuse(
              `An earlier install is still running in ${quoted(staging)} (process ${stdout.trim().split("\n")[0] ?? ""}); wait for it to finish or stop it, then run this again. Nothing was changed.`,
              true,
            )
          : makeNodeRuntimeError(
              "release_failed",
              `Could not check whether an earlier install still runs in ${quoted(staging)}: the process list is unavailable (pgrep exit ${String(exitCode)}). Nothing was changed.`,
            ),
      );
    }),
  );

/**
 * Proves the pnpm that runs in `staging` is the release's. A newer pnpm
 * downloads the one the project's `packageManager` names first, so this
 * check has the install's deadline, and a failed run names pnpm's error.
 */
const requireVersion = (staging: string, expected: string) =>
  runPnpm(staging, ["--version"]).pipe(
    Effect.filterOrFail(
      ({ exitCode, stdout }) => exitCode === 0 && stdout.trim() === expected,
      ({ exitCode, stderr, stdout }) =>
        refuse(
          exitCode === 0
            ? `This release was tested with pnpm ${expected}; the pnpm on PATH reports ${quoted(stdout.trim())}. Install pnpm ${expected} and try again.`
            : `This release was tested with pnpm ${expected}; the pnpm on PATH could not run it (exit ${String(exitCode)}): ${stderr.trim().slice(-300)}. Install pnpm ${expected} and try again.`,
        ),
    ),
  );

const prepare = (staging: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem
      .makeDirectory(join(staging, PNPM_HOME_DIRECTORY), { mode: 0o700 })
      .pipe(Effect.mapError(failedTo("create the pnpm home")));
    yield* fileSystem
      .writeFileString(join(staging, ".npmrc"), PROJECT_SETTINGS, {
        flag: "wx",
        mode: 0o600,
      })
      .pipe(Effect.mapError(failedTo("write the pnpm settings")));
  });

/**
 * The frozen install of the project in `staging`: the pnpm version the
 * build that tested the release used, no scripts, no hooks, npm's registry,
 * and a store and home of its own that the install removes once pnpm
 * finishes.
 */
export const runPnpmInstall = (staging: string, expectedVersion: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* canonicalOf(staging);
    yield* prepare(directory);
    yield* requireVersion(directory, expectedVersion);
    const result = yield* runPnpm(directory, installArguments(directory));
    if (result.exitCode !== 0) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "release_failed",
          `pnpm could not install the frozen tree (exit ${String(result.exitCode)}): ${(result.stderr.trim() || result.stdout.trim()).slice(-600)}`,
        ),
      );
    }
    yield* fileSystem
      .remove(join(directory, PNPM_HOME_DIRECTORY), {
        force: true,
        recursive: true,
      })
      .pipe(Effect.mapError(failedTo("remove the pnpm home")));
  });
