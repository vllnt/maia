import { spawnSync } from "node:child_process";
import console from "node:console";
import { appendFileSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import process from "node:process";
import { URL } from "node:url";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand, runRepositoryGit } from "../lib/process.mjs";

/**
 * Decides which workspace packages a change can affect, so CI and the local
 * fast gate run Turborepo tasks for those packages and their dependents. A
 * path inside package X selects X, plus every package whose task declares
 * that path as a `$TURBO_ROOT$` input in turbo.json. Any other path except
 * documentation (root configuration, tooling, workflows, lockfile) widens the
 * scope to every package, and so does a missing base or a Git failure.
 *
 * The base depends on the run: a pull request diffs its merge commit against
 * the base parent; a push diffs against the newest commit whose CI run passed
 * (`MAIA_CHANGE_BASE`, found by the `base` mode); the local gate passes
 * `--base`; any other run uses the full scope.
 */

/** @typedef {Readonly<{ name: string; path: string }>} WorkspacePackage */
/** @typedef {Readonly<{ glob: string; packageName?: string }>} RootInput */

/**
 * @typedef {Readonly<
 *   | { kind: "all"; reason: string }
 *   | { kind: "none"; reason: string }
 *   | { kind: "packages"; names: ReadonlyArray<string>; reason: string }
 * >} ChangeScope
 */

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
 *   mode: "base" | "plan" | "turbo";
 *   turboArguments: ReadonlyArray<string>;
 * }>} ScopeOptions
 */

/** @typedef {Readonly<{ error: string } | { paths: ReadonlyArray<string> }>} ChangedPaths */

/**
 * @typedef {(url: URL, token: string) => Promise<unknown>} FetchJson
 * @typedef {Readonly<{ base: string; url: string } | { reason: string }>} GreenBase
 */

const turboRootPrefix = "$TURBO_ROOT$/";
const packageNamePattern =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const outputNamePattern = /^[a-z][a-z0-9-]*$/u;
const commitPattern = /^[0-9a-f]{40}$/u;
const maximumChangedPaths = 20_000;
const telemetryVariable = "TURBO_TELEMETRY_DISABLED";
/** The push base: the newest commit whose CI run passed. */
export const baseVariable = "MAIA_CHANGE_BASE";
/** The repository pin; it also serves fixture workspaces in tests. */
const turboExecutable = join(repositoryRoot, "node_modules", ".bin", "turbo");
const usage = `Usage:
  change-scope.mjs [--base <ref>] [--include <package>]... [--exclude <package>]... turbo <turbo arguments>
  change-scope.mjs [--base <ref>] [--include <package>]... [--exclude <package>]... [--github-output <name>] plan
  change-scope.mjs [--base <ref>] --path <glob>... [--github-output <name>] plan
  change-scope.mjs [--github-output <name>] base`;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Paths that feed no package task; the static checks still cover them. @param {string} path */
export const isDocumentationPath = (path) =>
  path.startsWith("docs/") || (!path.includes("/") && path.endsWith(".md"));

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
 * @param {string} path
 * @param {Readonly<{ packages: ReadonlyArray<WorkspacePackage>; rootInputs: ReadonlyArray<RootInput> }>} context
 * @returns {Readonly<{ global: string } | { names: ReadonlyArray<string> }>}
 */
