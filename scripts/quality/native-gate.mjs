import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

/**
 * The native gate. `pnpm native:gate --help` says what it checks, and
 * docs/contributing/development.mdx#native-gate why. It counts the
 * diagnostics in the package's own files and no others: scriptc's summary
 * statistics include every dependency, so an upgrade of one would move them.
 */

export const baselinePath = "scripts/quality/native-gate-baselines.json";
/** scriptc's own install root, outside the workspace: no other command installs it. */
export const toolsPath = "tools/native";
export const scriptcFlags = [
  "--strict",
  "--node-islands=off",
  "--fail-on=blockers",
  "--print",
  "diagnostics",
];

const usage = `Usage: pnpm native:gate <package> [--entry <file>] [--write]
       pnpm native:gate --all
       pnpm native:gate --help

Runs scriptc coverage on <package> (a workspace package name, @maiaos/
optional) with ${scriptcFlags.join(" ")}
and checks the report against ${baselinePath}.
In the package's own files: zero blockers, dynamic sites that only shrink,
fences that only shrink and that a test file names, and no scriptc-allow
comment; and zero Node islands.

  --all          check every package that has a baseline (check:architecture)
  --entry <file> the entry file, relative to the package (default: the
                 baseline's entry, else src/index.ts)
  --write        record the current report as the package's baseline. It
                 seeds a package that has none, locks in a shrink, or
                 re-seeds every count after a scriptc upgrade; it refuses
                 growth, a Node island and a blocker.

The first run installs scriptc into ${toolsPath} from its frozen lockfile, a
one-time download of about 0.8 GB; no other command installs it.`;

/**
 * @typedef {Readonly<{ dynamic: number; entry: string; fences: ReadonlyArray<string> }>} PackageBaseline
 * @typedef {Readonly<{ packages: Readonly<Record<string, PackageBaseline>>; scriptc: string }>} Baselines
 * @typedef {Readonly<{
 *   blockers: number;
 *   dynamic: number;
 *   fences: ReadonlyArray<string>;
 *   islands: ReadonlyArray<string>;
 *   version: string;
 * }>} Measure
 * @typedef {Readonly<{ category: string; code: string; file: string; group: string; scope: string }>} Site
 */

/** @param {unknown} value @returns {Readonly<Record<string, unknown>>} */
const record = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {Readonly<Record<string, unknown>>} */ (value)
    : {};

/** @param {unknown} value @returns {string} */
const text = (value) => (typeof value === "string" ? value : "");

/** @param {unknown} value @returns {Site} */
const site = (value) => {
  const fields = record(value);
  return {
    category: text(fields.category),
    code: text(fields.code),
    file: text(fields.file),
    group: text(fields.group),
    scope: text(fields.scope),
  };
};

/** @param {unknown} value @returns {string} */
const islandText = (value) => {
  const fields = record(value);
  return typeof fields.code === "string"
    ? `${fields.code} ${text(fields.message)}`
    : JSON.stringify(value);
};

/**
 * The diagnostics in the package's own files.
 * @param {ReadonlyArray<unknown>} diagnostics
 * @param {string} packageDirectory absolute
 * @returns {ReadonlyArray<Site>}
 */
const ownSites = (diagnostics, packageDirectory) => {
  const own = `${packageDirectory}${sep}`;
  return diagnostics
    .map(site)
    .filter(
      ({ file }) =>
        file.startsWith(own) && !file.includes(`${sep}node_modules${sep}`),
    );
};

/**
 * @param {ReadonlyArray<Site>} sites
 * @returns {Pick<Measure, "blockers" | "dynamic" | "fences">}
 */
const measureSites = (sites) => ({
  blockers: sites.filter(
    ({ category, scope }) => category === "unsupported" && scope === "reached",
  ).length,
  dynamic: sites.filter(({ code }) => code.startsWith("SC61")).length,
  fences: [
    ...new Set(
      sites
        .filter(({ scope }) => scope === "deferred")
        .map(({ group }) => group),
    ),
  ].sort(),
});

/**
 * Reads a scriptc diagnostics report; throws on anything else.
 * @param {string} json @param {string} packageDirectory absolute
 * @returns {Measure}
 */
export const parseReport = (json, packageDirectory) => {
  const report = record(/** @type {unknown} */ (JSON.parse(json)));
  const { compilerVersion, diagnostics, nodeIslands, schema, schemaVersion } =
    report;
  // scriptc leaves nodeIslands out when the program loads no npm package.
  const { islands, violations } =
    nodeIslands === undefined
      ? { islands: [], violations: [] }
      : record(nodeIslands);
  if (
    schema !== "scriptc-diagnostics" ||
    schemaVersion !== 1 ||
    typeof compilerVersion !== "string" ||
    !Array.isArray(diagnostics) ||
    !Array.isArray(islands) ||
    !Array.isArray(violations)
  )
    throw new Error("not a scriptc-diagnostics v1 coverage report");
  return {
    ...measureSites(ownSites(diagnostics, packageDirectory)),
    islands: [...islands, ...violations].map(islandText),
    version: compilerVersion,
  };
};

