import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  checkProgram,
  countNames,
  fixedRuns,
  islandsReport,
  islandsReportFlags,
  nextProgramBaseline,
  ratchetFindings,
} from "./native-gate/native-outcome.mjs";

/**
 * The native gate. `pnpm native:gate --help` says what it checks, and
 * docs/contributing/development.mdx#native-gate why. Dynamic statements and
 * fences count in the package's own files and no others, so a dependency
 * upgrade cannot move them; a blocker counts wherever the program reaches it,
 * and a dependency's blocker fails unless the reviewed acceptedBlockers list
 * of the baseline file names it. The native programs pass on outcomes
 * instead (native-outcome.mjs): their default build stands alone and prints
 * what Node prints.
 */

export const baselinePath = "scripts/quality/native-gate-baselines.json";
/** scriptc's own install root, outside the workspace: no other command installs it. */
export const toolsPath = "scripts/quality/native";
export const scriptcFlags = [
  "--strict",
  "--node-islands=off",
  "--fail-on=blockers",
  "--print",
  "diagnostics",
  "--explain-dynamic",
];

/**
 * The probes the islands report takes besides workspace packages: a program
 * of the root catalog's Effect alone, which no package's code obscures.
 * @type {Readonly<Record<string, string>>}
 */
export const islandProbes = {
  "effect-probe": "scripts/fixtures/native-islands/effect-probe.ts",
};

const usage = `Usage: pnpm native:gate <package> [--entry <file>] [--write]
       pnpm native:gate <package|effect-probe> [--entry <file>] --islands-report
       pnpm native:gate --all
       pnpm native:gate --help

Runs scriptc coverage on <package> (a workspace package name, @maiaos/
optional) with ${scriptcFlags.join(" ")}
and checks the report against ${baselinePath}.
A native program (${Object.keys(fixedRuns).join(", ")})
is gated on outcomes instead: scriptc's default build succeeds with clang and
no libnode pack, the executable links no Node or V8, prints what Node 24
prints for a fixed input with PATH="", and its blockers, own fences and Node
island reasons only shrink.
Zero Node islands and zero blockers in everything the program reaches (a
blocker cannot compile, or behaves unlike Node: a divergence), except a
dependency's blocker that the reviewed acceptedBlockers list names, which
the run lists; in the package's own files, dynamic statements and fences that
only shrink, each fence named by a test file, and no scriptc-allow comment.

  --all          check every package and native program that has a baseline,
                 failing when none has one (check:architecture, once
                 scriptc is installed)
  --entry <file> the entry file, relative to the package, not with --all
                 (default: the baseline's entry, else src/index.ts)
  --write        record the current report as the package's baseline. It
                 seeds a package that has none, locks in a shrink, or
                 re-seeds every count after a scriptc upgrade; it refuses
                 growth and any failure above.
  --islands-report
                 gate nothing: print as JSON the Node island reasons, by
                 package, of scriptc coverage ${islandsReportFlags.join(" ")}.
                 Run it on a scriptc or Effect bump, not on every change; it
                 exits 1 when scriptc gives no report it can read.

The first run installs scriptc into ${toolsPath} from its frozen lockfile, a
one-time download of about 0.8 GB; no other command installs it.`;

/**
 * @typedef {Readonly<{ dynamic: number; entry: string; fences: ReadonlyArray<string>; scriptc: string }>} PackageBaseline
 * @typedef {import("./native-gate/native-outcome.mjs").ProgramBaseline} ProgramBaseline
 * @typedef {Readonly<{
 *   acceptedBlockers?: Readonly<Record<string, string>>;
 *   packages: Readonly<Record<string, PackageBaseline>>;
 *   programs?: Readonly<Record<string, ProgramBaseline>>;
 * }>} Baselines
 * @typedef {Readonly<{ id: string; text: string }>} DependencyBlocker
 * @typedef {Readonly<{
 *   blockers: ReadonlyArray<string>;
 *   dependencyBlockers: ReadonlyArray<DependencyBlocker>;
 *   dynamic: number;
 *   fences: ReadonlyArray<string>;
 *   islands: ReadonlyArray<string>;
 *   version: string;
 * }>} Measure
 * @typedef {Readonly<{
 *   category: string;
 *   code: string;
 *   file: string;
 *   group: string;
 *   line: number;
 *   message: string;
 *   scope: string;
 * }>} Site
 */

/** @param {unknown} value @returns {value is Readonly<Record<string, unknown>>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {Readonly<Record<string, unknown>>} */
const record = (value) => (isRecord(value) ? value : {});

/** @param {unknown} value @returns {string} */
const text = (value) => (typeof value === "string" ? value : "");

/** @param {string} file @returns {unknown} */
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/**
 * The real path of a folder, or its absolute path when it does not exist.
 * scriptc reports real paths, so a folder reached through a link must be
 * compared by its real path.
 * @param {string} path @returns {string}
 */
