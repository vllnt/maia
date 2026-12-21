import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, resolve } from "node:path";
import process from "node:process";

import { runRepositoryGit } from "../lib/process.mjs";

/**
 * A stamp says this machine passed the quick checks on a Git tree, alone
 * (`pnpm check:changed --quick`) or within the fast gate (`pnpm
 * check:changed`), so a push of that tree need not run them again. Either
 * writes one when it passed and the working tree and index stayed clean; the
 * pre-push hook reads it. The latest stamp, a line `time base tree node
 * environment [seconds]`, lives in the worktree's own Git directory and
 * expires after 24 hours. `seconds` is the fast gate's own time on that tree,
 * the change set's local loop time (DX-3.1); the quick checks record none.
 *
 * `base` is the commit the gate compared against (the merge base of its base
 * or `--since` ref with HEAD), which decides the packages it checked. Without
 * step-coverage evidence, a stamp covers a push with the same base and no
 * other; with an optional second JSON line naming the exact format, lint,
 * typecheck and test targets that ran, a push reuses the stamp when every
 * required check ran on that exact tree, Node and environment. A stamp is a
 * trusted local cache: whoever can write the Git directory can forge one.
 */

/** @typedef {"all" | "all-uncached" | ReadonlyArray<string>} LintCoverage */
/** @typedef {Readonly<{ format: "all" | ReadonlyArray<string>; lint: LintCoverage; tests: ReadonlyArray<string>; typecheck: boolean; v: 1 }>} StampCoverage */
/** @typedef {Readonly<{ at: string; base: string; coverage?: StampCoverage; environment: string; node: string; seconds?: string; tree: string }>} Stamp */
/** @typedef {Readonly<{ status: string | undefined; tree: string | undefined }>} TreeState */

export const stampLifetimeMilliseconds = 24 * 60 * 60 * 1000;

/**
 * The Node a stamp binds: its version and the real path of its executable,
 * which tells two installs of one version apart.
 * @param {string} [executable]
 */
export const nodeIdentity = (executable = process.execPath) =>
  `${process.version}@${createHash("sha256")
    .update(realpathSync(executable))
    .digest("hex")
    .slice(0, 16)}`;

const stampFile = "maia-gate-stamps";
const maximumBufferBytes = 64 * 1024 * 1024;
const stampLine =
  /^(?<at>\S+) (?<base>[0-9a-f]{40,64}) (?<tree>[0-9a-f]{40,64}) (?<node>\S+) (?<environment>[0-9a-f]{64})(?: (?<seconds>[1-9]\d*))?$/u;

/**
 * Git's trimmed output, or undefined when the command fails.
 * @param {string} root @param {ReadonlyArray<string>} arguments_ @param {Readonly<NodeJS.ProcessEnv>} [environment]
 */