/**
 * Findings that hold with or without a baseline.
 * @param {Measure} measure
 * @param {ReadonlyMap<string, string>} sources the package's files and text
 * @returns {ReadonlyArray<string>}
 */
const strictFindings = (measure, sources) => {
  const files = [...sources];
  const tests = files
    .filter(([path]) => /\.test\.[cm]?[jt]sx?$/u.test(path))
    .map(([, body]) => body)
    .join("\n");
  return [
    ...measure.islands.map((island) => `Node island: ${island}`),
    ...(measure.blockers > 0
      ? [
          `${String(measure.blockers)} sites cannot compile (blockers); run scriptc coverage in the package for the reasons`,
        ]
      : []),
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
 * @param {Readonly<{ baseline: PackageBaseline | undefined; measure: Measure; name: string; version: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const baselineFindings = ({ baseline, measure, name, version }) => {
  if (baseline === undefined)
    return [
      `${name} has no baseline in ${baselinePath}; once it has no Node island and no blocker, seed it with pnpm native:gate ${name} --write and commit the file`,
    ];
  return [
    ...(measure.version === version
      ? []
      : [
          `the report comes from scriptc ${measure.version}, the baselines from ${version}; re-seed them with --write in the upgrade pull request`,
        ]),
    ...(measure.dynamic > baseline.dynamic
      ? [
          `dynamic sites grew from ${String(baseline.dynamic)} to ${String(measure.dynamic)}; add types until it is back (scriptc coverage --explain-dynamic)`,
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
 *   baseline: PackageBaseline | undefined;
 *   measure: Measure;
 *   name: string;
 *   sources: ReadonlyMap<string, string>;
 *   version: string;
 * }>} input `sources` maps the package's source files to their text
 * @returns {ReadonlyArray<string>}
 */
export const findings = (input) => [
  ...strictFindings(input.measure, input.sources),
  ...baselineFindings(input),
];

/**
 * The baseline `--write` may record, or the reason it refuses.
 * @param {Readonly<{ baseline: PackageBaseline | undefined; entry: string; measure: Measure; upgrade: boolean }>} input
 * @returns {PackageBaseline | string}
 */
export const nextBaseline = ({ baseline, entry, measure, upgrade }) => {
  if (measure.islands.length > 0 || measure.blockers > 0)
    return "a package with a Node island or a blocker gets no baseline";
  const grew =
    baseline !== undefined &&
    !upgrade &&
    (measure.dynamic > baseline.dynamic ||
      measure.fences.some((fence) => !baseline.fences.includes(fence)));
  return grew
    ? "the counts grew; baselines only shrink, outside a scriptc upgrade"
    : { dynamic: measure.dynamic, entry, fences: measure.fences };
};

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
        text(
          record(
            /** @type {unknown} */ (
              JSON.parse(readFileSync(join(folder, "package.json"), "utf8"))
            ),
          ).name,
        ),
        folder,
      ]),
  );

/**
 * The package's source files, keyed by path relative to it.
 * @param {string} directory @returns {ReadonlyMap<string, string>}
 */
const packageSources = (directory) =>
  new Map(
    readdirSync(directory, { recursive: true, withFileTypes: false })
      .map(String)
      .filter(
        (path) =>
          /\.[cm]?[jt]sx?$/u.test(path) &&
          !/(?:^|[/\\])(?:node_modules|dist)[/\\]/u.test(path),
      )
      .map((path) => [path, readFileSync(join(directory, path), "utf8")]),
  );

/**
 * Runs scriptc in the package folder and returns its measure; throws when
 * scriptc crashes or writes no report.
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
      `scriptc ${how} without a readable report (${error instanceof Error ? error.message : String(error)}): ${stderr}`,
    );
  }
};

/**
 * Records the package's next baseline, or returns why it may not.
 * @param {Readonly<{ baselines: Baselines; entry: string; file: string; measure: Measure; name: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const writeBaseline = ({ baselines, entry, file, measure, name }) => {
  const next = nextBaseline({
    baseline: baselines.packages[name],
    entry,
    measure,
    upgrade: measure.version !== baselines.scriptc,
  });
  if (typeof next === "string") return [`not written: ${next}`];
  const packages = { ...baselines.packages, [name]: next };
  writeFileSync(
    file,
    `${JSON.stringify({ packages, scriptc: measure.version }, undefined, 2)}\n`,
  );
  console.info(
    `${baselinePath}: ${name} ${String(next.dynamic)} dynamic sites, ${String(next.fences.length)} fences`,
  );
  return [];
};

/**
 * Checks a measure against the committed baseline and prints the counts
 * when it passes.
 * @param {Readonly<{ directory: string; file: string; measure: Measure; name: string }>} input
 * @returns {ReadonlyArray<string>}
 */
const checkMeasure = ({ directory, file, measure, name }) => {
  const { packages, scriptc: version } = /** @type {Baselines} */ (
    JSON.parse(readFileSync(file, "utf8"))
  );
  const baseline = packages[name];
  const sources = packageSources(directory);
  const found = findings({ baseline, measure, name, sources, version });
  if (found.length === 0 && baseline !== undefined)
    console.info(
      `${name}: 0 Node islands, 0 blockers, ${String(measure.dynamic)} of ${String(baseline.dynamic)} dynamic sites, ${String(measure.fences.length)} of ${String(baseline.fences.length)} fences`,
    );
  return found;
};

/**
 * Checks one package; returns its findings. With `write`, records its
 * baseline first.
 * @param {Readonly<{ entry?: string | undefined; name: string; root: string; scriptc: string; write?: boolean }>} options
 * @returns {ReadonlyArray<string>}
 */
export const gatePackage = ({ entry, name, root, scriptc, write = false }) => {
  const packages = workspacePackages(root);
  const resolved = packages.has(name) ? name : `@maiaos/${name}`;
  const directory = packages.get(resolved);
  if (directory === undefined) return [`${name} is not a workspace package`];
  const file = join(root, baselinePath);
  const baselines = /** @type {Baselines} */ (
    JSON.parse(readFileSync(file, "utf8"))
  );
  const chosen = entry ?? baselines.packages[resolved]?.entry ?? "src/index.ts";
  let measure;
  try {
    measure = measurePackage({ directory, entry: chosen, scriptc });
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const written = write
    ? writeBaseline({ baselines, entry: chosen, file, measure, name: resolved })
    : [];
  if (written.length > 0) return written;
  return checkMeasure({ directory, file, measure, name: resolved });
};

/**
 * Whether any package has a baseline; until one does, check:architecture
 * does not run the gate.
 * @param {string} root @returns {boolean}
 */
export const hasBaselinedPackage = (root) => {
  const { packages } = /** @type {Baselines} */ (
    JSON.parse(readFileSync(join(root, baselinePath), "utf8"))
  );
  return Object.keys(packages).length > 0;
};

/**
 * The scriptc command, installed from tools/native's frozen lockfile on first
 * use; undefined when that install fails.
 * @param {string} root @returns {string | undefined}
 */
const installedScriptc = (root) => {
  // The package's own executable: install replaces its placeholder, which
  // exits 1 with a message, with the platform compiler.
  const scriptc = join(root, toolsPath, "node_modules/scriptc/bin/scriptc.exe");
  if (existsSync(scriptc)) return scriptc;
  console.info(
    `native:gate: installing scriptc into ${toolsPath}, a one-time download of about 0.8 GB`,
  );
  const result = spawnSync(
    "pnpm",
    ["--dir", toolsPath, "install", "--frozen-lockfile"],
    { cwd: root, stdio: "inherit" },
  );
  return result.status === 0 && existsSync(scriptc) ? scriptc : undefined;
};

if (isDirectRun(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      all: { default: false, type: "boolean" },
      entry: { type: "string" },
      help: { default: false, short: "h", type: "boolean" },
      write: { default: false, type: "boolean" },
    },
  });
  const { packages } = /** @type {Baselines} */ (
    JSON.parse(readFileSync(join(repositoryRoot, baselinePath), "utf8"))
  );
  const names = values.all ? Object.keys(packages) : positionals;
  if (values.help || (!values.all && names.length !== 1)) {
    console.info(usage);
    if (!values.help) process.exitCode = 2;
  } else if (names.length === 0) {
    console.info(`native:gate: no package has a baseline in ${baselinePath}.`);
  } else {
    const scriptc = installedScriptc(repositoryRoot) ?? "";
    if (scriptc === "")
      console.error(
        `FAIL native:gate: pnpm --dir ${toolsPath} install --frozen-lockfile left no scriptc; its output is above. Delete ${toolsPath}/node_modules and run the gate again`,
      );
    const failed = (scriptc === "" ? [] : names).filter((name) => {
      const found = gatePackage({
        entry: values.entry,
        name,
        root: repositoryRoot,
        scriptc,
        write: values.write,
      });
      found.forEach((finding) => {
        console.error(`FAIL ${name}: ${finding}`);
      });
      return found.length > 0;
    });
    if (scriptc === "" || failed.length > 0) process.exitCode = 1;
  }
}