const canonical = (path) =>
  existsSync(path) ? realpathSync(path) : resolve(path);

/** @param {string} file @param {string} directory @returns {boolean} */
const isInside = (file, directory) => file.startsWith(`${directory}${sep}`);

/** A file of the package, not of a dependency. @param {string} file @param {string} directory */
const isOwn = (file, directory) =>
  isInside(file, directory) && !file.includes(`${sep}node_modules${sep}`);

/**
 * @param {unknown} value a diagnostic
 * @param {string} directory the canonical package folder; a relative file
 * path resolves against it
 * @returns {Site}
 */
const site = (value, directory) => {
  const fields = record(value);
  const file = text(fields.file);
  return {
    category: text(fields.category),
    code: text(fields.code),
    file: file === "" ? "" : resolve(directory, file),
    group: text(fields.group),
    line: typeof fields.line === "number" ? fields.line : 0,
    message: text(fields.message),
    scope: text(fields.scope),
  };
};

/** @param {Site} found @param {string} directory @returns {string} */
const siteText = (found, directory) =>
  `${found.code} ${found.file === "" ? "(no file)" : relative(directory, found.file)}:${String(found.line)} ${found.message}`;

/** @param {unknown} value @returns {string} */
const islandText = (value) => {
  const fields = record(value);
  return typeof fields.code === "string"
    ? `${fields.code} ${text(fields.message)}`
    : JSON.stringify(value);
};

/**
 * A blocker: any finding but a dynamic site (SC61xx) or a fence. That is a
 * statement that cannot compile, a divergence, where native code behaves
 * unlike Node, or a finding of a category the gate does not know.
 * @param {Site} found @returns {boolean}
 */
const isBlocker = ({ code, scope }) =>
  scope !== "deferred" && !code.startsWith("SC61");

/**
 * A dependency's blocker: in a file outside the package's own, reached
 * through node_modules or another workspace folder.
 * @param {Site} found @param {string} directory @returns {boolean}
 */
const isDependency = ({ file }, directory) =>
  file !== "" && !isOwn(file, directory);

/**
 * The id that acceptedBlockers names a dependency's blocker by: scriptc's
 * group id, which stays the same across folders and line moves, else the
 * code, the file from its package folder on and the line. For a file outside
 * node_modules, in another workspace folder, the id takes the path from the
 * package's folder, so no machine's path reaches the baselines or the output.
 * @param {Site} found @param {string} directory @returns {string}
 */
const blockerId = ({ code, file, group, line }, directory) => {
  if (group !== "") return group;
  const parts = file.split(`${sep}node_modules${sep}`);
  const path =
    parts.length > 1 ? (parts.at(-1) ?? file) : relative(directory, file);
  return `${code} ${path.split(sep).join("/")}:${String(line)}`;
};

/**
 * @param {ReadonlyArray<Site>} sites every diagnostic
 * @param {Readonly<{ directory: string; failed: number }>} input `failed` is
 * the report's count of statements that failed to compile
 * @returns {Pick<Measure, "blockers" | "dependencyBlockers" | "fences">}
 */
const measureSites = (sites, { directory, failed }) => {
  const own = sites.filter(({ file }) => isOwn(file, directory));
  const all = sites.filter(isBlocker);
  /** @param {Site} found */
  const describe = (found) =>
    `${siteText(found, directory)} [${found.category}]`;
  const blockers = all
    .filter((found) => !isDependency(found, directory))
    .map(describe);
  const deferred = own.filter(({ scope }) => scope === "deferred");
  if (deferred.some(({ group }) => group === ""))
    throw new Error("a deferred site without a group id");
  // An accepted dependency blocker never explains the failed statements away.
  return {
    blockers:
      blockers.length === 0 && failed > 0
        ? [`${String(failed)} statements failed to compile`]
        : blockers,
    dependencyBlockers: all
      .filter((found) => isDependency(found, directory))
      .map((found) => ({
        id: blockerId(found, directory),
        text: describe(found),
      })),
    fences: [...new Set(deferred.map(({ group }) => group))].sort(),
  };
};

/**
 * The report's fields the gate reads; throws on anything but a scriptc
 * coverage report.
 * @param {Readonly<Record<string, unknown>>} report
 */
