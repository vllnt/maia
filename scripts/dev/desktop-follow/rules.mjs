import { createHash } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";

/**
 * @typedef {Readonly<{ builtAt: number; commit: string; name: string; tree: string }>} Release
 * @typedef {{ code?: number | undefined; commit: string; exitedAt?: number; pid: number; readyAt?: number; signal?: string | undefined; startedAt: number; stopped?: boolean; tree: string; unknown?: boolean }} Launch
 * @typedef {Readonly<{ at: number; commit: string; reason: string }>} BadEntry
 * @typedef {{ bad: Record<string, BadEntry>; current: Release | undefined; launches: Launch[]; pending: Release | undefined; previous: Release | undefined; releases: Release[]; version: 1 }} FollowState
 * @typedef {Readonly<{ app: string; buildCommand: string; buildTimeoutMilliseconds: number; checkout: string; intervalMilliseconds: number; once: boolean; readyTimeoutMilliseconds: number; ref: string; restart: "now" | "on-exit"; retryBad: boolean; state: string; stopAfterMilliseconds: number | undefined }>} FollowOptions
 * @typedef {Readonly<{ code: number | undefined; signal: string | undefined; unknown?: boolean }>} AppExit
 * @typedef {Readonly<{ exit: () => AppExit | undefined; pid: number; signal: (name: NodeJS.Signals) => void }>} AppHandle
 * @typedef {Readonly<{ ok: true } | { ok: false; reason: string; transient?: boolean }>} BuildResult A failed build is transient when the build, not its source, ended it: a signal or the deadline.
 * @typedef {Readonly<{ cancel: () => Promise<void>; result: () => BuildResult | undefined }>} BuildJob cancel settles once the build's whole process group has exited.
 * @typedef {Readonly<{ commit: string; pid: number; tree: string }>} ReadyRecord
 * @typedef {Readonly<{
 *   adopt: (pid: number, release: Release) => AppHandle | undefined;
 *   clearReady: () => void;
 *   launch: (release: Release) => AppHandle;
 *   loadState: () => FollowState;
 *   log: (line: string) => void;
 *   now: () => number;
 *   readReady: () => ReadyRecord | undefined;
 *   removeRelease: (name: string) => void;
 *   resolveCommit: (ref: string) => string;
 *   saveState: (state: FollowState) => void;
 *   sleep: (milliseconds: number) => Promise<void>;
 *   sourceTree: (commit: string) => string;
 *   startBuild: (release: Release) => BuildJob;
 *   stopRequested: () => boolean;
 * }>} FollowerIo The follower's side effects; tests replace them with a virtual clock.
 */

/** Documented process exit codes of `pnpm dev:desktop:follow`. */
export const EXIT_CODES = Object.freeze({
  failed: 1,
  locked: 4,
  ok: 0,
  rolledBack: 3,
  usage: 2,
});

export const CRASH_LIMIT = 3;
export const CRASH_WINDOW_MILLISECONDS = 10 * 60 * 1000;
export const RELEASES_KEPT = 3;
export const LAUNCHES_KEPT = 50;
/** Tries at a build that a signal or the deadline ended; after these the follower leaves that source tree alone for the run. */
export const BUILD_ATTEMPTS = 2;

/** Defaults of the timing options, in seconds. */
export const DEFAULT_SECONDS = Object.freeze({
  buildTimeout: 2700,
  interval: 60,
  readyTimeout: 90,
});

export const USAGE = `Usage: pnpm dev:desktop:follow [options]
  --checkout <dir>           repository to follow (default: this checkout)
  --ref <ref>                local ref to follow (default: main)
  --state <dir>              follower state (default: <checkout>/.cache/dev/desktop-follow)
  --interval <seconds>       how often to read the ref (default: ${String(DEFAULT_SECONDS.interval)})
  --once                     follow the ref once, then exit
  --stop-after <seconds>     stop following after this long
  --restart now|on-exit      swap a new build in at once, or when the app exits (default: on-exit)
  --ready-timeout <seconds>  wait this long for a new build to report ready (default: ${String(DEFAULT_SECONDS.readyTimeout)})
  --build-timeout <seconds>  stop a build that runs this long (default: ${String(DEFAULT_SECONDS.buildTimeout)})
  --build-command <command>  shell command that builds the app in the build worktree
  --app <path>               the built app, relative to the build worktree (default: under CARGO_TARGET_DIR when set)
  --retry-bad                forget the source trees marked bad, so they build again
Exit codes: 0 stopped or settled; 1 error; 2 usage; 3 --once ended with a failed build or a rollback; 4 another follower holds the state directory.`;

export class FollowUsageError extends Error {}

/** Workspace packages the Desktop build compiles in, besides these roots' own files. */
const BUILD_ROOTS = ["apps/desktop", "apps/web"];
const ROOT_FILES = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
const WORKSPACE_PARENTS = ["packages", "apps", "services"];
const CRATE_TARGET = "apps/desktop/src-tauri/target";

