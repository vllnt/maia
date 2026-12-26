import { spawnSync } from "node:child_process";
import console from "node:console";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, matchesGlob, posix } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URLSearchParams } from "node:url";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../lib/github/api.mjs";
import { runCommand, runRepositoryGit } from "../lib/process.mjs";
import { isGreenCiRun } from "../release/publish/release-plan.mjs";

import { nativeProgramRoots } from "./native-gate/native-programs.mjs";

/**
 * Decides which workspace packages a change can affect, so CI and the local
 * fast gate run Turborepo tasks for those packages and their dependents. A
 * path inside package X selects X, plus every package whose task declares
 * that path as a `$TURBO_ROOT$` input in turbo.json. A path under `scripts/`
 * selects the tooling and the packages whose tasks reach it (see
 * `readScriptReach`); a script that no package task reaches selects the
 * tooling alone, and so does a repository file that no package task reads
 * (`repositoryFileGlobs`). Any other path except documentation (root
 * configuration, ci.yml, lockfile) widens the scope to every package, and so
 * does a missing base, a Git failure or a script with no list of readers.
 *
 * The base depends on the run: a pull request diffs its merge commit against
 * the base parent; a push diffs against the newest commit whose CI run passed
 * (`MAIA_CHANGE_BASE`, found by the `base` mode); a merge group diffs against
 * its base commit (`MAIA_CHANGE_BASE` again, which the `base` mode takes from
 * `MAIA_MERGE_GROUP_BASE`); the local gate passes `--base`; any other run uses
 * the full scope.
 */

/** @typedef {Readonly<{ name: string; path: string }>} WorkspacePackage */
/** @typedef {Readonly<{ glob: string; packageName?: string }>} RootInput */

/**
 * `tooling` is a change to scripts that no package task reaches: the tooling
 * checks run, the packages do not. `packages` carries `tooling` when a
 * reachable script changed too.
 * @typedef {Readonly<
 *   | { kind: "all"; reason: string }
 *   | { kind: "none"; reason: string }
 *   | { kind: "tooling"; reason: string }
 *   | { kind: "packages"; names: ReadonlyArray<string>; reason: string; tooling?: true }
 * >} ChangeScope
 */

/** The packages whose tasks reach a `scripts/` path, or undefined for a path the file list lacks (deleted or renamed). @typedef {(path: string) => ReadonlyArray<string> | undefined} ScriptReach */

/** @typedef {Readonly<{ all: true } | { all: false; names: ReadonlyArray<string> }>} PackageSelection */

/**
 * @typedef {Readonly<{
 *   base?: string;
 *   exclude: ReadonlyArray<string>;
 *   githubOutput?: string;
 *   include: ReadonlyArray<string>;
 *   paths: ReadonlyArray<string>;
 * }>} OwnOptions
 */

/**
 * @typedef {OwnOptions & Readonly<{
 *   mode: "base" | "plan" | "tested" | "turbo";
 *   turboArguments: ReadonlyArray<string>;
 * }>} ScopeOptions
 */

/** @typedef {Readonly<{ error: string } | { paths: ReadonlyArray<string> }>} ChangedPaths */

/**
 * @typedef {import("../lib/github/api.mjs").FetchJson} FetchJson
 * @typedef {Readonly<{ base: string; url: string } | { reason: string }>} GreenBase
 */

const turboRootPrefix = "$TURBO_ROOT$/";
const scriptsPrefix = "scripts/";
const packageNamePattern =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const outputNamePattern = /^[a-z][a-z0-9-]*$/u;
const commitPattern = /^[0-9a-f]{40}$/u;
const maximumChangedPaths = 20_000;
const telemetryVariable = "TURBO_TELEMETRY_DISABLED";
/** The push base: the newest commit whose CI run passed. */
export const baseVariable = "MAIA_CHANGE_BASE";
/** The merge group's base commit, which the workflow reads from the event. */
export const mergeGroupBaseVariable = "MAIA_MERGE_GROUP_BASE";
/** "true" in a job whose scope job did not succeed: every package runs. */
export const unknownScopeVariable = "MAIA_SCOPE_UNKNOWN";
/** The repository pin; it also serves fixture workspaces in tests. */
const turboExecutable = join(repositoryRoot, "node_modules", ".bin", "turbo");
const usage = `Usage:
  change-scope.mjs [--base <ref>] [--include <package>]... [--exclude <package>]... turbo <turbo arguments>
  change-scope.mjs [--base <ref>] [--include <package>]... [--exclude <package>]... [--github-output <name>] plan
  change-scope.mjs [--base <ref>] [--include <package>]... --path <glob>... [--github-output <name>] plan
    (without --path, an output named in change-scope-paths.json takes its globs from there)
  change-scope.mjs [--github-output <name>] base
  change-scope.mjs [--github-output <name>] tested`;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Markdown that code reads: Skill bundles, and test fixtures. */
const markdownInputPattern =
  /(?:^|\/)SKILL\.md$|^(?:apps\/cli\/guidance|plugins|scripts\/fixtures)\//u;

/**
 * Paths that feed no package task; the documentation and lint policies still
 * check them at every scope. @param {string} path
 */
export const isDocumentationPath = (path) =>
  path.startsWith("docs/") ||
  (path.endsWith(".md") && !markdownInputPattern.test(path));

/**
 * Whether a repository path matches a `$TURBO_ROOT$` input glob. A trailing
 * `/**` covers every file below the directory, dotfiles included, as in
 * Turborepo; `path.matchesGlob` alone skips dot segments.
 * @param {string} path @param {string} glob
 */
export const matchesRootInput = (path, glob) => {
  const directory = glob.endsWith("/**") ? glob.slice(0, -2) : undefined;
  return directory !== undefined && !/[*?[\]{}]/u.test(directory)
    ? path.startsWith(directory)
    : matchesGlob(path, glob);
};

/**
 * Repository files outside the packages that no package task reads: the
 * canary and genericity workflows, the issue forms, the dependency update
 * configuration, the secret scanner's rules, the generated documentation
 * index, the lists Git and Prettier read, and the native programs, which are
 * their own install roots that the static checks' `pnpm native:programs`
 * checks on every change. The tooling tests and documentation contract read
 * them, and format runs at every scope. A file
 * missing here selects every package; a test fails when a package file, a task
 * input or a script that a package task reaches names one, by its last name.
 */
export const repositoryFileGlobs = [
  ".github/ISSUE_TEMPLATE/**",
  ".github/dependabot.yml",
  ".github/workflows/canary-update.yml",
  ".github/workflows/genericity.yml",
  ".gitleaks.toml",
  ".mailmap",
  ".prettierignore",
  "llms.txt",
  ...nativeProgramRoots.map((root) => `${root}/**`),
];

/** @param {string} path @param {ReadonlyArray<WorkspacePackage>} packages */
const owningPackage = (path, packages) =>
  packages.find((candidate) => path.startsWith(`${candidate.path}/`));

/** @param {string} key @param {unknown} task @returns {ReadonlyArray<RootInput>} */
const taskRootInputs = (key, task) => {
  const inputs = isRecord(task) ? task.inputs : undefined;
  const separator = key.lastIndexOf("#");
  const owner = separator > 0 ? { packageName: key.slice(0, separator) } : {};
  return Array.isArray(inputs)
    ? inputs.flatMap((input) =>
        typeof input === "string" && input.startsWith(turboRootPrefix)
          ? [{ glob: input.slice(turboRootPrefix.length), ...owner }]
          : [],
      )
    : [];
};