const reportFields = (report) => {
  const {
    command,
    compilerVersion,
    diagnostics,
    nodeIslands,
    schema,
    schemaVersion,
  } = report;
  // scriptc leaves nodeIslands out when the program loads no npm package.
  const { islands, violations } =
    nodeIslands === undefined
      ? { islands: [], violations: [] }
      : record(nodeIslands);
  if (
    schema !== "scriptc-diagnostics" ||
    schemaVersion !== 1 ||
    command !== "coverage" ||
    typeof compilerVersion !== "string" ||
    !Array.isArray(diagnostics) ||
    !Array.isArray(islands) ||
    !Array.isArray(violations)
  )
    throw new Error("not a scriptc-diagnostics v1 coverage report");
  return {
    diagnostics: /** @type {ReadonlyArray<unknown>} */ (diagnostics),
    islands: [...islands, ...violations].map(islandText),
    version: compilerVersion,
  };
};

/**
 * @param {ReadonlyArray<Readonly<{ statements: number }>>} functions
 * @returns {number} their statements
 */
const sum = (functions) =>
  functions.reduce((all, { statements }) => all + statements, 0);

/** Name prefixes of the functions scriptc generates itself, outside its total. */
const compilerHelpers = ["%dyn.", "%spread."];

/**
 * The dynamic functions --explain-dynamic lists, without scriptc's own
 * helpers. Every specialized copy and every module's top-level code (named
 * %init.…) is an entry of its own. Throws on an entry without a statement
 * count, or with statements and no file, which no package could claim.
 * @param {ReadonlyArray<unknown>} listed @param {string} directory
 * @returns {ReadonlyArray<Readonly<{ file: string; statements: number }>>}
 */
const listedFunctions = (listed, directory) =>
  listed
    .map((value) => record(value))
    .filter(
      ({ name }) =>
        !compilerHelpers.some((prefix) => text(name).startsWith(prefix)),
    )
    .map(({ file, name, statements }) => {
      if (typeof statements !== "number")
        throw new Error(
          `dynamic function ${text(name)} has no statement count`,
        );
      if (text(file) === "" && statements > 0)
        throw new Error(
          `dynamic function ${text(name)} has ${String(statements)} dynamic statements and no file`,
        );
      return { file: resolve(directory, text(file)), statements };
    });

/**
 * The package's dynamic statements. scriptc can roll a function's dynamic
 * statements into one diagnostic, or report none, so the gate sums the
 * statements of the functions --explain-dynamic lists in the package's own
 * files, every specialized copy included. That sum can exceed scriptc's
 * total, which counts each source statement once, but never falls below it:
 * a smaller sum means statements the gate cannot place, which would escape
 * the baseline, so it throws.
 * @param {unknown} tiers the report's tiers
 * @param {Readonly<{ directory: string; total: number }>} input `total` is
 * the report's count of dynamic statements
 * @returns {number}
 */
const ownDynamic = (tiers, { directory, total }) => {
  const { dynamicFunctions } = record(tiers);
  if (!Array.isArray(dynamicFunctions))
    throw new Error(
      "the report has no tiers.dynamicFunctions; run scriptc coverage with --explain-dynamic",
    );
  const functions = listedFunctions(dynamicFunctions, directory);
  const listed = sum(functions);
  if (listed < total)
    throw new Error(
      `scriptc reports ${String(total)} dynamic statements; its dynamic functions account for ${String(listed)}`,
    );
  return sum(functions.filter(({ file }) => isOwn(file, directory)));
};

/**
 * Throws unless scriptc compiled the program: a report from an earlier
 * phase, such as preflight on a type error, has no counts to check.
 * @param {Readonly<Record<string, unknown>>} report
 * @param {ReadonlyArray<Site>} sites @param {string} directory
 * @returns {Readonly<{ dynamic: number; failed: number }>} the statements
 * that run in the dynamic tier and that failed to compile
 */
const compiledStats = (report, sites, directory) => {
  const { entry, phase, stats } = report;
  if (phase !== "compile" && phase !== "complete") {
    const first = sites[0];
    throw new Error(
      `scriptc stopped in phase ${String(phase)}${first === undefined ? "" : `: ${siteText(first, directory)}`}`,
    );
  }
  const { statementsDynamic: dynamic, statementsFailed: failed } =
    record(stats);
  if (typeof failed !== "number" || typeof dynamic !== "number")
    throw new Error(
      "the report has no stats.statementsFailed and stats.statementsDynamic",
    );
  if (!isInside(resolve(directory, text(entry)), directory))
    throw new Error(
      `the report's entry ${text(entry) || "(none)"} is outside the package ${directory}`,
    );
  return { dynamic, failed };
};

/**
 * Reads a scriptc diagnostics report; throws on anything else.
 * @param {string} json @param {string} packageDirectory
 * @returns {Measure}
 */
export const parseReport = (json, packageDirectory) => {
  const directory = canonical(packageDirectory);
  const report = record(/** @type {unknown} */ (JSON.parse(json)));
  const { diagnostics, islands, version } = reportFields(report);
  const sites = diagnostics.map((value) => site(value, directory));
  const { dynamic, failed } = compiledStats(report, sites, directory);
  return {
    ...measureSites(sites, { directory, failed }),
    dynamic: ownDynamic(report.tiers, { directory, total: dynamic }),
    islands,
    version,
  };
};

