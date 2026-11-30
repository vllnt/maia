import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

/**
 * The pinned secret scanner on the staged changes of a commit, with the
 * repository's `.gitleaks.toml`, and the one reader of its report: the hook
 * and the secret scan workflow both print a finding through `readFindings`,
 * as a file, a line, a rule and a short commit. Nothing else of the report
 * prints: `--redact` masks a finding's own value and leaves the text around
 * it, which can hold another one. A missing scanner, or another version of
 * it, leaves one note and passes: the workflow is the gate.
 *
 * A direct run reads a report for the workflow:
 * `node scripts/hooks/secret-scan.mjs --report <file> --status <exit status>`.
 * Every import is a Node built-in, so the job installs nothing.
 */

/** The release the workflow downloads; install the same one. */
export const secretScannerVersion = "8.30.1";

/** The scanner as the hook finds it on `PATH`. */
export const secretScannerCommand = "gitleaks";

const scanArguments = [
  "git",
  "--pre-commit",
  "--staged",
  "--redact",
  "--config",
  ".gitleaks.toml",
  "--no-banner",
  "--no-color",
  "--log-level",
  "error",
  "--report-format",
  "json",
  "--report-path",
  "-",
];

const maximumReportBytes = 16 * 1024 * 1024;

const guide = `see "Secret scan" in docs/contributing/development.mdx`;

const missingNote = `not run: gitleaks ${secretScannerVersion} is not installed (${guide}); CI runs the scan`;

/** @param {string} found */
const versionNote = (found) =>
  `not run: found gitleaks ${found === "" ? "of an unknown version" : found}, want ${secretScannerVersion} (${guide}); CI runs the scan`;

const stagedFix =
  "unstage the file (git restore --staged <path>); keep secrets in your environment, and build a test fixture's value at runtime; allow a fixture by path and rule in .gitleaks.toml";

const commitFix = `take the value out of the commits of the change and rotate it if it is real: a later commit that deletes the line does not pass. Build a test fixture's value at runtime, or allow a fixture by path and rule in .gitleaks.toml (${guide})`;

/**
 * @typedef {Readonly<{
 *   fix?: string;
 *   notes?: ReadonlyArray<string>;
 *   problems: ReadonlyArray<string>;
 * }>} ScanOutcome
 */

/** @param {string} report @returns {unknown} */
const parseReport = (report) => {
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(report);
    return parsed;
  } catch {
    return [];
  }
};

/**
 * The findings of the scanner's JSON report, as `file:line`, the rule that
 * matched and, for a finding in a commit, the start of its id; none for text
 * that holds no report. It reads those four fields and no other. `showPath`
 * turns each file path into the text that prints.
 * @param {string} report @param {(path: string) => string} [showPath]
 * @returns {ReadonlyArray<string>}
 */
export const readFindings = (report, showPath = (path) => path) => {
  const parsed = parseReport(report);
  return Array.isArray(parsed)
    ? parsed.map((finding) => {
        const read = (/** @type {string} */ key) =>
          typeof finding === "object" && finding !== null
            ? String(Reflect.get(finding, key) ?? "")
            : "";
        const commit = read("Commit").slice(0, 8);
        const where = commit === "" ? "" : `, commit ${commit}`;
        return `${showPath(read("File"))}:${read("StartLine")} adds what the secret scanner reads as a secret (rule ${read("RuleID")}${where})`;
      })
    : [];
};

/**
 * What a scan means: its findings fail it, and so does a scanner that failed
 * and reported none; `why` then says where to look.
 * @param {Readonly<{ fix: string; report: string; status: number; why: string }>} scan
 * @returns {ScanOutcome}
 */
const judgeScan = ({ fix, report, status, why }) => {
  const findings = readFindings(report);
  if (findings.length > 0) return { fix, problems: findings };
  return status === 0
    ? { problems: [] }
    : {
        problems: [
          `the secret scanner failed (exit ${String(status)}) and reported no finding: ${why}`,
        ],
      };
};

/**
 * The scanner's result, or "missing" when no such command exists.
 * @param {string} command @param {string} root @param {ReadonlyArray<string>} arguments_
 */
const runScanner = (command, root, arguments_) => {
  try {
    return runCommand({
      arguments: arguments_,
      command,
      cwd: root,
      maximumBufferBytes: maximumReportBytes,
    });
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") {
      return "missing";
    }
    throw error;
  }
};

/**
 * Scans the staged changes of the repository at `root`, when the scanner
 * there is the pinned release.
 * @param {Readonly<{ command: string; root: string }>} input `command` is the scanner to run
 * @returns {ScanOutcome}
 */
export const checkStagedSecrets = ({ command, root }) => {
  const version = runScanner(command, root, ["version"]);
  if (version === "missing") return { notes: [missingNote], problems: [] };
  const found = version.stdout.trim().replace(/^v/u, "");
  if (found !== secretScannerVersion) {
    return { notes: [versionNote(found)], problems: [] };
  }
  const scan = runScanner(command, root, scanArguments);
  return scan === "missing"
    ? { notes: [missingNote], problems: [] }
    : judgeScan({
        fix: stagedFix,
        report: scan.stdout,
        status: scan.status,
        why: `run gitleaks ${scanArguments.slice(0, 6).join(" ")} to see why`,
      });
};

/**
 * The workflow's scan, from the report file the scanner wrote and its exit
 * status. A missing report fails, and so does a status that is no number.
 * @param {Readonly<{ report?: string | undefined; status?: string | undefined }>} input
 * @returns {ScanOutcome}
 */
export const checkReportFile = ({ report: path = "", status }) => {
  const exit = Number.parseInt(status ?? "", 10);
  try {
    return judgeScan({
      fix: commitFix,
      report: readFileSync(path, "utf8"),
      status: Number.isInteger(exit) ? exit : 1,
      why: "the scanner's own lines above say why",
    });
  } catch {
    return { problems: [`the secret scanner left no report at "${path}"`] };
  }
};

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: { report: { type: "string" }, status: { type: "string" } },
  });
  const { fix, problems } = checkReportFile(values);
  if (problems.length > 0) {
    console.error(
      [...problems, ...(fix === undefined ? [] : [`Fix: ${fix}`])].join("\n"),
    );
    process.exitCode = 1;
  }
}