/**
 * Root-relative task inputs declared in turbo.json. A task key without a
 * package (`lint`) applies to every package.
 * @param {unknown} configuration
 * @returns {ReadonlyArray<RootInput>}
 */
export const readRootInputs = (configuration) => {
  const tasks = isRecord(configuration) ? configuration.tasks : undefined;
  if (!isRecord(tasks)) {
    throw new TypeError("turbo.json must declare a tasks object.");
  }
  return Object.entries(tasks).flatMap(([key, task]) =>
    taskRootInputs(key, task),
  );
};

/**
 * A script is tooling that no package owns. Without its readers (`undefined`)
 * it could be anything, so it stays global.
 * @param {string} path @param {ScriptReach | undefined} scriptReach
 * @returns {Attribution}
 */
const attributeScript = (path, scriptReach) => {
  if (scriptReach === undefined) {
    return { global: `${path} is outside every workspace package` };
  }
  const names = scriptReach(path);
  // A deleted or renamed script left the file list, so nothing traces the
  // scripts that loaded it back to it.
  return names === undefined
    ? { global: `${path} left the file list, so its readers are unknown` }
    : { names, tooling: true };
};

/**
 * @param {string} path
 * @param {Readonly<{ packages: ReadonlyArray<WorkspacePackage>; rootInputs: ReadonlyArray<RootInput>; scriptReach?: ScriptReach | undefined }>} context
 * @returns {Attribution}
 */
const attributePath = (path, { packages, rootInputs, scriptReach }) => {
  const owner = owningPackage(path, packages);
  /** A package's root README.md ships in its tarball. */
  const shipped = owner !== undefined && path === `${owner.path}/README.md`;
  if (isDocumentationPath(path) && !shipped) return { names: [] };
  if (owner === undefined) {
    if (path.startsWith(scriptsPrefix)) {
      return attributeScript(path, scriptReach);
    }
    return repositoryFileGlobs.some((glob) => matchesRootInput(path, glob))
      ? { names: [], tooling: true }
      : { global: `${path} is outside every workspace package` };
  }
  const inputs = rootInputs.filter(({ glob }) => matchesRootInput(path, glob));
  if (inputs.some(({ packageName }) => packageName === undefined)) {
    return { global: `${path} is a root input of every package's task` };
  }
  return {
    names: [
      owner.name,
      ...inputs.flatMap(({ packageName }) =>
        packageName === undefined ? [] : [packageName],
      ),
    ],
  };
};

/**
 * @typedef {Readonly<{ global: string } | { names: ReadonlyArray<string>; tooling?: true }>} Attribution
 */

/** @param {ReadonlyArray<Attribution>} attributions @param {number} total @returns {ChangeScope} */
const scopeOfAttributions = (attributions, total) => {
  const names = [
    ...new Set(
      attributions.flatMap((entry) => ("names" in entry ? entry.names : [])),
    ),
  ].toSorted();
  const tooling = attributions.some((entry) => "tooling" in entry);
  const count = String(total);
  if (names.length > 0) {
    return {
      kind: "packages",
      names,
      reason: `${count} changed path(s) touch ${names.join(", ")}${tooling ? " and the tooling" : ""}`,
      ...(tooling ? { tooling: true } : {}),
    };
  }
  return tooling
    ? {
        kind: "tooling",
        reason: `${count} changed path(s) touch tooling that no package task reaches`,
      }
    : { kind: "none", reason: `${count} changed path(s) touch no package` };
};

/**
 * Maps changed paths to the packages that own them, before dependents are
 * added. A pure function: tests need neither Git nor Turborepo.
 * @param {Readonly<{
 *   changedPaths: ReadonlyArray<string>;
 *   packages: ReadonlyArray<WorkspacePackage>;
 *   rootInputs: ReadonlyArray<RootInput>;
 *   scriptReach?: ScriptReach | undefined;
 * }>} input
 * @returns {ChangeScope}
 */
export const classifyChanges = ({
  changedPaths,
  packages,
  rootInputs,
  scriptReach,
}) => {
  const attributions = changedPaths.map((path) =>
    attributePath(path, { packages, rootInputs, scriptReach }),
  );
  const global = attributions.find((entry) => "global" in entry);
  return global !== undefined && "global" in global
    ? { kind: "all", reason: global.global }
    : scopeOfAttributions(attributions, changedPaths.length);
};

/** @param {ChangeScope} scope @param {ReadonlyArray<string>} allNames */
const scopeCandidates = (scope, allNames) => {
  if (scope.kind === "all") return allNames;
  return scope.kind === "packages" ? scope.names : [];
};

/**
 * @param {ChangeScope} scope
 * @param {Readonly<{ allNames: ReadonlyArray<string>; exclude: ReadonlyArray<string>; include: ReadonlyArray<string> }>} selection
 * @returns {PackageSelection}
 */
export const selectPackages = (scope, { allNames, exclude, include }) =>
  scope.kind === "all" && include.length === 0 && exclude.length === 0
    ? { all: true }
    : {
        all: false,
        names: scopeCandidates(scope, allNames).filter(
          (name) =>
            (include.length === 0 || include.includes(name)) &&
            !exclude.includes(name),
        ),
      };

/**
 * Inserts package filters before Turborepo's own `--` pass-through marker.
 * @param {ReadonlyArray<string>} turboArguments
 * @param {PackageSelection} selection
 */
export const filteredTurboArguments = (turboArguments, selection) => {
  const filters = selection.all
    ? []
    : selection.names.map((name) => `--filter=${name}`);
  const marker = turboArguments.indexOf("--");
  return marker === -1
    ? [...turboArguments, ...filters]
    : [
        ...turboArguments.slice(0, marker),
        ...filters,
        ...turboArguments.slice(marker),
      ];
};

/** @param {string} value @param {string} name */
const requirePackageName = (value, name) => {
  if (!packageNamePattern.test(value)) {
    throw new Error(`${name} must be a workspace package name.`);
  }
  return value;
};

/** @param {string} value */
const requireOutputName = (value) => {
  if (!outputNamePattern.test(value)) {
    throw new Error("--github-output must name a lowercase output.");
  }
  return value;
};

/**
 * @param {ScopeOptions} options
 * @returns {ScopeOptions}
 */
const validateCombination = (options) => {
  const packageFilters = options.include.length + options.exclude.length;
  const pathPlan = options.paths.length > 0;
  const lookup = options.mode === "base" || options.mode === "tested";
  const invalid =
    (pathPlan && (options.mode !== "plan" || options.exclude.length > 0)) ||
    (lookup && (packageFilters > 0 || options.base !== undefined)) ||
    (options.mode === "turbo" && options.githubOutput !== undefined);
  if (invalid) throw new Error(usage);
  return options;
};

/** @param {string | undefined} token @returns {token is "base" | "plan" | "tested"} */
const isLookupWord = (token) =>
  token === "plan" || token === "base" || token === "tested";

/**
 * Options come first; the first `base`, `plan`, `tested` or `turbo` word ends
 * them, and every token after `turbo` goes to Turborepo unchanged.
 * @param {ReadonlyArray<string>} tokens
 * @param {OwnOptions} parsed
 * @returns {ScopeOptions}
 */
