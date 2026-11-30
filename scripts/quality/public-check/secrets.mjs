import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readFindings,
  secretScannerCommand,
  secretScannerVersion,
} from "../../hooks/secret-scan.mjs";
import { runCommand } from "../../lib/process.mjs";

import { check } from "./checks.mjs";
import { gitText } from "./history.mjs";

/**
 * Check 3: the pinned secret scanner over every ref, with the
 * `.gitleaks.toml` of HEAD, read through the secret scan's one reader. A
 * missing scanner or another version fails as unverified.
 */

const byHand = "run gitleaks by hand to see why";

/** @param {string} problem @param {string} fix */
const failed = (problem, fix) =>
  check("secrets", [{ fix, problem, where: "history" }]);

/** @param {string} scanner @param {string} gitDirectory */
const installedVersion = (scanner, gitDirectory) => {
  try {
    return runCommand({
      arguments: ["version"],
      command: scanner,
      cwd: gitDirectory,
    })
      .stdout.trim()
      .replace(/^v/u, "");
  } catch {
    return "";
  }
};

/** @param {string} scanner @param {string} gitDirectory @param {string} work */
const scan = (scanner, gitDirectory, work) => {
  const config = join(work, "gitleaks.toml");
  writeFileSync(
    config,
    gitText(gitDirectory, ["cat-file", "blob", "HEAD:.gitleaks.toml"]),
  );
  const report = join(work, "report.json");
  const run = runCommand({
    arguments: [
      "git",
      "--redact",
      "--no-banner",
      "--no-color",
      "--log-level",
      "error",
      "--config",
      config,
      "--report-format",
      "json",
      "--report-path",
      report,
      "--log-opts=--exclude=refs/stash --all",
      gitDirectory,
    ],
    command: scanner,
    cwd: gitDirectory,
    maximumBufferBytes: 64 * 1024 * 1024,
  });
  return { report, status: run.status };
};

/** @param {string} report @param {number} status @param {(path: string) => string} safePath */
const judge = (report, status, safePath) => {
  let text;
  try {
    text = readFileSync(report, "utf8");
  } catch {
    return failed(
      `the secret scanner left no report (exit ${String(status)})`,
      byHand,
    );
  }
  const findings = readFindings(text, safePath);
  if (findings.length === 0 && status !== 0) {
    return failed(
      `the secret scanner failed (exit ${String(status)}) with no finding`,
      byHand,
    );
  }
  return check(
    "secrets",
    findings.map((problem) => ({
      fix: "revoke the value if it is real; allow a made-up fixture by its path and rule in .gitleaks.toml",
      problem,
      where: "history",
    })),
  );
};

/**
 * @param {Readonly<{ gitDirectory: string; safePath: (path: string) => string; scanner?: string | undefined }>} input
 *   `safePath` names a finding's file without a private term
 */
export const secretCheck = ({
  gitDirectory,
  safePath,
  scanner = secretScannerCommand,
}) => {
  const version = installedVersion(scanner, gitDirectory);
  if (version !== secretScannerVersion) {
    return failed(
      `unverified: gitleaks ${secretScannerVersion} is not on PATH (found ${version === "" ? "none" : version})`,
      `install gitleaks ${secretScannerVersion} (see "Secret scan" in docs/contributing/development.mdx)`,
    );
  }
  const work = mkdtempSync(join(tmpdir(), "maia-public-check-"));
  try {
    const { report, status } = scan(scanner, gitDirectory, work);
    return judge(report, status, safePath);
  } catch (error) {
    return failed(
      error instanceof Error ? error.message : "the scan failed",
      "check that HEAD holds .gitleaks.toml",
    );
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};