/**
 * The dependency blockers acceptedBlockers does not name.
 * @param {Measure} measure @param {ReadonlySet<string>} accepted
 * @returns {ReadonlyArray<DependencyBlocker>}
 */
const unacceptedBlockers = (measure, accepted) =>
  measure.dependencyBlockers.filter(({ id }) => !accepted.has(id));

/**
 * Findings that hold with or without a baseline.
 * @param {Measure} measure
 * @param {ReadonlyMap<string, string>} sources the package's files and text
 * @param {ReadonlySet<string>} accepted the acceptedBlockers ids
 * @returns {ReadonlyArray<string>}
 */
const strictFindings = (measure, sources, accepted) => {
  const files = [...sources];
  const tests = files
    .filter(([path]) => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path))
    .map(([, body]) => body)
    .join("\n");
  return [
    ...measure.islands.map((island) => `Node island: ${island}`),
    ...measure.blockers.map((blocker) => `blocker: ${blocker}`),
    ...unacceptedBlockers(measure, accepted).map(
      ({ id, text }) =>
        `blocker: ${text}, a dependency's (${id}); it passes only once a reviewed pull request lists ${id} with a reason in acceptedBlockers of ${baselinePath}`,
    ),
    ...files
      .filter(([, body]) => body.includes("scriptc-allow"))
      .map(
        ([path]) =>
          `${path} has a scriptc-allow comment, which hides a finding from the report; remove it: the baseline is the only allowance`,
      ),
    ...measure.fences
      .filter((fence) => !tests.includes(fence))
      .map(
        (fence) =>
          `fence ${fence} is named by no test file; add a test that reaches it and names its id`,
      ),
  ];
};

/**
 * Findings against the package's baseline.
 * @param {Readonly<{ baseline: PackageBaseline | undefined; measure: Measure; name: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const baselineFindings = ({ baseline, measure, name }) => {
  if (baseline === undefined)
    return [
      `${name} has no baseline in ${baselinePath}; once it has no Node island and no blocker, seed it with pnpm native:gate ${name} --write and commit the file`,
    ];
  return [
    ...(measure.version === baseline.scriptc
      ? []
      : [
          `the report comes from scriptc ${measure.version}, the baseline from ${baseline.scriptc}; re-seed it with --write in the upgrade pull request`,
        ]),
    ...(measure.dynamic > baseline.dynamic
      ? [
          `dynamic statements grew from ${String(baseline.dynamic)} to ${String(measure.dynamic)}; add types until it is back (scriptc coverage --explain-dynamic)`,
        ]
      : []),
    ...measure.fences
      .filter((fence) => !baseline.fences.includes(fence))
      .map((fence) => `new fence ${fence}: remove it; fences only shrink`),
  ];
};

/**
 * Every finding that fails the gate; empty means pass.
 * @param {Readonly<{
 *   accepted?: ReadonlySet<string>;
 *   baseline: PackageBaseline | undefined;
 *   measure: Measure;
 *   name: string;
 *   sources: ReadonlyMap<string, string>;
 * }>} input `sources` maps the package's source files to their text;
 * `accepted` holds the acceptedBlockers ids
 * @returns {ReadonlyArray<string>}
 */
export const findings = (input) => [
  ...strictFindings(input.measure, input.sources, input.accepted ?? new Set()),
  ...baselineFindings(input),
];

/**
 * The baseline `--write` may record, or the reason it refuses.
 * @param {Readonly<{ accepted?: ReadonlySet<string>; baseline: PackageBaseline | undefined; entry: string; measure: Measure; upgrade: boolean }>} input
 * @returns {PackageBaseline | string}
 */
export const nextBaseline = ({
  accepted = new Set(),
  baseline,
  entry,
  measure,
  upgrade,
}) => {
  if (
    measure.islands.length > 0 ||
    measure.blockers.length > 0 ||
    unacceptedBlockers(measure, accepted).length > 0
  )
    return "a package with a Node island or a blocker gets no baseline";
  const grew =
    baseline !== undefined &&
    !upgrade &&
    (measure.dynamic > baseline.dynamic ||
      measure.fences.some((fence) => !baseline.fences.includes(fence)));
  return grew
    ? "the counts grew; baselines only shrink, outside a scriptc upgrade"
    : {
        dynamic: measure.dynamic,
        entry,
        fences: measure.fences,
        scriptc: measure.version,
      };
};

/** @param {unknown} value @returns {boolean} */
const isBaseline = (value) => {
  const { dynamic, entry, fences, scriptc } = record(value);
  return (
    Number.isInteger(dynamic) &&
    Number(dynamic) >= 0 &&
    text(entry) !== "" &&
    text(scriptc) !== "" &&
    Array.isArray(fences) &&
    fences.every((fence) => text(fence) !== "")
  );
};