/**
 * Cargo writes to `target/` beside the crate, or to CARGO_TARGET_DIR when set.
 * The build command inherits that variable, so the follower looks there too.
 * @param {NodeJS.Platform} platform @param {string} targetDirectory
 */
const defaultBuild = (platform, targetDirectory) => {
  // The Desktop build exports the web renderer through turbo, which builds
  // the workspace packages it reads first.
  const install = "pnpm install --frozen-lockfile";
  return platform === "darwin"
    ? {
        app: join(targetDirectory, "release/bundle/macos/Maia.app"),
        command: `${install} && pnpm --filter @maiaos/desktop build:app`,
      }
    : {
        app: join(targetDirectory, "release/maia-desktop"),
        command: `${install} && pnpm --filter @maiaos/desktop build:native`,
      };
};

/** @param {string | undefined} shared CARGO_TARGET_DIR, if set */
const targetDirectoryOf = (shared) => {
  if (shared === undefined || shared === "") return CRATE_TARGET;
  if (!isAbsolute(shared)) {
    throw new FollowUsageError("CARGO_TARGET_DIR must be an absolute path.");
  }
  return shared;
};

const OPTIONS = /** @type {const} */ ({
  app: { type: "string" },
  ["build-command"]: { type: "string" },
  ["build-timeout"]: { type: "string" },
  checkout: { type: "string" },
  interval: { type: "string" },
  once: { type: "boolean" },
  ["ready-timeout"]: { type: "string" },
  ref: { type: "string" },
  restart: { type: "string" },
  ["retry-bad"]: { type: "boolean" },
  state: { type: "string" },
  ["stop-after"]: { type: "string" },
});

/** @param {ReadonlyArray<string>} argv */
const readOptions = (argv) => {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS }).values;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new FollowUsageError(`${reason}\n${USAGE}`);
  }
};

/** @param {string | undefined} text @param {string} flag @param {number} fallback */
const seconds = (text, flag, fallback) => {
  if (text === undefined) return fallback * 1000;
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new FollowUsageError(`${flag} must be a positive number of seconds.`);
  }
  return Math.round(parsed * 1000);
};

/** @param {Readonly<Partial<Record<"build-timeout" | "interval" | "ready-timeout" | "stop-after", string | undefined>>>} values */
const timings = (values) => {
  const stopAfter = values["stop-after"];
  return {
    buildTimeoutMilliseconds: seconds(
      values["build-timeout"],
      "--build-timeout",
      DEFAULT_SECONDS.buildTimeout,
    ),
    intervalMilliseconds: seconds(
      values.interval,
      "--interval",
      DEFAULT_SECONDS.interval,
    ),
    readyTimeoutMilliseconds: seconds(
      values["ready-timeout"],
      "--ready-timeout",
      DEFAULT_SECONDS.readyTimeout,
    ),
    stopAfterMilliseconds:
      stopAfter === undefined
        ? undefined
        : seconds(stopAfter, "--stop-after", 0),
  };
};

/**
 * @param {ReadonlyArray<string>} argv
 * @param {Readonly<{ checkout: string; environment?: Readonly<Record<string, string | undefined>>; platform: NodeJS.Platform }>} defaults
 * @returns {FollowOptions}
 */
export const parseFollowArguments = (argv, defaults) => {
  const values = readOptions(argv);
  const checkout = resolve(values.checkout ?? defaults.checkout);
  const ref = values.ref ?? "main";
  if (!/^[\w][\w./-]*$/u.test(ref)) {
    throw new FollowUsageError("--ref must be a plain ref name.");
  }
  const restart = values.restart ?? "on-exit";
  if (restart !== "now" && restart !== "on-exit") {
    throw new FollowUsageError("--restart must be now or on-exit.");
  }
  const build = defaultBuild(
    defaults.platform,
    targetDirectoryOf(defaults.environment?.CARGO_TARGET_DIR),
  );
  return {
    ...timings(values),
    app: values.app ?? build.app,
    buildCommand: values["build-command"] ?? build.command,
    checkout,
    once: values.once === true,
    ref,
    restart,
    retryBad: values["retry-bad"] === true,
    state: resolve(values.state ?? join(checkout, ".cache/dev/desktop-follow")),
  };
};

/** @param {unknown} manifest @returns {ReadonlyArray<string>} */
const workspaceDependencies = (manifest) => {
  if (typeof manifest !== "object" || manifest === null) return [];
  return ["dependencies", "devDependencies"].flatMap((field) => {
    const group = /** @type {unknown} */ (Reflect.get(manifest, field));
    if (typeof group !== "object" || group === null) return [];
    return Object.entries(group).flatMap(([name, specifier]) =>
      typeof specifier === "string" && specifier.startsWith("workspace:")
        ? [name]
        : [],
    );
  });
};

/** @param {(directory: string) => unknown} readManifest @param {string} name */
const locateWorkspace = (readManifest, name) =>
  WORKSPACE_PARENTS.map(
    (parent) => `${parent}/${name.split("/").pop() ?? name}`,
  ).find((candidate) => {
    const manifest = readManifest(candidate);
    return (
      typeof manifest === "object" &&
      manifest !== null &&
      Reflect.get(manifest, "name") === name
    );
  });

