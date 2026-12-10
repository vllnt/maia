import console from "node:console";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

/**
 * Architecture guardrails (docs/contributing/architecture.mdx#guardrails):
 * one static list of the checks that keep the architecture from drifting,
 * each with the rule it guards, its owner and the condition that retires it.
 *
 * `pnpm check:architecture` runs every local guardrail's command once (one
 * command can guard more than one rule) and exits 1 when a command fails or
 * a source file the list names is missing. `--list` prints the list and runs
 * nothing. `--base <ref>` sets the base of the change checks (default
 * origin/main). A guardrail that needs private input (a term list, the
 * owner's confirmations) names where it runs; this command skips it.
 */

/**
 * @typedef {Readonly<{
 *   command: ReadonlyArray<string>;
 *   id: string;
 *   local: boolean;
 *   owner: string;
 *   removal: string;
 *   rule: string;
 *   runs: string;
 *   source: string;
 * }>} Guardrail
 * `command` is the arguments of `node`, with `{base}` for the base ref;
 * `source` is the file that implements the check; `runs` says where else it
 * runs.
 */

const lintPolicy = ["scripts/quality/lint-policy.mjs"];
const documentationPolicy = ["scripts/quality/documentation-policy.mjs"];
const lintPolicyRuns = "pnpm lint:policy; CI static checks";

/** @type {ReadonlyArray<Guardrail>} */
export const guardrails = [
  {
    command: lintPolicy,
    id: "package-ownership",
    local: true,
    owner: "tooling maintainers",
    removal: "never: extend it to each new package or binary",
    rule: "dependencies flow one way; clients never import Node",
    runs: lintPolicyRuns,
    source: "scripts/quality/package-ownership.mjs",
  },
  {
    command: lintPolicy,
    id: "dependency-graph",
    local: true,
    owner: "tooling maintainers",
    removal: "its baseline is deleted at zero cycles; the check stays strict",
    rule: "no new import cycles",
    runs: lintPolicyRuns,
    source: "scripts/quality/dependency-graph.mjs",
  },
  {
    command: lintPolicy,
    id: "maia-effect-baseline",
    local: true,
    owner: "tooling maintainers",
    removal: "its ledger is deleted at zero entries; the ESLint rules stay",
    rule: "Effect everywhere, no exception",
    runs: `${lintPolicyRuns}; ESLint in every package`,
    source: "scripts/eslint/effect-boundaries/audit/audit.mjs",
  },
  {
    command: lintPolicy,
    id: "maia-source-baseline",
    local: true,
    owner: "tooling maintainers",
    removal: "its baseline is deleted at zero entries; the ESLint rules stay",
    rule: "folders, file size and names follow source organization",
    runs: `${lintPolicyRuns}; ESLint in every package`,
    source: "scripts/eslint/source-organization/baseline/baseline.mjs",
  },
  {
    command: lintPolicy,
    id: "reachable-files",
    local: true,
    owner: "tooling maintainers",
    removal: "its baseline is deleted at zero files; the check stays strict",
    rule: "no unreachable source files",
    runs: lintPolicyRuns,
    source: "scripts/quality/reachable-files.mjs",
  },
  {
    command: ["scripts/quality/registry-parity.mjs"],
    id: "registry-parity",
    local: true,
    owner: "protocol maintainers",
    removal:
      "when every surface is generated from a catalog lock and a lock diff checks it",
    rule: "one operation contract: every surface matches the registry",
    runs: "CI static checks",
    source: "scripts/quality/registry-parity.mjs",
  },
  {
    command: ["scripts/quality/headless-surface.mjs"],
    id: "headless-surface",
    local: true,
    owner: "CLI maintainers",
    removal: "its gap list is deleted at zero gaps; the check stays strict",
    rule: "setup and migration run headless, from the CLI",
    runs: "CI static checks",
    source: "scripts/quality/headless-surface.mjs",
  },
  {
    command: ["scripts/quality/environment-variables.mjs"],
    id: "environment-variables",
    local: true,
    owner: "tooling maintainers",
    removal: "never: settings move to config files, and the list only shrinks",
    rule: "every environment variable is declared and read",
    runs: "CI static checks",
    source: "scripts/quality/environment-variables.mjs",
  },
  {
    command: ["scripts/quality/test-quarantine.mjs"],
    id: "test-quarantine",
    local: true,
    owner: "tooling maintainers",
    removal: "when one expiry list covers every kind of temporary code",
    rule: "a quarantined test has an owner and expires",
    runs: "CI static checks",
    source: "scripts/quality/test-quarantine.mjs",
  },
  {
    command: ["scripts/quality/growth.mjs", "--base", "{base}"],
    id: "growth",
    local: true,
    owner: "tooling maintainers",
    removal: "never: the budget only tightens",
    rule: "changes stay small",
    runs: "pre-push; CI growth",
    source: "scripts/quality/growth.mjs",
  },
  {
    command: [
      "scripts/quality/change-guard.mjs",
      "content",
      "--base",
      "{base}",
    ],
    id: "change-guard",
    local: true,
    owner: "tooling maintainers",
    removal: "never: extend it so boundary files need a decision",
    rule: "no token-shaped strings or oversized files in a change",
    runs: "pre-commit; CI growth",
    source: "scripts/quality/change-guard.mjs",
  },
  {
    command: ["scripts/quality/documentation-contract.mjs"],
    id: "documentation-contract",
    local: true,
    owner: "documentation maintainers",
    removal: "when the docs site no longer imports docs/ from this repository",
    rule: "docs/ follows the layout the docs site imports",
    runs: "pre-push; CI static checks",
    source: "scripts/quality/documentation-contract.mjs",
  },
  {
    command: documentationPolicy,
    id: "documentation-drift",
    local: true,
    owner: "documentation maintainers",
    removal: "never: extend it to AGENTS.md",
    rule: "counts and lists in docs match the code",
    runs: "pnpm lint:documentation; CI static checks",
    source: "scripts/quality/documentation-drift.mjs",
  },
  {
    command: ["scripts/quality/genericity.mjs"],
    id: "genericity",
    local: false,
    owner: "release maintainers",
    removal: "never",
    rule: "no deployment-specific identifiers in tracked files or commits",
    runs: "pre-push with the private term list; the CI genericity workflow",
    source: "scripts/quality/genericity.mjs",
  },
  {
    command: ["scripts/quality/public-check/public-check.mjs"],
    id: "public-check",
    local: false,
    owner: "release maintainers",
    removal: "when the per-change scans cover every check it runs",
    rule: "nothing private is published, over the whole history",
    runs: "pnpm public:check on a mirror clone, with the term list and confirmations",
    source: "scripts/quality/public-check/public-check.mjs",
  },
];