/** @param {unknown} value @returns {boolean} */
const isProgramBaseline = (value) => {
  const fields = record(value);
  return (
    text(fields.entry) !== "" &&
    text(fields.scriptc) !== "" &&
    countNames.every(
      (key) => Number.isInteger(fields[key]) && Number(fields[key]) >= 0,
    )
  );
};

/**
 * acceptedBlockers, when present: each id with a non-empty reason.
 * @param {unknown} value @returns {boolean}
 */
const isAccepted = (value) =>
  value === undefined ||
  (isRecord(value) &&
    Object.values(value).every((reason) => text(reason) !== ""));

/**
 * The committed baselines; throws when the file does not have their shape.
 * @param {string} root @returns {Baselines}
 */
export const readBaselines = (root) => {
  const parsed = record(readJson(join(root, baselinePath)));
  const { acceptedBlockers, packages, programs = {} } = parsed;
  const invalid = [
    ...Object.keys(parsed).filter(
      (key) => !["acceptedBlockers", "packages", "programs"].includes(key),
    ),
    ...(isAccepted(acceptedBlockers) ? [] : ["acceptedBlockers"]),
    ...(isRecord(programs)
      ? Object.keys(programs).filter(
          (name) => !isProgramBaseline(programs[name]),
        )
      : ["programs"]),
    ...(isRecord(packages)
      ? Object.keys(packages).filter((name) => !isBaseline(packages[name]))
      : ["packages"]),
  ];
  if (invalid.length > 0)
    throw new Error(
      `${baselinePath}: ${invalid.join(", ")} must be {"acceptedBlockers": {id: reason}, "packages": {name: {dynamic, entry, fences, scriptc}}, "programs": {name: {blockers, entry, fences, islandReasons, scriptc}}}; restore it from git, or reset it to {"packages": {}} and re-seed each package with --write`,
    );
  return /** @type {Baselines} */ (parsed);
};

/** @param {Baselines} baselines @returns {ReadonlySet<string>} */
const acceptedIds = (baselines) =>
  new Set(Object.keys(baselines.acceptedBlockers ?? {}));

/** @param {string} root @returns {ReadonlyMap<string, string>} name -> folder */
const workspacePackages = (root) =>
  new Map(
    ["apps", "packages", "services"]
      .filter((group) => existsSync(join(root, group)))
      .flatMap((group) =>
        readdirSync(join(root, group)).map((folder) =>
          join(root, group, folder),
        ),
      )
      .filter((folder) => existsSync(join(folder, "package.json")))
      .map((folder) => [
        text(record(readJson(join(folder, "package.json"))).name),
        folder,
      ]),
  );

/**
 * A workspace package by name, `@maiaos/` optional; undefined when none has it.
 * @param {string} root @param {string} name
 * @returns {Readonly<{ directory: string; name: string }> | undefined}
 */
const findPackage = (root, name) => {
  const packages = workspacePackages(root);
  const resolved = packages.has(name) ? name : `@maiaos/${name}`;
  const directory = packages.get(resolved);
  return directory === undefined ? undefined : { directory, name: resolved };
};

/** Folders of build and test output, never source. */
const outputFolder =
  /(?:^|[/\\])(?:node_modules|dist|\.test-dist|coverage|\.next|out)[/\\]/u;

/**
 * The package's source files, keyed by path relative to it.
 * @param {string} directory @returns {ReadonlyMap<string, string>}
 */
const packageSources = (directory) =>
  new Map(
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
      .filter(
        (path) => /\.[cm]?[jt]sx?$/u.test(path) && !outputFolder.test(path),
      )
      .map((path) => [path, readFileSync(join(directory, path), "utf8")]),
  );

/**
 * Runs scriptc in the package folder and returns its measure; throws when
 * scriptc crashes or its report is not a compiled program's.
 * @param {Readonly<{ directory: string; entry: string; scriptc: string }>} options
 * @returns {Measure}
 */
export const measurePackage = ({ directory, entry, scriptc }) => {
  const result = runCommand({
    arguments: ["coverage", entry, ...scriptcFlags],
    command: scriptc,
    cwd: directory,
    maximumBufferBytes: 512 * 1024 * 1024,
    timeoutMilliseconds: 45 * 60 * 1000,
  });
  const signal = typeof result.signal === "string" ? result.signal : undefined;
  const how =
    signal === undefined
      ? `exited ${String(result.status)}`
      : `was killed by ${signal}`;
  const stderr = result.stderr.trim().slice(-2000);
  if (signal !== undefined || (result.status !== 0 && result.status !== 1))
    throw new Error(`scriptc ${how}: ${stderr}`);
  try {
    return parseReport(result.stdout, directory);
  } catch (error) {
    throw new Error(
      `scriptc ${how} with a report the gate rejects (${error instanceof Error ? error.message : String(error)}): ${stderr}`,
    );
  }
};