const gitOutput = (root, arguments_, environment = {}) => {
  const result = runRepositoryGit({
    arguments: arguments_,
    cwd: root,
    environment,
    maximumBufferBytes,
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
};

/** @param {string} root */
const stampPath = (root) => {
  const path = gitOutput(root, ["rev-parse", "--git-path", stampFile]);
  if (path === undefined) throw new Error(`${root} is not a Git repository`);
  return resolve(root, path);
};

/**
 * The state a gate run must leave as it found it: Git's short status of the
 * working tree and index (empty when clean) and the tree of `rev`.
 * @param {string} root @param {string} [rev]
 */
export const treeState = (root, rev = "HEAD") => ({
  status: gitOutput(root, ["--no-optional-locks", "status", "--porcelain"]),
  tree: gitOutput(root, ["rev-parse", `${rev}^{tree}`]),
});

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {ReadonlyArray<string>} */
const stringList = (value) =>
  Array.isArray(value)
    ? /** @type {ReadonlyArray<unknown>} */ (value).flatMap((item) =>
        typeof item === "string" ? [item] : [],
      )
    : [];

/**
 * A pattern for turbo's `env` names: `*` matches any run of characters.
 * @param {string} name
 */
const namePattern = (name) =>
  new RegExp(
    `^${name
      .split("*")
      .map((part) => part.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`))
      .join(".*")}$`,
    "u",
  );

/**
 * Matchers for the names a turbo.json hashes into its cache keys (`globalEnv`
 * and every task's `env`). A `!` exclusion matches nothing, so a stamp can bind
 * more variables than turbo hashes, never fewer. Undefined for text that is
 * not JSON.
 * @param {string} text
 */
const hashedNames = (text) => {
  try {
    const config = /** @type {unknown} */ (JSON.parse(text));
    const tasks =
      isRecord(config) && isRecord(config.tasks) ? config.tasks : {};
    return [
      isRecord(config) ? config.globalEnv : undefined,
      ...Object.values(tasks).map((task) =>
        isRecord(task) ? task.env : undefined,
      ),
    ]
      .flatMap((names) => stringList(names))
      .map((name) => namePattern(name));
  } catch {
    return;
  }
};

/**
 * The `node-gyp-bin` directory of the pnpm that started this process, which
 * `pnpm run` adds to PATH, from the real path of its `npm_execpath`, which
 * must be pnpm's `bin/pnpm.cjs` or `bin/pnpm.mjs` beside its `dist`. Undefined
 * outside `pnpm run`, and for another file or layout, which leaves the
 * directory in the digest and the stamp unmatched.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const pnpmShim = ({ npm_execpath: executable = "" }) => {
  try {
    const real = realpathSync(executable);
    const bin = dirname(real);
    return /^pnpm\.[cm]js$/u.test(basename(real)) && basename(bin) === "bin"
      ? resolve(dirname(bin), "dist", "node-gyp-bin")
      : undefined;
  } catch {
    return;
  }
};

/**
 * The PATH directories this checkout's own tooling puts in front: Git's
 * default exec directory, the `node_modules/.bin` of the root and of each
 * package (the directories of its tracked `package.json` files) and pnpm's shim
 * directory. Another worktree's `node_modules/.bin` is not one of them, nor is
 * a `GIT_EXEC_PATH` override, which `git --exec-path` echoes: either can hold
 * another runner.
 * @param {string} root @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const injectedDirectories = (root, environment) =>
  new Set([
    gitOutput(root, ["--exec-path"], { ["GIT_EXEC_PATH"]: undefined }),
    pnpmShim(environment),
    resolve(root, "node_modules", ".bin"),
    ...(gitOutput(root, ["ls-files", "--", ":(glob)**/package.json"]) ?? "")
      .split("\n")
      .filter((file) => file !== "")
      .map((file) => resolve(root, dirname(file), "node_modules", ".bin")),
  ]);

/**
 * The value a stamp hashes for a variable. Git and pnpm put those directories
 * in front of PATH for the processes they start, so the gate and a push see
 * different PATH values for the same search order; a directory repeated later
 * never wins a lookup.
 * @param {string} name @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} root
 */
const hashedValue = (name, environment, root) => {
  const value = environment[name];
  if (name !== "PATH" || value === undefined) return value;
  const injected = injectedDirectories(root, environment);
  return [...new Set(value.split(delimiter))]
    .filter((directory) => !injected.has(resolve(root, directory)))
    .join(delimiter);
};

/**
 * A digest of the variables the turbo.json of `rev` hashes, as `environment`
 * sets them, so a stamp and turbo's cache agree on what changes a result.
 * Undefined when reading or parsing turbo.json fails.
 * @param {string} root @param {string} rev @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const environmentDigest = (root, rev, environment) => {
  const text = gitOutput(root, ["show", `${rev}:turbo.json`]);
  const names = text === undefined ? undefined : hashedNames(text);
  if (names === undefined) return;
  const entries = Object.keys(environment)
    .filter((name) => names.some((pattern) => pattern.test(name)))
    .toSorted()
    .map((name) => [name, hashedValue(name, environment, root)]);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
};

/** Exact globs checked by `pnpm format:check` in package.json (excludes e.g. `plugins/`). */
const formatCheckPattern =
  /^(?:[^/]+\.(?:cjs|cts|js|json|jsonc|md|mjs|mts|ts|tsx|txt|ya?ml)|(?:\.github|apps|docs|extensions|packages|scripts|services)\/.+)$/u;
/** Exact runner glob of `pnpm test:tooling` in package.json (`scripts/**`). */
const toolingTestPattern = /^scripts\/.+\.test\.mjs$/u;