const parseTokens = (tokens, parsed) => {
  const [token, value, ...rest] = tokens;
  if (isLookupWord(token) && value === undefined) {
    return { ...parsed, mode: token, turboArguments: [] };
  }
  if (token === "turbo" && value !== undefined) {
    return { ...parsed, mode: token, turboArguments: tokens.slice(1) };
  }
  if (value === undefined || value.startsWith("--")) {
    throw new Error(usage);
  }
  if (token === "--base") return parseTokens(rest, { ...parsed, base: value });
  if (token === "--github-output") {
    return parseTokens(rest, {
      ...parsed,
      githubOutput: requireOutputName(value),
    });
  }
  if (token === "--path") {
    return parseTokens(rest, { ...parsed, paths: [...parsed.paths, value] });
  }
  if (token === "--include" || token === "--exclude") {
    const key = token === "--include" ? "include" : "exclude";
    return parseTokens(rest, {
      ...parsed,
      [key]: [...parsed[key], requirePackageName(value, token)],
    });
  }
  throw new Error(usage);
};

/** @param {ReadonlyArray<string>} arguments_ @returns {ScopeOptions} */
export const parseScopeArguments = (arguments_) =>
  validateCombination(
    parseTokens(arguments_, { exclude: [], include: [], paths: [] }),
  );

const scopeListsFile = join(
  repositoryRoot,
  "scripts",
  "quality",
  "change-scope-paths.json",
);

/** @param {unknown} value @returns {value is ReadonlyArray<string>} */
const isGlobList = (value) =>
  Array.isArray(value) && value.every((glob) => typeof glob === "string");

/**
 * The globs of each path plan output, by output name, from the text of
 * `change-scope-paths.json`.
 * @param {string} text
 * @returns {Readonly<Record<string, ReadonlyArray<string>>>}
 */
export const parseScopeLists = (text) => {
  const lists = /** @type {unknown} */ (JSON.parse(text));
  if (!isRecord(lists)) {
    throw new TypeError("change-scope-paths.json must be an object.");
  }
  return Object.fromEntries(
    Object.entries(lists).map(([name, globs]) => {
      if (!isGlobList(globs)) {
        throw new TypeError(
          `change-scope-paths.json: ${name} must list globs as strings.`,
        );
      }
      return [name, globs];
    }),
  );
};

/**
 * A path plan reads its globs by output name from `change-scope-paths.json`; a
 * `--path` on the command line replaces that list, and an output the file
 * does not name keeps none.
 * @param {ScopeOptions} options
 * @returns {ScopeOptions}
 */
export const withListedPaths = (options) =>
  options.mode === "plan" &&
  options.paths.length === 0 &&
  options.githubOutput !== undefined
    ? validateCombination({
        ...options,
        paths:
          new Map(
            Object.entries(
              parseScopeLists(readFileSync(scopeListsFile, "utf8")),
            ),
          ).get(options.githubOutput) ?? [],
      })
    : options;

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
export const runGit = (root, arguments_) =>
  runRepositoryGit({
    arguments: arguments_,
    cwd: root,
    maximumBufferBytes: 64 * 1024 * 1024,
  });

/** @param {string} output */
const nulSeparated = (output) =>
  output.split("\0").filter((path) => path.length > 0);

/**
 * Committed, staged, unstaged and untracked changes since the merge base
 * with an explicit base.
 * @param {string} root @param {string} base
 * @returns {ChangedPaths}
 */
export const localChangedPaths = (root, base) => {
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0) {
    return { error: `no merge base between ${base} and HEAD` };
  }
  const diff = runGit(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    mergeBase.stdout.trim(),
  ]);
  const untracked = runGit(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  return diff.status === 0 && untracked.status === 0
    ? {
        paths: [
          ...nulSeparated(diff.stdout),
          ...nulSeparated(untracked.stdout),
        ],
      }
    : { error: "git could not list the changed paths" };
};

/** Whether `base` names HEAD's own branch ref (e.g. local `main` with no `origin/main`). @param {string} root @param {string} base */
const sameBranchRef = (root, base) => {
  if (base === "HEAD") return true;
  const ref = (/** @type {string} */ target) => {
    const out = runGit(root, ["rev-parse", "--symbolic-full-name", target]);
    return out.status === 0 ? out.stdout.trim() : "";
  };
  const head = ref("HEAD");
  return head !== "" && head === ref(base);
};

/**
 * Listed paths differing from `base`; fails closed to `paths` when `base`
 * cannot resolve or names HEAD's own branch.
 * @param {string} root @param {string} base @param {ReadonlyArray<string>} paths
 * @returns {ReadonlyArray<string>}
 */
export const ownChangedPaths = (root, base, paths) => {
  if (sameBranchRef(root, base)) return paths;
  const fromBase = localChangedPaths(root, base);
  if ("error" in fromBase) return paths;
  const differs = new Set(fromBase.paths);
  return paths.filter((path) => differs.has(path));
};

/**
 * A pull-request checkout is the merge commit; its first parent is the base
 * branch tip, so the diff against that parent shows the pull request.
 * @param {string} root
 * @returns {ChangedPaths}
 */
const pullRequestChangedPaths = (root) => {
  const parents = runGit(root, [
    "rev-list",
    "--parents",
    "--max-count=1",
    "HEAD",
  ]);
  if (parents.status !== 0 || parents.stdout.trim().split(" ").length !== 3) {
    return {
      error:
        "HEAD is not a pull-request merge commit with both parents fetched (use fetch-depth: 2)",
    };
  }
  const diff = runGit(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    "HEAD^1",
    "HEAD",
  ]);
  return diff.status === 0
    ? { paths: nulSeparated(diff.stdout) }
    : { error: "git could not diff the pull request" };
};

/**
 * A push diffs HEAD against the newest commit whose CI run passed, not
 * against the previous push: a cancelled or failed run's changes then stay in
 * scope until a run passes. A merge group diffs HEAD against its base commit.
 * The base must be an ancestor of HEAD in the fetched history; anything else
 * (no passing run, a force push, a base older than the fetch depth) widens
 * the scope to everything. `head` names another commit to diff against the
 * base: the tested mode diffs one commit of a push at a time.
 * @param {string} root @param {string | undefined} base @param {string} [head]
 * @returns {ChangedPaths}
 */
export const pushChangedPaths = (root, base, head = "HEAD") => {
  if (base === undefined || base.length === 0) {
    return { error: "no earlier passing CI run to compare against" };
  }
  if (!commitPattern.test(base) || /^0+$/u.test(base)) {
    return { error: `${baseVariable} is not a commit id` };
  }
  const short = base.slice(0, 12);
  if (runGit(root, ["cat-file", "-e", `${base}^{commit}`]).status !== 0) {
    return { error: `base ${short} is not in the fetched history` };
  }
  if (runGit(root, ["merge-base", "--is-ancestor", base, head]).status !== 0) {
    return { error: `base ${short} is not an ancestor of ${head}` };
  }
  const diff = runGit(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    head,
  ]);
  return diff.status === 0
    ? { paths: nulSeparated(diff.stdout) }
    : { error: `git could not diff ${short}..${head}` };
};

/**
 * @param {Readonly<{ base?: string; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {ChangedPaths}
 */
