import console from "node:console";
import { readdirSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import process from "node:process";

import { parse } from "yaml";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { packageDirectories } from "../import-graph/package-ownership.mjs";

/**
 * Lean-development defaults: scripts and workflows keep a shared host's memory
 * and CPU low. Each rule checks the commands of every workspace `package.json`
 * script and every workflow `run` or `command` value, and reports one line per
 * finding: the file, the script and the missing default. A rule relaxes
 * through a row in its own `exceptions` list, which needs a reason; a row
 * without one, or one that excuses nothing, is a finding. `pnpm check:static`
 * runs this file; docs/contributing/development.mdx lists the defaults.
 *
 * @typedef {Readonly<{ ci: boolean; file: string; gated: boolean; name: string; text: string }>} Unit
 * A package script or a workflow step; `gated` marks what the gate, the tests or CI run.
 * @typedef {Readonly<{ file: string; problem: string; script: string }>} Finding
 * @typedef {Readonly<{ file: string; reason: string; script: string }>} Exception
 * @typedef {Readonly<{ exceptions: ReadonlyArray<Exception>; find: (context: Readonly<{ root: string; units: ReadonlyArray<Unit> }>) => ReadonlyArray<Finding>; id: string }>} Rule
 */

/** Test workers a local run may use; CI may also use up to half the cores. */
const workerCap = 2;
const ciWorkerPercent = 50;
const heapCapMiB = 4096;
const gatedScript = /^(?:build|check|coverage|lint|test|typecheck)(?::|$)/u;

/** @param {string} tool */
const invokes = (tool) => new RegExp(`(?<![\\w@:.-])${tool}(?![\\w:.-])`, "u");

/** The value of a flag: undefined when absent, empty when it has none. @param {string} command @param {string} flag */
const flagValue = (command, flag) => {
  const pattern = `(?:^|\\s)(?:${flag})(?:[=\\s]+([^\\s-]\\S*))?(?=\\s|$)`;
  const match = new RegExp(pattern, "u").exec(command);
  return match === null ? undefined : (match[1] ?? "");
};

/** The commands of a script, split at `&&`, `||`, `;`, `|` and newlines; a backslash continues a line. @param {string} text */
const commandsOf = (text) =>
  text
    .replaceAll("\\\n", " ")
    .split(/&&|\|\||[;|\n]/u)
    .map((command) => command.trim())
    .filter((command) => command !== "" && !command.startsWith("#"));

/** @param {(command: string, unit: Unit) => ReadonlyArray<string>} inspect The problems of one command. @returns {Rule["find"]} */
const eachCommand =
  (inspect) =>
  ({ units }) =>
    units.flatMap((unit) =>
      commandsOf(unit.text).flatMap((command) =>
        inspect(command, unit).map((problem) => ({
          file: unit.file,
          problem,
          script: unit.name,
        })),
      ),
    );

/** @param {string} file @param {RegExp} pattern @param {string} problem @returns {Rule["find"]} */
const fileHas =
  (file, pattern, problem) =>
  ({ root }) =>
    pattern.test(readFileSync(resolve(root, file), "utf8"))
      ? []
      : [{ file, problem, script: "(file)" }];

/** A test runner command passes its worker flag with at most the cap. @param {RegExp} runner @param {string} flag */
const capsWorkers =
  (runner, flag) =>
  (/** @type {string} */ command, /** @type {Unit} */ unit) => {
    const value = flagValue(command, flag) ?? "";
    if (!runner.test(command)) return [];
    if (value === "") return [`needs ${flag}=N`];
    const count = Number.parseInt(value, 10);
    const allowed = value.endsWith("%")
      ? unit.ci && count <= ciWorkerPercent
      : count <= workerCap;
    return allowed
      ? []
      : [`${flag}=${value} is above the cap of ${String(workerCap)}`];
  };

/**
 * Each rule's `exceptions` rows ({ file, reason, script }) name the script
 * that needs to differ and say why.
 * @type {ReadonlyArray<Rule>}
 */
export const rules = [
  {
    exceptions: [],
    find: eachCommand((command) =>
      invokes("eslint").test(command) &&
      flagValue(command, "--cache") === undefined
        ? ["eslint has no --cache"]
        : [],
    ),
    id: "eslint-cache",
  },
  {
    exceptions: [],
    // A build or test script empties its output folder first, so a cache would skip nothing.
    find: eachCommand((command) =>
      invokes("tsc").test(command) &&
      flagValue(command, "--noEmit") !== undefined
        ? ["--incremental", "--tsBuildInfoFile"]
            .filter((flag) => flagValue(command, flag) === undefined)
            .map((flag) => `tsc has no ${flag}`)
        : [],
    ),
    id: "tsc-incremental",
  },
  {
    exceptions: [],
    find: eachCommand(capsWorkers(invokes("vitest"), "--maxWorkers")),
    id: "vitest-workers",
  },
  {
    exceptions: [],
    find: eachCommand(
      capsWorkers(
        /(?:^|\s)node\s(?:.*\s)?--test(?:\s|$)/u,
        "--test-concurrency",
      ),
    ),
    id: "node-test-concurrency",
  },
  {
    exceptions: [],
    find: eachCommand((command, unit) =>
      unit.gated && flagValue(command, "--watch\\w*") !== undefined
        ? ["--watch keeps a process running; a gated script must exit"]
        : [],
    ),
    id: "no-watch",
  },
  {
    exceptions: [],
    find: eachCommand((command) => {
      if (!command.includes("NODE_OPTIONS=")) return [];
      const size = /--max-old-space-size=(\d+)/u.exec(command)?.[1];
      if (size === undefined)
        return ["NODE_OPTIONS sets no --max-old-space-size"];
      return Number(size) <= heapCapMiB
        ? []
        : [`--max-old-space-size=${size} is above ${String(heapCapMiB)} MiB`];
    }),
    id: "heap-cap",
  },
  {
    exceptions: [],
    find: fileHas(
      ".github/workflows/ci.yml",
      /scripts\/quality\/change-scope\.mjs/u,
      "does not run scripts/quality/change-scope.mjs",
    ),
    id: "change-scope",
  },
  {
    exceptions: [],
    find: fileHas(
      "pnpm-workspace.yaml",
      /^packageImportMethod:\s*clone-or-copy\s*$/mu,
      "does not keep packageImportMethod: clone-or-copy",
    ),
    id: "shared-store",
  },
  {
    exceptions: [],
    find: fileHas(
      "turbo.json",
      /^\s*"concurrency":\s*"[12]"/mu,
      'does not cap Turborepo at "concurrency": "2"',
    ),
    id: "turbo-concurrency",
  },
];

/** @param {string} root */
const packageUnits = (root) =>
  ["", ...packageDirectories(root)].flatMap((directory) => {
    const file = posix.join(directory, "package.json");
    /** @type {{ scripts?: Record<string, string> }} */
    const manifest = JSON.parse(readFileSync(resolve(root, file), "utf8"));
    return Object.entries(manifest.scripts ?? {}).map(([name, text]) => ({
      ci: false,
      file,
      gated: gatedScript.test(name),
      name,
      text,
    }));
  });

/**
 * Every `run` and `command` value of a workflow and every `NODE_OPTIONS` it
 * sets, named by the nearest step or job name.
 * @param {string} file @param {unknown} node @param {string} name @returns {Array<Unit>}
 */
const workflowUnits = (file, node, name) => {
  if (typeof node !== "object" || node === null) return [];
  if (Array.isArray(node))
    return node.flatMap((item) => workflowUnits(file, item, name));
  const record = /** @type {Record<string, unknown>} */ (node);
  const here = typeof record.name === "string" ? record.name : name;
  return Object.entries(record).flatMap(([key, value]) => {
    if (typeof value !== "string") return workflowUnits(file, value, here);
    if (!["command", "NODE_OPTIONS", "run"].includes(key)) return [];
    const text = key === "NODE_OPTIONS" ? `NODE_OPTIONS="${value}"` : value;
    return [{ ci: true, file, gated: true, name: here, text }];
  });
};

/** @param {string} root */
const unitsOf = (root) => [
  ...packageUnits(root),
  ...readdirSync(resolve(root, ".github/workflows"))
    .filter((name) => /\.ya?ml$/u.test(name))
    .sort()
    .flatMap((name) => {
      const file = `.github/workflows/${name}`;
      const workflow = parse(readFileSync(resolve(root, file), "utf8"));
      return workflowUnits(file, workflow, "workflow");
    }),
];

/** @param {Exception} row @param {Finding} finding */
const excuses = (row, finding) =>
  row.file === finding.file && row.script === finding.script;

/** Drops the findings an exception excuses; a row with no reason or no finding is a finding too. @param {Rule} rule @param {ReadonlyArray<Finding>} findings */
const withExceptions = ({ exceptions }, findings) => [
  ...findings.filter(
    (finding) => !exceptions.some((row) => excuses(row, finding)),
  ),
  ...exceptions.flatMap((row) =>
    [
      ...(row.reason.trim() === "" ? ["exception has no reason"] : []),
      ...(findings.some((finding) => excuses(row, finding))
        ? []
        : ["stale exception: it excuses nothing"]),
    ].map((problem) => ({ file: row.file, problem, script: row.script })),
  ),
];

/** One line per finding. @param {Readonly<{ root: string; rules?: ReadonlyArray<Rule> }>} options */
export const checkLeanDevelopment = ({ root, rules: selected = rules }) => {
  const units = unitsOf(root);
  return selected.flatMap((rule) =>
    withExceptions(rule, rule.find({ root, units })).map(
      ({ file, problem, script }) =>
        `${file}: ${script}: ${problem} (${rule.id})`,
    ),
  );
};

if (isDirectRun(import.meta.url)) {
  const findings = checkLeanDevelopment({ root: repositoryRoot });
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
  else console.log("Lean-development defaults hold.");
}