/**
 * Records the package's next baseline, or returns why it may not.
 * @param {Readonly<{ baselines: Baselines; entry: string; measure: Measure; name: string; root: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const writeBaseline = ({ baselines, entry, measure, name, root }) => {
  const baseline = baselines.packages[name];
  const next = nextBaseline({
    accepted: acceptedIds(baselines),
    baseline,
    entry,
    measure,
    upgrade: baseline !== undefined && measure.version !== baseline.scriptc,
  });
  if (typeof next === "string") return [`not written: ${next}`];
  const packages = { ...baselines.packages, [name]: next };
  writeFileSync(
    join(root, baselinePath),
    `${JSON.stringify({ ...baselines, packages }, undefined, 2)}\n`,
  );
  console.info(
    `${baselinePath}: ${name} ${String(next.dynamic)} dynamic statements, ${String(next.fences.length)} fences`,
  );
  return [];
};

/**
 * Checks one measured package against its baseline, or with `write` records
 * it once it has no strict finding.
 * @param {Readonly<{ baselines: Baselines; directory: string; entry: string; measure: Measure; name: string; root: string; write: boolean }>} input
 * @returns {ReadonlyArray<string>}
 */
const judge = (input) => {
  const { baselines, directory, measure, name, write } = input;
  const accepted = acceptedIds(baselines);
  measure.dependencyBlockers
    .filter(({ id }) => accepted.has(id))
    .forEach(({ id, text: blocker }) => {
      console.info(`${name}: accepted dependency blocker (${id}): ${blocker}`);
    });
  const strict = strictFindings(measure, packageSources(directory), accepted);
  if (write)
    return strict.length > 0
      ? [...strict, "not written: fix the findings above first"]
      : writeBaseline(input);
  const baseline = baselines.packages[name];
  const found = [...strict, ...baselineFindings({ baseline, measure, name })];
  if (found.length === 0 && baseline !== undefined)
    console.info(
      `${name}: 0 Node islands, 0 blockers, ${String(measure.dynamic)} of ${String(baseline.dynamic)} dynamic statements, ${String(measure.fences.length)} of ${String(baseline.fences.length)} fences`,
    );
  return found;
};

/**
 * Records a native program's counts once every other outcome holds, or
 * returns why it may not.
 * @param {Readonly<{ baselines: Baselines; entry: string; name: string; outcome: import("./native-gate/native-outcome.mjs").ProgramOutcome; root: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const writeProgramBaseline = ({ baselines, entry, name, outcome, root }) => {
  const { counts, findings: found } = outcome;
  if (counts === undefined) return found;
  if (found.length > 0)
    return [...found, "not written: fix the findings above first"];
  const baseline = baselines.programs?.[name];
  const next = nextProgramBaseline({ baseline, counts, entry });
  if (typeof next === "string") return [`not written: ${next}`];
  const programs = { ...baselines.programs, [name]: next };
  writeFileSync(
    join(root, baselinePath),
    `${JSON.stringify({ ...baselines, programs }, undefined, 2)}\n`,
  );
  console.info(`${baselinePath}: ${name} ${JSON.stringify(next)}`);
  return [];
};

/**
 * Gates one native program on outcomes; with `write`, records its counts
 * once every other outcome holds.
 * @param {Readonly<{ baselines: Baselines; directory: string; entry?: string | undefined; name: string; root: string; scriptc: string; write: boolean }>} input
 * @returns {ReadonlyArray<string>}
 */
const gateProgram = (input) => {
  const { baselines, directory, name, root, scriptc, write } = input;
  const baseline = baselines.programs?.[name];
  const entry = input.entry ?? baseline?.entry ?? "src/bin/main.ts";
  const fixed = fixedRuns[name];
  if (fixed === undefined) return [`${name} has no fixed run`];
  const toolsDirectory = join(root, toolsPath);
  const outcome = checkProgram({
    directory,
    entry,
    fixed,
    scriptc,
    toolsDirectory,
  });
  outcome.measured.forEach((line) => {
    console.info(`${name}: ${line}`);
  });
  if (write) return writeProgramBaseline({ ...input, entry, outcome });
  const { counts, findings: found } = outcome;
  return counts === undefined
    ? found
    : [...found, ...ratchetFindings({ baseline, counts, name })];
};

/**
 * Checks one package; returns its findings. With `write`, records its
 * baseline instead when it has no strict finding.
 * @param {Readonly<{ entry?: string | undefined; name: string; root: string; scriptc: string; write?: boolean }>} options
 * @returns {ReadonlyArray<string>}
 */