export const changedPathsFor = ({ base, environment, root }) => {
  if (base !== undefined) return localChangedPaths(root, base);
  if (environment.GITHUB_EVENT_NAME === "pull_request") {
    return pullRequestChangedPaths(root);
  }
  if (environment.GITHUB_EVENT_NAME === "push") {
    return pushChangedPaths(root, environment[baseVariable]);
  }
  if (environment.GITHUB_EVENT_NAME === "merge_group") {
    const base = environment[baseVariable];
    return base === undefined || base.length === 0
      ? { error: "the merge group has no base commit to compare against" }
      : pushChangedPaths(root, base);
  }
  return { error: "no base outside CI (pass --base <ref> to narrow it)" };
};

/** @param {unknown} item @returns {WorkspacePackage} */
const workspacePackage = (item) => {
  const name = isRecord(item) ? item.name : undefined;
  const path = isRecord(item) ? item.path : undefined;
  if (typeof name !== "string" || typeof path !== "string") {
    throw new TypeError("turbo ls returned an invalid package entry.");
  }
  return {
    name: requirePackageName(name, "turbo ls"),
    path: path.replaceAll("\\", "/"),
  };
};

/**
 * Workspace packages that match the filters; no filter lists every package.
 * @param {string} root @param {ReadonlyArray<string>} filters
 * @returns {ReadonlyArray<WorkspacePackage>}
 */
export const listWorkspacePackages = (root, filters) => {
  const result = runCommand({
    arguments: ["ls", ...filters, "--output=json"],
    command: turboExecutable,
    cwd: root,
    environment: { [telemetryVariable]: "1" },
    maximumBufferBytes: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `turbo ls failed; run pnpm install first.\n${result.stderr.trim()}`,
    );
  }
  const parsed = /** @type {unknown} */ (
    JSON.parse(result.stdout.slice(result.stdout.indexOf("{")))
  );
  const packages = isRecord(parsed) ? parsed.packages : undefined;
  const items = isRecord(packages) ? packages.items : undefined;
  if (!Array.isArray(items)) {
    throw new TypeError("turbo ls returned no package list.");
  }
  return items.map((item) => workspacePackage(item));
};