/**
 * Directories of the workspace packages a directory depends on, minus the
 * ones already found.
 * @param {(directory: string) => unknown} readManifest @param {string} directory @param {ReadonlySet<string>} found
 */
const newDependencies = (readManifest, directory, found) => [
  ...new Set(
    workspaceDependencies(readManifest(directory)).flatMap((name) => {
      const located = locateWorkspace(readManifest, name);
      return located === undefined || found.has(located) ? [] : [located];
    }),
  ),
];

/**
 * The paths whose content decides whether the Desktop build changes: the root
 * files, the Desktop and web packages, and every workspace package they
 * depend on, found by following `workspace:` dependencies.
 * @param {(directory: string) => unknown} readManifest package.json of a directory, or undefined
 * @returns {ReadonlyArray<string>}
 */
export const dependencyPaths = (readManifest) => {
  /** @param {ReadonlyArray<string>} queue @param {ReadonlySet<string>} found @returns {ReadonlySet<string>} */
  const walk = (queue, found) => {
    const [next, ...rest] = queue;
    if (next === undefined) return found;
    const fresh = newDependencies(readManifest, next, found);
    return walk([...rest, ...fresh], new Set([...found, ...fresh]));
  };
  return [
    ...ROOT_FILES,
    ...[...walk(BUILD_ROOTS, new Set(BUILD_ROOTS))].sort(),
  ];
};

/**
 * One hash of the `git ls-tree -r` listing over the dependency paths: equal
 * for commits that change nothing the build reads, different otherwise.
 * @param {string} listing
 */
export const sourceTreeIdentity = (listing) =>
  createHash("sha256").update(listing).digest("hex");

/** @param {string} commit */
export const shortName = (commit) => commit.slice(0, 12);

/** @param {number} milliseconds */
export const formatSeconds = (milliseconds) =>
  `${(milliseconds / 1000).toFixed(1)}s`;

/** @param {AppExit} exit */
export const describeExit = (exit) =>
  exit.signal === undefined
    ? `code ${String(exit.code)}`
    : `signal ${exit.signal}`;

/**
 * The record `desktop_ready` writes, or undefined for anything else.
 * @param {string} text
 * @returns {ReadyRecord | undefined}
 */
export const parseReadyRecord = (text) => {
  const value = /** @type {unknown} */ (JSON.parse(text));
  if (typeof value !== "object" || value === null) return;
  const commit = /** @type {unknown} */ (Reflect.get(value, "commit"));
  const tree = /** @type {unknown} */ (Reflect.get(value, "tree"));
  const pid = /** @type {unknown} */ (Reflect.get(value, "pid"));
  return typeof commit === "string" &&
    typeof tree === "string" &&
    typeof pid === "number"
    ? { commit, pid, tree }
    : undefined;
};

/** @returns {FollowState} */
export const emptyState = () => ({
  bad: {},
  current: undefined,
  launches: [],
  pending: undefined,
  previous: undefined,
  releases: [],
  version: 1,
});

/** @param {string} text @returns {FollowState} */
export const parseState = (text) => {
  const value = /** @type {unknown} */ (JSON.parse(text));
  if (
    typeof value !== "object" ||
    value === null ||
    Reflect.get(value, "version") !== 1 ||
    !Array.isArray(Reflect.get(value, "launches")) ||
    !Array.isArray(Reflect.get(value, "releases")) ||
    typeof Reflect.get(value, "bad") !== "object"
  ) {
    throw new Error(
      "state.json is not a desktop-follow state (version 1); remove it to start over.",
    );
  }
  return { ...emptyState(), ...value };
};

/**
 * A launch that ended counts as a crash unless the app had reported ready and
 * exited with code 0 (a quit) or this follower stopped it.
 * @param {Launch} launch
 */
const isCrash = (launch) =>
  launch.exitedAt !== undefined &&
  launch.stopped !== true &&
  launch.unknown !== true &&
  (launch.readyAt === undefined || launch.code !== 0);

/**
 * Crashes of one build inside the rolling window that ends now.
 * @param {ReadonlyArray<Launch>} launches @param {string} tree @param {number} now
 */
export const crashesWithin = (launches, tree, now) =>
  launches.filter(
    (launch) =>
      launch.tree === tree &&
      isCrash(launch) &&
      now - (launch.exitedAt ?? 0) < CRASH_WINDOW_MILLISECONDS,
  ).length;

/**
 * Releases to delete: the newest `kept` that no state refers to stay.
 * @param {ReadonlyArray<Release>} releases @param {ReadonlySet<string>} inUse names
 * @param {number} [kept]
 */
export const releasesToRemove = (releases, inUse, kept = RELEASES_KEPT) =>
  releases
    .filter((release) => !inUse.has(release.name))
    .sort((left, right) => right.builtAt - left.builtAt)
    .slice(kept)
    .map((release) => release.name);