const attributePath = (path, { packages, rootInputs }) => {
  const owner = owningPackage(path, packages);
  if (owner === undefined) {
    return isDocumentationPath(path)
      ? { names: [] }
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
 * Maps changed paths to the packages that own them, before dependents are
 * added. A pure function: tests need neither Git nor Turborepo.
 * @param {Readonly<{
 *   changedPaths: ReadonlyArray<string>;
 *   packages: ReadonlyArray<WorkspacePackage>;
 *   rootInputs: ReadonlyArray<RootInput>;
 * }>} input
 * @returns {ChangeScope}
 */
export const classifyChanges = ({ changedPaths, packages, rootInputs }) => {
  const attributions = changedPaths.map((path) =>
    attributePath(path, { packages, rootInputs }),
  );
  const global = attributions.find((entry) => "global" in entry);
  if (global !== undefined && "global" in global) {
    return { kind: "all", reason: global.global };
  }
  const names = [
    ...new Set(
      attributions.flatMap((entry) => ("names" in entry ? entry.names : [])),
    ),
  ].toSorted();
  const count = String(changedPaths.length);
  return names.length === 0
    ? { kind: "none", reason: `${count} changed path(s) touch no package` }
    : {
        kind: "packages",
        names,
        reason: `${count} changed path(s) touch ${names.join(", ")}`,
      };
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
  const invalid =
    (pathPlan && (options.mode !== "plan" || packageFilters > 0)) ||
    (options.mode === "base" &&
      (packageFilters > 0 || options.base !== undefined)) ||
    (options.mode === "turbo" && options.githubOutput !== undefined);
  if (invalid) throw new Error(usage);
  return options;
};

/**
 * Options come first; the first `base`, `plan` or `turbo` word ends them,
 * and every token after `turbo` goes to Turborepo unchanged.
 * @param {ReadonlyArray<string>} tokens
 * @param {OwnOptions} parsed
 * @returns {ScopeOptions}
 */
const parseTokens = (tokens, parsed) => {
  const [token, value, ...rest] = tokens;
  if ((token === "plan" || token === "base") && value === undefined) {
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
 * scope until a run passes. The base must be an ancestor of HEAD in the
 * fetched history; anything else (no passing run, a force push, a base older
 * than the fetch depth) widens the scope to everything.
 * @param {string} root @param {string | undefined} base
 * @returns {ChangedPaths}
 */
export const pushChangedPaths = (root, base) => {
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
  if (
    runGit(root, ["merge-base", "--is-ancestor", base, "HEAD"]).status !== 0
  ) {
    return { error: `base ${short} is not an ancestor of HEAD` };
  }
  const diff = runGit(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    "HEAD",
  ]);
  return diff.status === 0
    ? { paths: nulSeparated(diff.stdout) }
    : { error: `git could not diff ${short}..HEAD` };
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

/**
 * @param {string} root @param {ReadonlyArray<string>} changedPaths
 * @returns {ChangeScope}
 */
export const scopeForPaths = (root, changedPaths) => {
  if (changedPaths.length > maximumChangedPaths) {
    return { kind: "all", reason: "too many changed paths to attribute" };
  }
  const scope = classifyChanges({
    changedPaths,
    packages: listWorkspacePackages(root, []),
    rootInputs: readRootInputs(
      JSON.parse(readFileSync(join(root, "turbo.json"), "utf8")),
    ),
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
  const matching = changes.paths.filter((path) =>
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

/** @param {Readonly<{ options: ScopeOptions; root: string; scope: ChangeScope }>} input */
const runScopedTurbo = (input) => {
  const selection = selectionFor(input);
  const command = input.options.turboArguments.join(" ");
  if (!selection.all && selection.names.length === 0) {
    console.info(`Skipping turbo ${command}: no selected package changed.`);
    return 0;
  }
  const result = spawnSync(
    turboExecutable,
    filteredTurboArguments(input.options.turboArguments, selection),
    { cwd: input.root, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
};

/**
 * Writes `<name>=<value>` for a later `if:` in the workflow.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; name?: string; value: string }>} output
 */
const writeGithubOutput = ({ environment, name, value }) => {
  const outputPath = environment.GITHUB_OUTPUT;
  if (name !== undefined && outputPath !== undefined) {
    appendFileSync(outputPath, `${name}=${value}\n`);
  }
};

/**
 * @param {Readonly<{ options: ScopeOptions; root: string; scope: ChangeScope }>} input
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const reportPlan = (input, environment) => {
  const selection = selectionFor(input);
  const run = selection.all || selection.names.length > 0;
  const label = input.options.githubOutput ?? "plan";
  console.info(
    `${label}: ${run ? "runs" : "skips"} (${selection.all ? "every package" : `packages ${selection.names.join(", ") || "none"}`})`,
  );
  writeGithubOutput({
    environment,
    ...(input.options.githubOutput === undefined
      ? {}
      : { name: input.options.githubOutput }),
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
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {number} the exit code
 */
export const runChangeScope = ({ arguments_, environment, root }) => {
  const options = parseScopeArguments(arguments_);
  if (options.mode === "base") throw new Error(usage);
  const changes = changedPathsFor({
    ...(options.base === undefined ? {} : { base: options.base }),
    environment,
    root,
  });
  if (options.paths.length > 0) {
    return reportPathPlan({ changes, environment, options });
  }
  const scope = scopeForChanges(root, changes);
  console.info(`Change scope: ${describeScope(scope)}`);
  const input = { options, root, scope };
  return options.mode === "turbo"
    ? runScopedTurbo(input)
    : reportPlan(input, environment);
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
  const api = environment.GITHUB_API_URL ?? "https://api.github.com";
  const url = new URL(
    `${api}/repos/${environment.GITHUB_REPOSITORY ?? ""}/actions/workflows/${file}/runs`,
  );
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

/** @type {FetchJson} */
const fetchGitHubJson = async (url, token) => {
  const response = await globalThis.fetch(url, {
    headers: {
      ["Accept"]: "application/vnd.github+json",
      ["Authorization"]: `Bearer ${token}`,
      ["X-GitHub-Api-Version"]: "2022-11-28",
    },
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return /** @type {unknown} */ (await response.json());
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
  const green = await findGreenBase({ environment, fetchJson });
  console.info(
    "base" in green
      ? `Change base: ${green.base} (newest passing run ${green.url})`
      : `Change base: none (${green.reason}); scoped jobs run everything`,
  );
  writeGithubOutput({
    environment,
    ...(options.githubOutput === undefined
      ? {}
      : { name: options.githubOutput }),
    value: "base" in green ? green.base : "",
  });
  return 0;
};

if (isDirectRun(import.meta.url)) {
  try {
    const arguments_ = process.argv.slice(2);
    const options = parseScopeArguments(arguments_);
    process.exitCode =
      options.mode === "base"
        ? await runBaseMode({ environment: process.env, options })
        : runChangeScope({
            arguments_,
            environment: process.env,
            root: repositoryRoot,
          });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