/** @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isStringArray = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** @param {unknown} value @returns {value is StampCoverage} */
const isStampCoverage = (value) =>
  isRecord(value) &&
  value.v === 1 &&
  (value.format === "all" || isStringArray(value.format)) &&
  (value.lint === "all" ||
    value.lint === "all-uncached" ||
    isStringArray(value.lint)) &&
  isStringArray(value.tests) &&
  typeof value.typecheck === "boolean";

/** @param {string | undefined} line */
const parseCoverageLine = (line) => {
  if (line === undefined) return { ok: true, value: undefined };
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(line));
    return {
      ok: isStampCoverage(parsed),
      value: isStampCoverage(parsed) ? parsed : undefined,
    };
  } catch {
    return { ok: false, value: undefined };
  }
};

/**
 * The unexpired stamp of this worktree; a missing, corrupted or unreadable
 * file holds none.
 * @param {string} root @param {number} now
 * @returns {Stamp | undefined}
 */
const latestStamp = (root, now) => {
  try {
    const [header = "", line, ...extra] = readFileSync(stampPath(root), "utf8")
      .trim()
      .split("\n");
    const groups =
      extra.length === 0 ? stampLine.exec(header)?.groups : undefined;
    const age = now - Date.parse(groups?.at ?? "");
    const { ok, value } = parseCoverageLine(line);
    if (
      groups === undefined ||
      !(age >= 0 && age < stampLifetimeMilliseconds) ||
      !ok
    ) {
      return;
    }
    const { seconds, ...stamp } = groups;
    return /** @type {Stamp} */ ({
      ...stamp,
      ...(seconds === undefined ? {} : { seconds }),
      ...(value === undefined ? {} : { coverage: value }),
    });
  } catch {
    return;
  }
};

/** @param {string} root @param {Stamp} stamp */
const saveStamp = (
  root,
  { at, base, coverage, environment, node, seconds, tree },
) => {
  try {
    const header = `${at} ${base} ${tree} ${node} ${environment}${seconds === undefined ? "" : ` ${seconds}`}`;
    writeFileSync(
      stampPath(root),
      coverage === undefined
        ? `${header}\n`
        : `${header}\n${JSON.stringify(coverage)}\n`,
    );
    return true;
  } catch {
    return false;
  }
};

/**
 * What a gate run starts from: HEAD's tree and status, the base commit it
 * compares against and the digest of the environment.
 * @param {string} root @param {string} from @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const snapshot = (root, from, environment) => {
  const head = gitOutput(root, ["rev-parse", "HEAD"]) ?? "HEAD";
  return {
    base: gitOutput(root, ["merge-base", from, head]),
    digest: environmentDigest(root, head, environment),
    state: treeState(root, head),
  };
};

/**
 * Whether a clean tree stayed clean, on the same tree, through a gate run.
 * @param {TreeState} before @param {TreeState} after
 */
const unchanged = (before, after) =>
  before.status === "" && after.status === "" && after.tree === before.tree;

/** @typedef {number | Readonly<{ code: number; coverage?: StampCoverage }>} RunOutcome */

/**
 * `run`'s outcome and the whole seconds it took by `clock`, at least 1.
 * @param {() => RunOutcome} run @param {() => number} clock
 */
const timedRun = (run, clock) => {
  const started = clock();
  const outcome = run();
  const seconds = Math.max(1, Math.round((clock() - started) / 1000));
  return typeof outcome === "number"
    ? { code: outcome, coverage: undefined, seconds }
    : { code: outcome.code, coverage: outcome.coverage, seconds };
};

/**
 * Pins HEAD, its tree, the base commit and the environment, then hands the
 * base to `run`, which plans and runs the gate and returns its exit code (or
 * `{ code, coverage }`), so what the gate plans and what the stamp records
 * come from one snapshot. When the gate passed and the working tree and index
 * stayed clean before and after it, with HEAD on the same tree, it also
 * records a stamp for that tree. A failing gate, or a stamp this cannot
 * write, never changes the result. With `timed`, the stamp also keeps the
 * whole seconds `run` took by `clock`, at least 1.
 * @param {Readonly<{
 *   clock?: () => number;
 *   environment?: Readonly<NodeJS.ProcessEnv>;
 *   from: string;
 *   now?: number;
 *   root: string;
 *   run: (base: string | undefined) => RunOutcome;
 *   timed?: boolean;
 * }>} input
 * @returns {Readonly<{ code: number; stamp?: Stamp }>}
 */