/** @param {Guardrail} guardrail @returns {string} */
const describe = ({ id, local, owner, removal, rule, runs, source }) =>
  [
    `${id}: ${rule}`,
    `  check: ${source}${local ? "" : " (not run by check:architecture)"}`,
    `  runs: ${runs}`,
    `  owner: ${owner}`,
    `  removal: ${removal}`,
  ].join("\n");

/** @param {ReadonlyArray<Guardrail>} list @returns {string} */
export const listGuardrails = (list) => list.map(describe).join("\n");

/**
 * @typedef {Readonly<{
 *   base: string;
 *   exists: (path: string) => boolean;
 *   list: ReadonlyArray<Guardrail>;
 *   run: (arguments_: ReadonlyArray<string>) => number;
 * }>} Context
 */

/**
 * Runs each local command once and returns one line per guardrail; any
 * missing source or failed command makes `ok` false.
 * @param {Context} context
 * @returns {Readonly<{ lines: ReadonlyArray<string>; ok: boolean }>}
 */
export const checkArchitecture = ({ base, exists, list, run }) => {
  /** @type {Map<string, number>} */
  const statuses = new Map();
  const lines = list.map((guardrail) => {
    const missing = [
      ...new Set([guardrail.source, guardrail.command[0] ?? ""]),
    ].filter((path) => !exists(path));
    if (missing.length > 0)
      return `FAIL ${guardrail.id}: ${missing.join(", ")} is missing; restore the check or remove its entry from scripts/quality/architecture-manifest.mjs`;
    if (!guardrail.local)
      return `SKIP ${guardrail.id}: runs in ${guardrail.runs}`;
    const arguments_ = guardrail.command.map((part) =>
      part === "{base}" ? base : part,
    );
    const key = arguments_.join(" ");
    const status = statuses.get(key) ?? run(arguments_);
    statuses.set(key, status);
    return status === 0
      ? `pass ${guardrail.id}`
      : `FAIL ${guardrail.id}: node ${key} exited ${String(status)}; run it alone for its findings`;
  });
  return { lines, ok: !lines.some((line) => line.startsWith("FAIL")) };
};

/** @param {ReadonlyArray<string>} arguments_ @returns {number} */
const runNode = (arguments_) => {
  const result = runCommand({
    arguments: arguments_,
    command: process.execPath,
    cwd: repositoryRoot,
  });
  if (result.status !== 0) console.error(`${result.stdout}${result.stderr}`);
  return result.status;
};

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      base: { default: "origin/main", type: "string" },
      list: { default: false, type: "boolean" },
    },
  });
  if (values.list) {
    console.info(listGuardrails(guardrails));
  } else {
    const { lines, ok } = checkArchitecture({
      base: values.base,
      exists: (path) => existsSync(join(repositoryRoot, path)),
      list: guardrails,
      run: runNode,
    });
    lines.forEach((line) => {
      console.info(line);
    });
    if (!ok) process.exitCode = 1;
  }
}
