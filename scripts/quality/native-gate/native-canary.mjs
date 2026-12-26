import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { launchScriptc, readBaselines } from "../native-gate.mjs";

import { checkProgram, countNames, fixedRuns } from "./native-outcome.mjs";
import { nativeProgramRoots } from "./native-programs.mjs";

/**
 * The weekly native canary: builds each native program against the latest
 * Effect 4.x and the latest scriptc, in a scratch install outside the
 * repository, and runs the outcome gate's checks. It reports and blocks
 * nothing: it says when the pinned Effect 4.0.0 can move
 * (docs/contributing/development.mdx#native-canary).
 */

/** The ranges the canary installs. */
export const canaryVersions = {
  effect: "^4.0.0",
  scriptc: "latest",
};

/** @param {string} file @returns {Readonly<Record<string, unknown>>} */
const readJson = (file) => {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  return typeof parsed === "object" && parsed !== null
    ? /** @type {Readonly<Record<string, unknown>>} */ (parsed)
    : {};
};

/**
 * A scratch install root that keeps the repository's dependency policy:
 * a version installs 7 days after its release, except Effect's and
 * scriptc's, which the operator takes at once.
 * @param {Readonly<Record<string, string>>} dependencies @param {string} name
 * @returns {Readonly<Record<string, string>>} file name -> text
 */
export const scratchRoot = (dependencies, name) => ({
  "package.json": `${JSON.stringify(
    {
      dependencies,
      name,
      packageManager: String(
        readJson(join(repositoryRoot, "package.json")).packageManager,
      ),
      private: true,
      type: "module",
    },
    undefined,
    2,
  )}\n`,
  "pnpm-workspace.yaml": [
    "allowBuilds:",
    "  esbuild: false",
    "  scriptc: true",
    "minimumReleaseAge: 10080",
    "minimumReleaseAgeExclude:",
    "  - effect",
    '  - "@effect/*"',
    "  - scriptc",
    '  - "@scriptc/*"',
    "",
  ].join("\n"),
});

/** @param {string} directory @param {Readonly<Record<string, string>>} files */
const install = (directory, files) => {
  mkdirSync(directory, { recursive: true });
  Object.entries(files).forEach(([file, body]) => {
    writeFileSync(join(directory, file), body);
  });
  const { status } = spawnSync("pnpm", ["install"], {
    cwd: directory,
    stdio: "inherit",
  });
  if (status !== 0) throw new Error(`pnpm install failed in ${directory}`);
};

/** @param {string} directory @param {string} name @returns {string} */
const installedVersion = (directory, name) =>
  String(
    readJson(join(directory, "node_modules", name, "package.json")).version,
  );

/**
 * Copies one native program into the scratch folder and installs it on the
 * latest Effect 4.x; returns its folder there and its package name.
 * @param {string} folder @param {string} scratch
 */
const installProgram = (folder, scratch) => {
  const source = join(repositoryRoot, folder);
  const name = String(readJson(join(source, "package.json")).name);
  const directory = join(scratch, folder);
  ["src", "fixtures"].forEach((part) => {
    cpSync(join(source, part), join(directory, part), { recursive: true });
  });
  const { effect } = canaryVersions;
  const dependencies = { ["@effect/platform-node-shared"]: effect, effect };
  install(directory, scratchRoot(dependencies, name.replace("@maiaos/", "")));
  return { directory, name };
};

/**
 * The candidate's counts against the pinned baseline. A count above the
 * baseline fails the candidate; a count below it, or any count from another
 * scriptc version, becomes a note. Neither gives advice: the pinned build
 * alone sets the pinned baseline.
 * @param {import("./native-outcome.mjs").MeasuredCounts | undefined} counts
 * @param {import("./native-outcome.mjs").ProgramBaseline | undefined} baseline
 * @returns {Readonly<{ failures: ReadonlyArray<string>; notes: ReadonlyArray<string> }>}
 */
export const canaryCounts = (counts, baseline) => {
  if (counts === undefined) return { failures: [], notes: [] };
  if (baseline === undefined)
    return { failures: [], notes: ["no pinned baseline to compare with"] };
  const pinned = (/** @type {"blockers" | "fences" | "islandReasons"} */ key) =>
    `${key} ${String(counts[key])}, pinned baseline ${String(baseline[key])}`;
  const differ = countNames.filter((key) => counts[key] !== baseline[key]);
  if (counts.version !== baseline.scriptc)
    return {
      failures: [],
      notes: differ.map(
        (key) =>
          `${pinned(key)} (scriptc ${counts.version} against the pinned ${baseline.scriptc}, not comparable)`,
      ),
    };
  return {
    failures: differ
      .filter((key) => counts[key] > baseline[key])
      .map((key) => `${pinned(key)}: above it`),
    notes: differ
      .filter((key) => counts[key] < baseline[key])
      .map((key) => `${pinned(key)}: below it, information only`),
  };
};