export const runStamped = ({
  clock = Date.now,
  environment = process.env,
  from,
  now = Date.now(),
  root,
  run,
  timed = false,
}) => {
  const { base, digest, state } = snapshot(root, from, environment);
  const { code, coverage, seconds } = timedRun(() => run(base), clock);
  const { tree } = state;
  if (code !== 0 || !unchanged(state, treeState(root))) return { code };
  if (base === undefined || digest === undefined || tree === undefined) {
    return { code };
  }
  const stamp = {
    at: new Date(now).toISOString(),
    base,
    ...(coverage === undefined ? {} : { coverage }),
    environment: digest,
    node: nodeIdentity(),
    ...(timed ? { seconds: String(seconds) } : {}),
    tree,
  };
  return saveStamp(root, stamp) ? { code, stamp } : { code };
};

/** @param {"all" | ReadonlyArray<string>} stamped @param {"all" | ReadonlyArray<string>} required */
const coversFormat = (stamped, required) => {
  if (stamped === "all") {
    return (
      required === "all" ||
      required.every((file) => formatCheckPattern.test(file))
    );
  }
  return required !== "all" && required.every((file) => stamped.includes(file));
};

/** @param {LintCoverage} stamped @param {LintCoverage} required */
const coversLint = (stamped, required) => {
  if (stamped === "all-uncached") return true;
  if (required === "all-uncached") return false;
  if (stamped === "all") return true;
  return required !== "all" && required.every((file) => stamped.includes(file));
};

/** @param {string} test @param {ReadonlyArray<string>} stamped */
const testCovered = (test, stamped) =>
  stamped.includes(test) ||
  stamped.includes("*") ||
  (stamped.includes("tooling:*") && toolingTestPattern.test(test)) ||
  stamped.some(
    (entry) =>
      entry.startsWith("pkg:") && test.startsWith(`${entry.slice(4)}/`),
  );

/**
 * Whether `stamped` proves every check target `required` needs already ran.
 * @param {StampCoverage} stamped @param {StampCoverage} required
 */
export const coverageCovers = (stamped, required) =>
  coversFormat(stamped.format, required.format) &&
  coversLint(stamped.lint, required.lint) &&
  (!required.typecheck || stamped.typecheck) &&
  required.tests.every((test) => testCovered(test, stamped.tests));

/** @param {Stamp} stamp @param {string} origin @param {StampCoverage | (() => StampCoverage | undefined) | undefined} required */
const matchesScope = (stamp, origin, required) => {
  if (required === undefined) return stamp.base === origin;
  if (stamp.coverage === undefined) return false;
  const needed = typeof required === "function" ? required() : required;
  return needed !== undefined && coverageCovers(stamp.coverage, needed);
};

/**
 * The worktree's latest stamp, if it has not expired and holds the tree of
 * `sha`, this Node and environment, and either proves every check in
 * `required` ran (when both `required` and `stamp.coverage` exist) or
 * compared against the exact same merge base as `base`.
 * @param {Readonly<{
 *   base: string;
 *   environment?: Readonly<NodeJS.ProcessEnv>;
 *   node?: string;
 *   now?: number;
 *   required?: StampCoverage | (() => StampCoverage | undefined);
 *   root: string;
 *   sha: string;
 * }>} input
 * @returns {Stamp | undefined}
 */
export const coveringStamp = ({
  base,
  environment = process.env,
  node = nodeIdentity(),
  now = Date.now(),
  required,
  root,
  sha,
}) => {
  const tree = gitOutput(root, ["rev-parse", `${sha}^{tree}`]);
  const origin = gitOutput(root, ["merge-base", base, sha]);
  const digest = environmentDigest(root, sha, environment);
  if (tree === undefined || origin === undefined || digest === undefined) {
    return;
  }
  const stamp = latestStamp(root, now);
  return stamp?.environment === digest &&
    stamp.node === node &&
    stamp.tree === tree &&
    matchesScope(stamp, origin, required)
    ? stamp
    : undefined;
};