export const gatePackage = ({ entry, name, root, scriptc, write = false }) => {
  const found = findPackage(root, name);
  if (found === undefined) return [`${name} is not a workspace package`];
  const baselines = readBaselines(root);
  if (fixedRuns[found.name] !== undefined)
    return gateProgram({ ...found, baselines, entry, root, scriptc, write });
  const chosen =
    entry ?? baselines.packages[found.name]?.entry ?? "src/index.ts";
  let measure;
  try {
    measure = measurePackage({ ...found, entry: chosen, scriptc });
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  return judge({ ...found, baselines, entry: chosen, measure, root, write });
};

/**
 * The folder, name and default entry of a workspace package (its
 * baseline's entry, else src/index.ts) or of an islands probe.
 * @param {string} root @param {string} name
 * @returns {Readonly<{ directory: string; entry: string; name: string }> | undefined}
 */
const islandsTarget = (root, name) => {
  const probe = islandProbes[name];
  if (probe !== undefined)
    return {
      directory: join(root, dirname(probe)),
      entry: basename(probe),
      name,
    };
  const found = findPackage(root, name);
  if (found === undefined) return;
  const { packages, programs } = readBaselines(root);
  const entry = programs?.[found.name]?.entry ?? packages[found.name]?.entry;
  return { ...found, entry: entry ?? "src/index.ts" };
};

/** @param {string} name @returns {string} */
const unknownTarget = (name) =>
  `${name} is not a workspace package or an islands probe (${Object.keys(islandProbes).join(", ")})`;

/**
 * The islands report of one package or probe, as the JSON it prints, or
 * why scriptc gave no counts. It reads the baselines for the entry and
 * writes nothing.
 * @param {Readonly<{ entry?: string | undefined; name: string; root: string; run?: import("./native-gate/native-outcome.mjs").Run; scriptc: string }>} input
 * @returns {Readonly<{ error: string } | { json: string }>}
 */
export const islandsJson = ({ entry, name, root, run, scriptc }) => {
  const found = islandsTarget(root, name);
  if (found === undefined) return { error: unknownTarget(name) };
  const chosen = entry ?? found.entry;
  const report = islandsReport({
    directory: found.directory,
    entry: chosen,
    run,
    scriptc,
  });
  if (typeof report === "string")
    return { error: `Node island reasons unavailable: ${report}` };
  const { islands, scriptc: version, total } = report;
  const printed = {
    entry: chosen,
    islands,
    package: found.name,
    scriptc: version,
    total,
  };
  return { json: JSON.stringify(printed, undefined, 2) };
};

/**
 * Prints the islands report of one package or probe after installing
 * scriptc; returns the exit code.
 * @param {string} name @param {string | undefined} entry @returns {number}
 */
const runIslandsReport = (name, entry) => {
  if (islandsTarget(repositoryRoot, name) === undefined) {
    console.error(`FAIL native:gate: ${unknownTarget(name)}`);
    return 1;
  }
  const { pinned, scriptc } = installedScriptc(repositoryRoot);
  const found =
    scriptc === undefined
      ? {
          error: `pnpm --dir ${toolsPath} install --frozen-lockfile left no scriptc ${pinned}`,
        }
      : islandsJson({ entry, name, root: repositoryRoot, scriptc });
  if ("error" in found) {
    console.error(`FAIL ${name}: ${found.error}`);
    return 1;
  }
  console.log(found.json);
  return 0;
};

/**
 * What --all gates: every package and native program that has a baseline.
 * @param {Baselines} baselines @returns {ReadonlyArray<string>}
 */
export const baselinedNames = (baselines) => [
  ...Object.keys(baselines.packages),
  ...Object.keys(baselines.programs ?? {}),
];

/**
 * The installed compiler's version, from the manifest written with it;
 * empty before the compiler is there.
 * @param {string} scriptc @returns {string}
 */
const installedVersion = (scriptc) => {
  if (!existsSync(scriptc) || !existsSync(`${scriptc}.json`)) return "";
  try {
    return text(record(readJson(`${scriptc}.json`)).compiler_version);
  } catch {
    // An unreadable manifest means an unfinished install: install again.
    return "";
  }
};

/**
 * The version scripts/quality/native pins, the compiler's path, and whether
 * that version sits there.
 * @param {string} root
 */
const pinnedScriptc = (root) => {
  const pinned = text(
    record(
      record(readJson(join(root, toolsPath, "package.json"))).devDependencies,
    ).scriptc,
  );
  // The platform compiler, which the package writes on install (up to 0.5)
  // or on its launcher's first run (from 0.6).
  const scriptc = compilerPath(join(root, toolsPath));
  const ready = () => pinned !== "" && installedVersion(scriptc) === pinned;
  return { pinned, ready, scriptc };
};

/** @param {string} tools a folder whose node_modules holds scriptc */
const compilerPath = (tools) =>
  join(tools, "node_modules/scriptc/bin/scriptc.exe");

/**
 * Writes the compiler of the scriptc package installed under `tools` and
 * returns its path. Up to 0.5 the package's install script copies the
 * compiler; from 0.6 it runs no install script and its launcher,
 * `launcher.mjs`, writes the compiler on its first run, so this runs it
 * once. It does nothing for a package without a launcher.
 * @param {string} tools a folder whose node_modules holds scriptc
 * @returns {string} the compiler's path
 */
export const launchScriptc = (tools) => {
  const launcher = join(tools, "node_modules/scriptc/launcher.mjs");
  if (existsSync(launcher)) {
    spawnSync(process.execPath, [launcher, "--version"], {
      cwd: tools,
      stdio: "inherit",
    });
  }
  return compilerPath(tools);
};

/**
 * Whether check:architecture runs the gate here: something has a baseline
 * and the pinned scriptc sits in its folder, since the gate's first run
 * downloads about 0.8 GB.
 * @param {string} root @returns {boolean}
 */
export const gateRunsLocally = (root) =>
  baselinedNames(readBaselines(root)).length > 0 && pinnedScriptc(root).ready();

/**
 * The scriptc command at the version scripts/quality/native pins, installed from its
 * frozen lockfile when another version or none is there; undefined when that
 * install fails. When the compiler is still missing after the install,
 * the launcher's first run writes it (launchScriptc).
 * @param {string} root @returns {Readonly<{ pinned: string; scriptc: string | undefined }>}
 */
const installedScriptc = (root) => {
  const { pinned, ready, scriptc } = pinnedScriptc(root);
  if (ready()) return { pinned, scriptc };
  console.info(
    `native:gate: installing scriptc ${pinned} into ${toolsPath}, a one-time download of about 0.8 GB`,
  );
  const install = spawnSync(
    "pnpm",
    ["--dir", toolsPath, "install", "--frozen-lockfile"],
    { cwd: root, stdio: "inherit" },
  );
  // A failed install may leave an older package's launcher: never run it.
  if (install.status === 0 && !ready()) launchScriptc(join(root, toolsPath));
  return { pinned, scriptc: ready() ? scriptc : undefined };
};

/**
 * Gates each package after installing scriptc; returns whether all passed.
 * @param {ReadonlyArray<string>} names
 * @param {Readonly<{ entry?: string | undefined; write: boolean }>} options
 * @returns {boolean}
 */
const gateAll = (names, { entry, write }) => {
  const { pinned, scriptc } = installedScriptc(repositoryRoot);
  if (scriptc === undefined) {
    console.error(
      `FAIL native:gate: pnpm --dir ${toolsPath} install --frozen-lockfile left no scriptc ${pinned}; its output is above. Delete ${toolsPath}/node_modules and run the gate again`,
    );
    return false;
  }
  const failed = names.filter((name) => {
    const found = gatePackage({
      entry,
      name,
      root: repositoryRoot,
      scriptc,
      write,
    });
    found.forEach((finding) => {
      console.error(`FAIL ${name}: ${finding}`);
    });
    return found.length > 0;
  });
  return failed.length === 0;
};

/**
 * Checks the package names, then gates them; returns the exit code.
 * @param {ReadonlyArray<string>} names
 * @param {Readonly<{ entry?: string | undefined; write: boolean }>} options
 * @returns {number}
 */
const runGate = (names, options) => {
  const unknown = names.filter(
    (name) => findPackage(repositoryRoot, name) === undefined,
  );
  if (unknown.length > 0) {
    console.error(
      `FAIL native:gate: ${unknown.join(", ")} is not a workspace package`,
    );
    return 1;
  }
  if (names.length === 0) {
    console.error(
      `FAIL native:gate: nothing has a baseline in ${baselinePath}, so --all would gate nothing`,
    );
    return 1;
  }
  return gateAll(names, options) ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      all: { default: false, type: "boolean" },
      entry: { type: "string" },
      help: { default: false, short: "h", type: "boolean" },
      "islands-report": { default: false, type: "boolean" },
      write: { default: false, type: "boolean" },
    },
  });
  const misuse =
    positionals.length !== (values.all ? 0 : 1) ||
    (values.all && values.entry !== undefined) ||
    (values["islands-report"] && (values.all || values.write));
  if (values.help || misuse) {
    console.info(usage);
    if (!values.help) process.exitCode = 2;
  } else if (values["islands-report"]) {
    process.exitCode = runIslandsReport(positionals[0] ?? "", values.entry);
  } else {
    const names = values.all
      ? baselinedNames(readBaselines(repositoryRoot))
      : positionals;
    process.exitCode = runGate(names, values);
  }
}