/** `../` paths from a package file into `scripts/`: a file, a directory, a name prefix or a glob. */
const scriptReferencePattern = /(?:\.\.\/)+scripts\/[\w@./*?{},-]*/gu;
/** Relative paths in the string literals of a script: imports, URLs, file reads. */
const relativeLiteralPattern = /["'`](\.{1,2}\/[\w@./*?{},-]*)/gu;
const binaryPattern = /\.(?:gif|ico|jpe?g|otf|png|ttf|webp|woff2?)$/u;
const codePattern = /\.[cm]?[jt]sx?$/u;

/** @typedef {Readonly<{ names: ReadonlyArray<string>; reference: string }>} Seed A reference into `scripts/` and the packages that make it. */

/** @param {string} root @param {string} path */
const readText = (root, path) =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";

/**
 * A reference made in `directory`, as a repository path without a trailing slash.
 * @param {string} directory @param {string} reference
 */
const resolveReference = (directory, reference) =>
  posix.join(directory, reference).replace(/\/$/u, "");

/**
 * Whether a reference covers a path: the file, a directory or name prefix, or a glob.
 * @param {string} path @param {string} reference
 */
const reaches = (path, reference) =>
  path.startsWith(reference) ||
  (/[*?]/u.test(reference) && matchesRootInput(path, reference));

/**
 * @param {string} root @param {ReadonlyArray<string>} files @param {ReadonlyArray<WorkspacePackage>} packages
 * @returns {ReadonlyArray<Seed>}
 */
const packageSeeds = (root, files, packages) =>
  files.flatMap((path) => {
    const owner = owningPackage(path, packages);
    return owner === undefined ||
      isDocumentationPath(path) ||
      binaryPattern.test(path)
      ? []
      : [...readText(root, path).matchAll(scriptReferencePattern)]
          .map(([match]) => resolveReference(posix.dirname(path), match))
          .filter((reference) => reference.startsWith(scriptsPrefix))
          .map((reference) => ({ names: [owner.name], reference }));
  });

/**
 * A task without a package applies to every package.
 * @param {ReadonlyArray<RootInput>} rootInputs @param {ReadonlyArray<WorkspacePackage>} packages
 * @returns {ReadonlyArray<Seed>}
 */
const inputSeeds = (rootInputs, packages) =>
  rootInputs
    .filter(({ glob }) => glob.startsWith(scriptsPrefix))
    .map(({ glob, packageName }) => ({
      names:
        packageName === undefined
          ? packages.map(({ name }) => name)
          : [packageName],
      reference: glob,
    }));

/**
 * The scripts that a script's relative string literals point at.
 * @param {string} root @param {ReadonlyArray<string>} scripts @param {string} file
 */
const referencedScripts = (root, scripts, file) =>
  codePattern.test(file)
    ? [...readText(root, file).matchAll(relativeLiteralPattern)]
        .map(([, literal = ""]) =>
          resolveReference(posix.dirname(file), literal),
        )
        .filter((reference) => reference.startsWith(scriptsPrefix))
        .flatMap((reference) =>
          scripts.filter((path) => reaches(path, reference)),
        )
    : [];

/**
 * Every script a seed reaches, with the packages that reach it, following the
 * relative paths in the scripts' string literals.
 * @param {string} root @param {ReadonlyArray<string>} scripts @param {ReadonlyArray<Seed>} seeds
 */
const closureOf = (root, scripts, seeds) => {
  /** @type {Map<string, Set<string>>} */
  const reached = new Map();
  /** @param {string} file @param {ReadonlyArray<string>} names */
  const visit = (file, names) => {
    const known = reached.get(file) ?? new Set();
    reached.set(file, known);
    if (names.every((name) => known.has(name))) return;
    names.forEach((name) => known.add(name));
    referencedScripts(root, scripts, file).forEach((next) => {
      visit(next, names);
    });
  };
  seeds.forEach(({ names, reference }) => {
    scripts
      .filter((path) => reaches(path, reference))
      .forEach((path) => {
        visit(path, names);
      });
  });
  return reached;
};

/**
 * The files under the scripts and the packages, tracked or not.
 * @param {string} root @param {ReadonlyArray<WorkspacePackage>} packages
 */
const listFiles = (root, packages) => {
  const listing = runGit(root, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    scriptsPrefix,
    ...packages.map(({ path }) => path),
  ]);
  // The index still lists a file deleted from the working tree; drop it.
  return listing.status === 0
    ? nulSeparated(listing.stdout).filter((path) =>
        existsSync(join(root, path)),
      )
    : undefined;
};

/**
 * @param {ReadonlyArray<string>} files
 * @param {Readonly<{ packages: ReadonlyArray<WorkspacePackage>; root: string; rootInputs: ReadonlyArray<RootInput> }>} input
 * @returns {ScriptReach}
 */
const reachOf = (files, { packages, root, rootInputs }) => {
  const seeds = [
    ...packageSeeds(root, files, packages),
    ...inputSeeds(rootInputs, packages),
  ];
  const reached = closureOf(
    root,
    files.filter((path) => path.startsWith(scriptsPrefix)),
    seeds,
  );
  const known = new Set(files);
  return (path) =>
    known.has(path)
      ? [
          ...new Set([
            ...seeds
              .filter(({ reference }) => reaches(path, reference))
              .flatMap(({ names }) => names),
            ...(reached.get(path) ?? []),
          ]),
        ].toSorted()
      : undefined;
};

/**
 * The packages whose tasks reach each `scripts/` path, from facts in the
 * repository: the `../scripts/...` paths in a package's files (manifest
 * scripts and `--import` preloads, TypeScript and ESLint configurations,
 * tests), the `$TURBO_ROOT$/scripts/...` inputs in turbo.json, and the files
 * those scripts load, followed through the relative paths in their string
 * literals (a computed part of a path reaches its whole directory). A path
 * that a script builds by joining names at run time is invisible here:
 * declare it as a `$TURBO_ROOT$` input. Without a Git file list there is no
 * answer (`undefined`), and every script stays global.
 * @param {Readonly<{ packages: ReadonlyArray<WorkspacePackage>; root: string; rootInputs: ReadonlyArray<RootInput> }>} input
 * @returns {ScriptReach | undefined}
 */
export const readScriptReach = (input) => {
  const files = listFiles(input.root, input.packages);
  return files === undefined ? undefined : reachOf(files, input);
};

/**
 * @param {string} root @param {ReadonlyArray<string>} changedPaths
 * @returns {ChangeScope}
 */
export const scopeForPaths = (root, changedPaths) => {
  if (changedPaths.length > maximumChangedPaths) {
    return { kind: "all", reason: "too many changed paths to attribute" };
  }
  const packages = listWorkspacePackages(root, []);
  const rootInputs = readRootInputs(
    JSON.parse(readFileSync(join(root, "turbo.json"), "utf8")),
  );
  const scope = classifyChanges({
    changedPaths,
    packages,
    rootInputs,
    ...(changedPaths.some(
      (path) => path.startsWith(scriptsPrefix) && !isDocumentationPath(path),
    )
      ? { scriptReach: readScriptReach({ packages, root, rootInputs }) }
      : {}),
  });
  if (scope.kind !== "packages") return scope;
  const dependents = listWorkspacePackages(
    root,
    scope.names.map((name) => `--filter=...${name}`),
  );
  return { ...scope, names: dependents.map(({ name }) => name) };
};

/**
 * @param {string} root @param {ChangedPaths} changes
 * @returns {ChangeScope}
 */
const scopeForChanges = (root, changes) =>
  "error" in changes
    ? { kind: "all", reason: `${changes.error}; running everything` }
    : scopeForPaths(root, changes.paths);

/**
 * @param {Readonly<{ base?: string; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {ChangeScope}
 */
export const resolveChangeScope = (input) =>
  scopeForChanges(input.root, changedPathsFor(input));

/**
 * A path plan runs when a changed path matches one of the globs, or when the
 * changes are unknown.
 * @param {ChangedPaths} changes @param {ReadonlyArray<string>} globs
 * @returns {Readonly<{ reason: string; run: boolean }>}
 */
export const planForPaths = (changes, globs) => {
  if ("error" in changes) {
    return { reason: `${changes.error}; running`, run: true };
  }
  const matching = changes.paths.filter(
    (path) =>
      !isDocumentationPath(path) &&
      globs.some((glob) => matchesRootInput(path, glob)),
  );
  const count = String(changes.paths.length);
  return matching.length === 0
    ? {
        reason: `none of ${count} changed path(s) match ${globs.join(", ")}`,
        run: false,
      }
    : {
        reason: `${String(matching.length)} of ${count} changed path(s) match, first ${matching[0] ?? ""}`,
        run: true,
      };
};

/** @param {ChangeScope} scope */
export const describeScope = (scope) => {
  if (scope.kind === "packages") {
    return `affected packages ${scope.names.join(", ")} (${scope.reason})`;
  }
  return `${scope.kind === "all" ? "every package" : "no package"} (${scope.reason})`;
};

/** @param {Readonly<{ options: ScopeOptions; root: string; scope: ChangeScope }>} input */
const selectionFor = ({ options, root, scope }) =>
  selectPackages(scope, {
    allNames: listWorkspacePackages(root, []).map(({ name }) => name),
    exclude: options.exclude,
    include: options.include,
  });

/**
 * The arguments Turborepo runs with, or undefined when the change selects no
 * package. A scope of every package that selects none throws, so a job that
 * runs everything never passes without running a task.
 * @param {Readonly<{ options: ScopeOptions; root: string; scope: ChangeScope }>} input
 * @returns {ReadonlyArray<string> | undefined}
 */
export const scopedTurboArguments = (input) => {
  const selection = selectionFor(input);
  if (selection.all || selection.names.length > 0) {
    return filteredTurboArguments(input.options.turboArguments, selection);
  }
  if (input.scope.kind === "all") {
    throw new Error(
      `turbo ${input.options.turboArguments.join(" ")}: its --include and --exclude options leave no workspace package`,
    );
  }
  return;
};

/** @param {Readonly<{ options: ScopeOptions; root: string; scope: ChangeScope }>} input */
const runScopedTurbo = (input) => {
  const turboArguments = scopedTurboArguments(input);
  if (turboArguments === undefined) {
    console.info(
      `Skipping turbo ${input.options.turboArguments.join(" ")}: no selected package changed.`,
    );
    return 0;
  }
  const result = spawnSync(turboExecutable, turboArguments, {
    cwd: input.root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

/**
 * Writes `<name>=<value>` for a later `if:` in the workflow.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; name?: string | undefined; value: string }>} output
 */
const writeGithubOutput = ({ environment, name, value }) => {
  const outputPath = environment.GITHUB_OUTPUT;
  if (name !== undefined && outputPath !== undefined) {
    appendFileSync(outputPath, `${name}=${value}\n`);
  }
};

/** @param {PackageSelection} selection @param {boolean} toolingOnly */
const describeSelection = (selection, toolingOnly) => {
  if (selection.all) return "every package";
  if (toolingOnly) return "the tooling alone";
  return `packages ${selection.names.join(", ") || "none"}`;
};

/**
 * A plan with no package filter also runs for a change to the tooling alone,
 * because the tooling tests share a job with the package tests. A plan with
 * `--include` and `--path` runs when either one selects the change.
 * @param {Readonly<{ options: ScopeOptions; root: string; scope: ChangeScope }>} input
 * @param {Readonly<{ changes: ChangedPaths; environment: Readonly<NodeJS.ProcessEnv> }>} context
 */
const reportPlan = (input, { changes, environment }) => {
  const selection = selectionFor(input);
  const { exclude, githubOutput, include, paths } = input.options;
  const toolingOnly =
    input.scope.kind === "tooling" && include.length + exclude.length === 0;
  const byPath = paths.length === 0 ? undefined : planForPaths(changes, paths);
  const run =
    selection.all ||
    selection.names.length > 0 ||
    toolingOnly ||
    byPath?.run === true;
  console.info(
    `${githubOutput ?? "plan"}: ${run ? "runs" : "skips"} (${describeSelection(selection, toolingOnly)}${byPath === undefined ? "" : `; ${byPath.reason}`})`,
  );
  writeGithubOutput({
    environment,
    ...(githubOutput === undefined ? {} : { name: githubOutput }),
    value: String(run),
  });
  return 0;
};

/**
 * @param {Readonly<{ changes: ChangedPaths; environment: Readonly<NodeJS.ProcessEnv>; options: ScopeOptions }>} input
 */
const reportPathPlan = ({ changes, environment, options }) => {
  const plan = planForPaths(changes, options.paths);
  console.info(
    `${options.githubOutput ?? "plan"}: ${plan.run ? "runs" : "skips"} (${plan.reason})`,
  );
  writeGithubOutput({
    environment,
    ...(options.githubOutput === undefined
      ? {}
      : { name: options.githubOutput }),
    value: String(plan.run),
  });
  return 0;
};

/**
 * The count of commits a push run covers: those since the change base. Over
 * one when a newer push replaced an earlier run of main, or that run failed.
 * One when Git cannot count them: the scope is then every package already.
 * @param {string} root @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const commitsCovered = (root, environment) => {
  const base = environment[baseVariable] ?? "";
  if (environment.GITHUB_EVENT_NAME !== "push" || !commitPattern.test(base)) {
    return 1;
  }
  const count = runGit(root, [
    "rev-list",
    "--count",
    "--first-parent",
    `${base}..HEAD`,
  ]);
  return count.status === 0 ? Number(count.stdout.trim()) : 1;
};

/**
 * A push to main tests every package after a change to the tooling alone, so a
 * script whose reach this model misses still meets every package test on main.
 * A run that covers two commits or more cannot tell whether one of them
 * changed the tooling alone, so it tests every package when any changed it.
 * One commit that changes a package and the tooling together keeps its scope:
 * the run that tested its packages vouches for it, and main adds no test.
 * @param {ChangeScope} scope @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {number} [commits] the count of commits the run covers
 * @returns {ChangeScope}
 */
export const mainBackstop = (scope, environment, commits = 1) => {
  const among =
    commits > 1 && scope.kind === "packages" && scope.tooling === true;
  return environment.GITHUB_EVENT_NAME === "push" &&
    (scope.kind === "tooling" || among)
    ? {
        kind: "all",
        reason: `${scope.reason}${among ? ` in ${String(commits)} commits` : ""}; a push to main tests every package`,
      }
    : scope;
};

/**
 * The scope a job runs: every package when its scope job did not succeed
 * (`MAIA_SCOPE_UNKNOWN=true`), since a diff read again could select nothing;
 * otherwise the change's own scope.
 * @param {Readonly<{ changes: ChangedPaths; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {ChangeScope}
 */
export const jobScope = ({ changes, environment, root }) =>
  environment[unknownScopeVariable] === "true"
    ? { kind: "all", reason: "the scope job did not succeed" }
    : mainBackstop(
        scopeForChanges(root, changes),
        environment,
        commitsCovered(root, environment),
      );

/**
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {number} the exit code
 */
export const runChangeScope = ({ arguments_, environment, root }) => {
  const options = withListedPaths(parseScopeArguments(arguments_));
  if (options.mode === "base" || options.mode === "tested") {
    throw new Error(usage);
  }
  const changes = changedPathsFor({
    ...(options.base === undefined ? {} : { base: options.base }),
    environment,
    root,
  });
  if (options.paths.length > 0 && options.include.length === 0) {
    return reportPathPlan({ changes, environment, options });
  }
  const scope = jobScope({ changes, environment, root });
  console.info(`Change scope: ${describeScope(scope)}`);
  const input = { options, root, scope };
  return options.mode === "turbo"
    ? runScopedTurbo(input)
    : reportPlan(input, { changes, environment });
};

/** @param {Readonly<NodeJS.ProcessEnv>} environment */
const workflowFile = (environment) => {
  const repository = environment.GITHUB_REPOSITORY ?? "";
  const reference = environment.GITHUB_WORKFLOW_REF ?? "";
  const prefix = `${repository}/.github/workflows/`;
  const file = reference.startsWith(prefix)
    ? reference.slice(prefix.length).split("@", 1)[0]
    : undefined;
  return file !== undefined && /^[\w.-]+\.ya?ml$/u.test(file)
    ? file
    : undefined;
};

/**
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} file @param {string} branch
 */
const runsUrl = (environment, file, branch) => {
  const url = repositoryApiUrl(environment, `actions/workflows/${file}/runs`);
  url.searchParams.set("branch", branch);
  url.searchParams.set("event", "push");
  url.searchParams.set("exclude_pull_requests", "true");
  url.searchParams.set("per_page", "10");
  url.searchParams.set("status", "success");
  return url;
};

/** @param {Readonly<NodeJS.ProcessEnv>} environment */
const greenRunsUrl = (environment) => {
  const file = workflowFile(environment);
  const branch = environment.GITHUB_REF_NAME ?? "";
  return file === undefined || branch.length === 0
    ? undefined
    : runsUrl(environment, file, branch);
};

/**
 * The query already filters by branch, event and conclusion; each run is
 * checked again so a changed API cannot widen the base.
 * @param {unknown} body @param {Readonly<{ branch: string; current: string | undefined }>} expected
 * @returns {GreenBase}
 */
const newestOtherRun = (body, { branch, current }) => {
  const runs = isRecord(body) ? body.workflow_runs : undefined;
  const run = Array.isArray(runs)
    ? runs.find(
        (candidate) =>
          isRecord(candidate) &&
          typeof candidate.head_sha === "string" &&
          candidate.head_sha !== current &&
          candidate.conclusion === "success" &&
          candidate.event === "push" &&
          candidate.head_branch === branch,
      )
    : undefined;
  const sha = isRecord(run) ? run.head_sha : undefined;
  if (typeof sha !== "string" || !commitPattern.test(sha)) {
    return { reason: "no earlier passing push run of this workflow" };
  }
  return {
    base: sha,
    url: isRecord(run) && typeof run.html_url === "string" ? run.html_url : "",
  };
};

/**
 * The newest commit on this branch, other than the one under test, whose push
 * run of this workflow passed. Pull requests need no base.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson: FetchJson }>} input
 * @returns {Promise<GreenBase>}
 */
export const findGreenBase = async ({ environment, fetchJson }) => {
  if (environment.GITHUB_EVENT_NAME !== "push") {
    return { reason: "only pushes use a passing-run base" };
  }
  const url = greenRunsUrl(environment);
  const token = environment.GITHUB_TOKEN ?? "";
  if (url === undefined || token.length === 0) {
    return {
      reason:
        "GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_REF_NAME or GITHUB_WORKFLOW_REF is missing",
    };
  }
  try {
    return newestOtherRun(await fetchJson(url, token), {
      branch: environment.GITHUB_REF_NAME ?? "",
      current: environment.GITHUB_SHA,
    });
  } catch (error) {
    return {
      reason: `the GitHub API failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
};

/**
 * A merge group's base is the commit the queue built the group on, which the
 * workflow passes in from the event. A scoped job checks out depth 100, and
 * the group's commit sits one commit per queued pull request above the base.
 * Whatever the history lacks widens the scope to everything.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {GreenBase}
 */
const findMergeGroupBase = (environment) => {
  const base = environment[mergeGroupBaseVariable] ?? "";
  return commitPattern.test(base)
    ? { base, url: "" }
    : { reason: `${mergeGroupBaseVariable} is not a commit id` };
};

/**
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson?: FetchJson; options: ScopeOptions }>} input
 * @returns {Promise<number>} the exit code
 */
export const runBaseMode = async ({
  environment,
  fetchJson = fetchGitHubJson,
  options,
}) => {
  const mergeGroup = environment.GITHUB_EVENT_NAME === "merge_group";
  const found = mergeGroup
    ? findMergeGroupBase(environment)
    : await findGreenBase({ environment, fetchJson });
  console.info(
    "base" in found
      ? `Change base: ${found.base} (${mergeGroup ? "the merge group's base commit" : `newest passing run ${found.url}`})`
      : `Change base: none (${found.reason}); scoped jobs run everything`,
  );
  writeGithubOutput({
    environment,
    ...(options.githubOutput === undefined
      ? {}
      : { name: options.githubOutput }),
    value: "base" in found ? found.base : "",
  });
  return 0;
};

/**
 * @typedef {Readonly<{ reason: string; tested: boolean }>} TestedTree
 * @typedef {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson: FetchJson }>} GitHubApi
 * @typedef {Readonly<{ head: string; tree: string }>} TreeClaim A pull request head and the tree its run must have tested.
 * @typedef {Readonly<{ parent: string; sha: string; tree: string }>} Landed A commit of the push, with its sole parent.
 * @typedef {(milliseconds: number) => Promise<unknown>} Sleep A wait; tests pass one that returns at once.
 * @typedef {GitHubApi & Readonly<{ root: string; sleep: Sleep }>} PushCheck The GitHub API, the checkout of the push and the wait before a repeated lookup.
 */

const mainRef = "refs/heads/main";
/** Other workflows run on the same head; a run of this one vouches for the tree. */
const ciWorkflowPath = ".github/workflows/ci.yml";
/** A push of more commits than this runs the tests: each needs its own lookups. */
const maximumLanded = 20;

/** @param {unknown} value @returns {ReadonlyArray<unknown>} */
const listOf = (value) => (Array.isArray(value) ? value : []);

/** @param {GitHubApi} api @param {string} path @param {Readonly<Record<string, string>>} query */
const readRepository = ({ environment, fetchJson }, path, query) => {
  const url = repositoryApiUrl(environment, path);
  url.search = new URLSearchParams(query).toString();
  return fetchJson(url, environment.GITHUB_TOKEN ?? "");
};

/** @param {string} reason @returns {TestedTree} */
const untested = (reason) => ({ reason, tested: false });

/**
 * The change base of a push to main: a commit id that is an ancestor of HEAD in
 * the fetched history. @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} root
 * @returns {TestedTree | Readonly<{ base: string }>}
 */
const changeBaseOf = (environment, root) => {
  if (
    environment.GITHUB_EVENT_NAME !== "push" ||
    environment.GITHUB_REF !== mainRef
  ) {
    return untested("only a push to main can reuse earlier runs' tests");
  }
  const base = environment[baseVariable] ?? "";
  const short = base.slice(0, 12) || "none";
  if (!commitPattern.test(base)) {
    return untested(`the change base ${short} is not a commit id`);
  }
  return runGit(root, ["merge-base", "--is-ancestor", base, "HEAD"]).status ===
    0
    ? { base }
    : untested(
        `the change base ${short} is not an ancestor of HEAD in the fetched history`,
      );
};

/**
 * The first-parent commits after the base, oldest first, or `undefined` when
 * Git fails. The list stops one commit past the most a push may land.
 * @param {string} root @param {string} base
 */
const firstParentLine = (root, base) => {
  const log = runGit(root, [
    "log",
    "--first-parent",
    "--format=%H %T %P",
    `--max-count=${String(maximumLanded + 1)}`,
    `${base}..HEAD`,
  ]);
  return log.status === 0
    ? log.stdout
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => {
          const [sha = "", tree = "", ...parents] = line.trim().split(" ");
          return { parents, sha, tree };
        })
        .toReversed()
    : undefined;
};

/**
 * The commits a push to main landed after the change base, oldest first: 1 to
 * 20 of them, each with one parent. With one parent each, the first-parent line
 * from HEAD down to the base leaves no commit out and cannot step around the
 * base.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} root
 * @returns {TestedTree | Readonly<{ landed: ReadonlyArray<Landed> }>}
 */
const landedSinceBase = (environment, root) => {
  const found = changeBaseOf(environment, root);
  if ("reason" in found) return found;
  const short = found.base.slice(0, 12);
  const line = firstParentLine(root, found.base);
  if (line === undefined) {
    return untested(`git could not list the commits after ${short}`);
  }
  if (line.length === 0) {
    return untested(`no commit after the change base ${short}`);
  }
  if (line.length > maximumLanded) {
    return untested(
      `more than ${String(maximumLanded)} commits after the change base ${short}`,
    );
  }
  const merge = line.find(({ parents }) => parents.length !== 1);
  return merge === undefined
    ? {
        landed: line.map(({ parents: [parent = ""], sha, tree }) => ({
          parent,
          sha,
          tree,
        })),
      }
    : untested(
        `commit ${merge.sha.slice(0, 12)} has ${String(merge.parents.length)} parents, so no run tested it on its own`,
      );
};

/**
 * The run, if it passed as a pull request run of this CI workflow and this
 * repository, and an unexpired artifact records that it tested the tree.
 * @param {GitHubApi} api @param {unknown} run @param {TreeClaim} claim
 */
const runThatTested = async (api, run, { head, tree }) => {
  if (
    !isRecord(run) ||
    typeof run.id !== "number" ||
    run.path !== ciWorkflowPath ||
    run.event !== "pull_request"
  ) {
    return;
  }
  const body = await readRepository(
    api,
    `actions/runs/${String(run.id)}/artifacts`,
    { name: `tested-tree-${tree}`, ["per_page"]: "10" },
  );
  const artifacts = listOf(isRecord(body) ? body.artifacts : undefined).flatMap(
    (artifact) =>
      isRecord(artifact) && artifact.expired === false
        ? [String(artifact.name)]
        : [],
  );
  const repository = api.environment.GITHUB_REPOSITORY ?? "";
  return isGreenCiRun(run, { artifacts, repository, sha: head, tree })
    ? run
    : undefined;
};

/** @param {GitHubApi} api @param {TreeClaim} claim */
const testingRunOfHead = async (api, claim) => {
  const body = await readRepository(api, "actions/runs", {
    event: "pull_request",
    ["head_sha"]: claim.head,
    ["per_page"]: "100",
    status: "success",
  });
  const runs = await Promise.all(
    listOf(isRecord(body) ? body.workflow_runs : undefined).map((run) =>
      runThatTested(api, run, claim),
    ),
  );
  return runs.find((run) => run !== undefined);
};

/** The head commits of the pull requests GitHub ties to a commit. @param {unknown} body */
const pullRequestHeads = (body) =>
  listOf(body).flatMap((pull) => {
    const head =
      isRecord(pull) && isRecord(pull.head) ? pull.head.sha : undefined;
    return typeof head === "string" && commitPattern.test(head) ? [head] : [];
  });

/**
 * @param {GitHubApi} api @param {Readonly<{ sha: string; tree: string }>} commit
 * @returns {Promise<TestedTree>}
 */
const findTestingRun = async (api, { sha, tree }) => {
  const heads = pullRequestHeads(
    await readRepository(api, `commits/${sha}/pulls`, { ["per_page"]: "100" }),
  );
  const runs = await Promise.all(
    heads.map((head) => testingRunOfHead(api, { head, tree })),
  );
  const run = runs.find((candidate) => candidate !== undefined);
  if (run !== undefined) {
    return {
      reason: `a passing pull request run tested this tree: ${String(run.html_url ?? "")}`,
      tested: true,
    };
  }
  return untested(
    heads.length === 0
      ? "no pull request is associated with the commit"
      : `no passing pull request run of this repository tested tree ${tree.slice(0, 12)}`,
  );
};

/** The wait before the one repeat of a merge group lookup that found no passing run. */
const mergeGroupRepeatMilliseconds = 10_000;

/**
 * One listing of the merge group runs of a commit: `url` links the first
 * passing run of this workflow and repository, and `missing` says why there is
 * none. The query names no status: this code checks the outcome of each run,
 * not the server's filter. @param {GitHubApi} api @param {string} sha
 * @returns {Promise<Readonly<{ missing: string } | { url: string }>>}
 */
const listMergeGroupRuns = async (api, sha) => {
  const body = await readRepository(api, "actions/runs", {
    event: "merge_group",
    ["head_sha"]: sha,
    ["per_page"]: "100",
  });
  const listed = isRecord(body) ? body.workflow_runs : undefined;
  if (!Array.isArray(listed)) {
    return {
      missing: "the merge group lookup failed: the answer holds no run list",
    };
  }
  const repository = api.environment.GITHUB_REPOSITORY ?? "";
  const runs = listed.flatMap((/** @type {unknown} */ run) =>
    isRecord(run) &&
    run.event === "merge_group" &&
    run.head_sha === sha &&
    run.path === ciWorkflowPath &&
    isRecord(run.head_repository) &&
    run.head_repository.full_name === repository
      ? [run]
      : [],
  );
  const passed = runs.find((run) => run.conclusion === "success");
  return passed === undefined
    ? {
        missing: `no passing merge group run: the listing held ${String(runs.length)} of this workflow's runs`,
      }
    : { url: String(passed.html_url ?? "") };
};

/**
 * The passing merge group run of this workflow and repository for the commit.
 * The queue ran the tests on that commit, on top of its parent, before the
 * commit landed. A listing without that run gets one more request after a
 * fixed wait, and the second answer stands; a request that fails gets none.
 * @param {PushCheck} check @param {string} sha
 */
const mergeGroupRunOf = async (check, sha) => {
  const first = await listMergeGroupRuns(check, sha);
  if ("url" in first) return first;
  await check.sleep(mergeGroupRepeatMilliseconds);
  return listMergeGroupRuns(check, sha);
};

/**
 * Whether earlier runs tested one commit of the push on its own. A commit that
 * changes the tooling alone fails: a push to main runs every package for it,
 * and a pull request or merge group runs none. Otherwise a pull request run or
 * a merge group run must vouch for it. The path check comes first because it
 * needs no lookup. @param {PushCheck} check @param {Landed} commit
 * @returns {Promise<TestedTree>}
 */
const testedOnItsOwn = async (check, { parent, sha, tree }) => {
  const short = sha.slice(0, 12);
  const changes = pushChangedPaths(check.root, parent, sha);
  if ("error" in changes) return untested(`commit ${short}: ${changes.error}`);
  const scope = scopeForPaths(check.root, changes.paths);
  const pushed = mainBackstop(scope, check.environment);
  if (pushed !== scope) return untested(`commit ${short}: ${pushed.reason}`);
  const pull = await findTestingRun(check, { sha, tree });
  if (pull.tested) return pull;
  const group = await mergeGroupRunOf(check, sha);
  return "missing" in group
    ? untested(
        `commit ${short}: ${group.missing} (asked twice); ${pull.reason}`,
      )
    : {
        reason: `a passing merge group run tested this commit: ${group.url}`,
        tested: true,
      };
};

/**
 * Walks the commits in order and stops at the first that no run vouches for.
 * @param {PushCheck} check @param {ReadonlyArray<Landed>} commits @param {ReadonlyArray<string>} [proofs]
 * @returns {Promise<TestedTree>}
 */
const testedChain = async (check, commits, proofs = []) => {
  const [commit, ...later] = commits;
  if (commit === undefined) return { reason: proofs.join("; "), tested: true };
  const found = await testedOnItsOwn(check, commit);
  return found.tested
    ? testedChain(check, later, [...proofs, found.reason])
    : found;
};

/**
 * Whether a push to main lands commits that earlier runs have already tested,
 * so its own tests would repeat them. The change base is the newest commit of
 * main whose push run passed. Each commit after it, up to HEAD, needs a run
 * that tested it on top of its parent: a passing merge group run for the
 * commit, or a passing pull request run that uploaded `tested-tree-<its tree>`.
 *
 * Why that suffices: the base is green. A run tested the first commit after the
 * base on top of the base, so base plus that commit is green. A run tested the
 * second on top of the first, and so on up to HEAD, so every change since the
 * base has a passing test. The chain needs every link. Suppose main fails at
 * commit P and a later commit H has a run that tested H on top of P. That run
 * proves H's own change, not P. If the push of H skipped its tests, H would
 * become the newest green commit and P's failure would leave every later
 * scope. P sits on the chain between the base and H, so the push needs a
 * passing run for P as well, and a failing P has none.
 *
 * Anything short of that runs the tests: no base, a base that is not an
 * ancestor, no commit or more than 20, a merge commit, a commit with no
 * vouching run, a failed lookup. The lookups stop at the first such commit.
 * @param {Omit<PushCheck, "sleep"> & Readonly<{ sleep?: Sleep }>} input
 * @returns {Promise<TestedTree>}
 */
export const findTestedTree = async ({ sleep = delay, ...input }) => {
  try {
    const chain = landedSinceBase(input.environment, input.root);
    return "landed" in chain
      ? await testedChain({ ...input, sleep }, chain.landed)
      : chain;
  } catch (error) {
    return untested(
      `the lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

/**
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson?: FetchJson; options: ScopeOptions; root: string }>} input
 * @returns {Promise<number>} the exit code
 */
export const runTestedMode = async ({
  environment,
  fetchJson = fetchGitHubJson,
  options,
  root,
}) => {
  const { reason, tested } = await findTestedTree({
    environment,
    fetchJson,
    root,
  });
  console.info(
    `Tested tree: ${tested ? "yes" : "no"} (${reason}); ${tested ? "the test jobs are skipped" : "the test jobs run"}`,
  );
  writeGithubOutput({
    environment,
    name: options.githubOutput,
    value: String(tested),
  });
  return 0;
};

/** @param {ScopeOptions} options @param {ReadonlyArray<string>} arguments_ @returns {Promise<number>} */
const runCommandLine = async (options, arguments_) => {
  const environment = process.env;
  if (options.mode === "base") return runBaseMode({ environment, options });
  if (options.mode === "tested") {
    return runTestedMode({ environment, options, root: repositoryRoot });
  }
  return runChangeScope({ arguments_, environment, root: repositoryRoot });
};

if (isDirectRun(import.meta.url)) {
  try {
    const arguments_ = process.argv.slice(2);
    process.exitCode = await runCommandLine(
      parseScopeArguments(arguments_),
      arguments_,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