/**
 * One Markdown list item; a multi-line text keeps its first line and puts
 * the rest in a code block.
 * @param {string} label @param {string} text @returns {string}
 */
const item = (label, text) => {
  const [first = "", ...rest] = text.split("\n");
  if (rest.length === 0) return `- ${label}: ${first}`;
  const block = ["```text", ...rest, "```"].map((line) => `  ${line}`);
  return [`- ${label}: ${first}`, "", ...block].join("\n");
};

/**
 * A program's section of the canary report: what it measured, its notes and
 * its candidate failures.
 * @param {Readonly<{ baseline: import("./native-outcome.mjs").ProgramBaseline | undefined; name: string; outcome: import("./native-outcome.mjs").ProgramOutcome; versions: string }>} input
 * @returns {Readonly<{ findings: ReadonlyArray<string>; text: string }>}
 */
export const canarySection = ({ baseline, name, outcome, versions }) => {
  const { failures, notes } = canaryCounts(outcome.counts, baseline);
  const findings = [...outcome.findings, ...failures];
  const verdict =
    findings.length === 0 ? "candidate passes" : "candidate fails";
  const lines = [
    ...outcome.measured.map((line) => item("measured", line)),
    ...notes.map((line) => item("note", line)),
    ...findings.map((line) => item("candidate failure", line)),
  ];
  const text = [`### ${name}: ${verdict}`, "", versions, "", ...lines, ""];
  return { findings, text: text.join("\n") };
};

/**
 * The whole report from the programs' sections, and whether every candidate
 * passed. The introduction claims no build: a section says what happened.
 * @param {ReadonlyArray<Readonly<{ findings: ReadonlyArray<string>; text: string }>>} sections
 * @returns {Readonly<{ passed: boolean; report: string }>}
 */
export const canaryReport = (sections) => ({
  passed: sections.every(({ findings }) => findings.length === 0),
  report: [
    "## Native canary (report only)",
    "",
    "This report checks the native programs against the latest Effect 4.x and scriptc. A candidate failure blocks nothing and changes no pinned baseline: the pinned build is the gate, and only it sets its baseline.",
    "",
    ...sections.map(({ text }) => text),
  ].join("\n"),
});

/**
 * Installs one native program on the latest releases and checks its
 * outcomes against its committed baseline.
 * @param {Readonly<{ folder: string; scratch: string; scriptc: string; tools: string }>} input
 * @returns {Readonly<{ findings: ReadonlyArray<string>; text: string }>}
 */
const canaryProgram = ({ folder, scratch, scriptc, tools }) => {
  const { directory, name } = installProgram(folder, scratch);
  const baseline = readBaselines(repositoryRoot).programs?.[name];
  const fixed = fixedRuns[name] ?? { arguments: [], stdin: "" };
  const entry = baseline?.entry ?? "src/bin/main.ts";
  const toolsDirectory = tools;
  const outcome = checkProgram({
    directory,
    entry,
    fixed,
    scriptc,
    toolsDirectory,
  });
  const versions = `effect ${installedVersion(directory, "effect")}, scriptc ${installedVersion(tools, "scriptc")}`;
  return canarySection({ baseline, name, outcome, versions });
};

/**
 * Installs the latest scriptc into `tools`, runs its launcher once when it
 * has one (launchScriptc), and returns its compiler's path.
 * @param {string} tools @returns {string}
 */
export const installTools = (tools) => {
  install(tools, scratchRoot({ scriptc: canaryVersions.scriptc }, "tools"));
  return launchScriptc(tools);
};

/**
 * Builds and checks every native program on the latest releases; returns
 * the Markdown report and whether every outcome held.
 * @returns {Readonly<{ passed: boolean; report: string }>}
 */
const runCanary = () => {
  const scratch = mkdtempSync(join(tmpdir(), "maia-native-canary-"));
  const tools = join(scratch, "tools");
  const scriptc = installTools(tools);
  return canaryReport(
    nativeProgramRoots.map((folder) =>
      canaryProgram({ folder, scratch, scriptc, tools }),
    ),
  );
};

/** @param {string} report @param {Readonly<NodeJS.ProcessEnv>} environment */
const writeSummary = (report, environment) => {
  const summary = environment.GITHUB_STEP_SUMMARY ?? "";
  if (summary !== "") appendFileSync(summary, `${report}\n`);
};

if (isDirectRun(import.meta.url)) {
  const { passed, report } = runCanary();
  console.info(report);
  writeSummary(report, process.env);
  process.exitCode = passed ? 0 : 1;
}
