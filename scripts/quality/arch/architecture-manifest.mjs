import console from "node:console";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";
import { gateRunsLocally } from "../native-gate/native-gate.mjs";
import { NATIVE_UNAVAILABLE } from "../test-diff.mjs";

/**
 * Architecture guardrails (docs/contributing/architecture.mdx#guardrails):
 * one static list of the checks that keep the architecture from drifting.
 * Each check is one command and names the rules it guards, each rule with
 * its source file, owner and the condition that retires it.
 *
 * `pnpm check:architecture` runs every local check once and exits 1 when a
 * check fails, a file the list names is missing or an entry leaves a field
 * (its owner or removal condition, say) empty. Its exit 0 covers no
 * more than the local checks: this command skips a check that needs private
 * input (a term list, the owner's confirmations), and a skip is not a pass.
 * `--list` prints the list and runs nothing. `--base <ref>` sets the base of
 * the change checks (default origin/main).
 */

/**
 * @typedef {Readonly<{
 *   id: string;
 *   owner: string;
 *   removal: string;
 *   rule: string;
 *   source: string;
 * }>} Rule
 * @typedef {Readonly<{
 *   ci: string;
 *   command: ReadonlyArray<string>;
 *   id: string;
 *   local: boolean;
 *   rules: ReadonlyArray<Rule>;
 *   runs: string;
 *   script: string;
 *   skip?: string;
 * }>} Check
 * `ci` is the CI job that runs it, as the architecture page's list names it;
 * `command` is the arguments of `node`, with `{base}` for the base ref;
 * `script` is the file it executes; `runs` says where else it runs; `skip`
 * says why a check that is not `local` is not run (default: it needs
 * private input).
 * @typedef {"failed" | "missing" | "passed" | "skipped"} Outcome
 */

const tooling = "tooling maintainers";
const documentation = "documentation maintainers";
const release = "release maintainers";
const atZero =
  "its baseline is deleted at zero entries; the check stays strict";

/**
 * A check that guards one rule, named like it; its command runs its source.
 * @param {Rule & Partial<Pick<Check, "command" | "local" | "script" | "skip">> & Pick<Check, "ci" | "runs">} fields
 * @returns {Check}
 */
const solo = ({ ci, command, local = true, runs, script, skip, ...rule }) => ({
  ci,
  command: command ?? [rule.source],
  id: rule.id,
  local,
  rules: [rule],
  runs,
  script: script ?? rule.source,
  ...(skip === undefined ? {} : { skip }),
});

/** @type {ReadonlyArray<Check>} */
export const checks = [
  {
    ci: "static checks job",
    command: ["scripts/quality/lint-policy/lint-policy.mjs"],
    id: "lint-policy",
    local: true,
    rules: [
      {
        id: "package-ownership",
        owner: tooling,
        removal: "never: extend it to each new package or binary",
        rule: "packages keep their declared layers, imports and exports",
        source: "scripts/quality/import-graph/package-ownership.mjs",
      },
      {
        id: "dependency-graph",
        owner: tooling,
        removal: atZero,
        rule: "no new import cycles",
        source: "scripts/quality/import-graph/dependency-graph.mjs",
      },
      {
        id: "maia-effect-baseline",
        owner: tooling,
        removal: atZero,
        rule: "Effect everywhere, no exception",
        source: "scripts/eslint/effect-boundaries/audit/audit.mjs",
      },
      {
        id: "store-import-ratchet",
        owner: tooling,
        removal: atZero,
        rule: "in the Node, only the store's SQLite adapter imports node:sqlite",
        source:
          "scripts/eslint/effect-boundaries/sqlite-import/sqlite-import.mjs",
      },
      {
        id: "write-mask-ratchet",
        owner: tooling,
        removal: atZero,
        rule: "in the Node, only ownershipProblem() decides who may write a path",
        source: "scripts/eslint/effect-boundaries/write-mask/write-mask.mjs",
      },
      {
        id: "maia-source-baseline",
        owner: tooling,
        removal: atZero,
        rule: "folders, file size and names follow source organization",
        source: "scripts/eslint/source-organization/baseline/baseline.mjs",
      },
      {
        id: "reachable-files",
        owner: tooling,
        removal: atZero,
        rule: "no unreachable source files",
        source: "scripts/quality/import-graph/reachable-files.mjs",
      },
    ],
    runs: "pnpm lint:policy; CI static checks",
    script: "scripts/quality/lint-policy/lint-policy.mjs",
  },
  solo({
    ci: "static checks job",
    id: "registry-parity",
    owner: "protocol maintainers",
    removal: "when a catalog lock generates every surface and a diff checks it",
    rule: "one operation contract: every surface matches the registry",
    runs: "CI static checks",
    source: "scripts/quality/registry/registry-parity.mjs",
  }),
  solo({
    ci: "static checks job",
    command: ["scripts/quality/arch/catalog-lock.mjs", "--check"],
    id: "catalog-lock",
    owner: "protocol maintainers",
    removal: "never: the lock records the contract the published clients read",
    rule: "a breaking operation contract change updates the catalog lock",
    runs: "pre-push; CI static checks",
    source: "scripts/quality/arch/catalog-lock.mjs",
  }),
  solo({
    ci: "test job",
    command: [
      "--import",
      "./scripts/lib/test-environment.mjs",
      "--test",
      "scripts/quality/arch/protocol-public-exports.test.mjs",
    ],
    id: "protocol-public-exports",
    owner: "protocol maintainers",
    removal: "when the catalog lock covers the public exports",
    rule: "@maiaos/protocol publishes exactly its snapshot of names",
    runs: "pnpm test:tooling; CI test",
    script: "scripts/quality/arch/protocol-public-exports.test.mjs",
    source: "scripts/quality/arch/protocol-public-exports.mjs",
  }),
  solo({
    ci: "no CI job",
    command: ["scripts/quality/native-gate/native-gate.mjs", "--all"],
    id: "native-gate",
    local: gateRunsLocally(repositoryRoot),
    owner: tooling,
    removal:
      "when the native go/no-go drops scriptc, with its pin; a package's baseline goes when it reaches zero",
    rule: "a package compiled by scriptc has no Node island or blocker, and its dynamic statements and fences only shrink",
    runs: "pnpm native:gate <package>; the native canary's pinned dispatch",
    skip: "nothing has a baseline, or the pinned scriptc is not installed in scripts/quality/native (the gate's first run downloads about 0.8 GB)",
    source: "scripts/quality/native-gate/native-gate.mjs",
  }),
  solo({
    ci: "web E2E job",
    command: ["scripts/quality/test-diff.mjs", "--target", "native"],
    id: "test-diff",
    local: false,
    owner: tooling,
    removal:
      "when the native go/no-go drops the native build, with its target; until then it stays",
    rule: "a native build answers the public surfaces and codec vectors byte for byte like the Node build",
    runs: "--target node in the web E2E primitives part of CI; --target native once a native build exists",
    skip: NATIVE_UNAVAILABLE,
    source: "scripts/quality/test-diff.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "headless-surface",
    owner: "CLI maintainers",
    removal: "its gap list is deleted at zero gaps; the check stays strict",
    rule: "setup and migration run headless, from the CLI",
    runs: "CI static checks",
    source: "scripts/quality/cli/headless-surface.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "path-references",
    owner: tooling,
    removal:
      "never: configuration names source paths as plain strings, which no compiler checks",
    rule: "every source path that configuration, CI and tooling name exists",
    runs: "pre-push; CI static checks",
    source: "scripts/quality/gate-checks/path-references.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "environment-variables",
    owner: tooling,
    removal: "never: settings move to config files, and the list only shrinks",
    rule: "every environment variable is declared and read",
    runs: "CI static checks",
    source: "scripts/quality/arch/environment-variables.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "shrink-only",
    owner: tooling,
    removal: "each baseline it covers is deleted at zero entries",
    rule: "a legacy baseline file never grows against the merge base; no folder goes over 10 direct files, no folder over it gains one, no new code file has more than 400 lines, and no code file grows past 400 lines",
    runs: "pre-push; CI static checks",
    source: "scripts/quality/shrink/shrink-only.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "type-escapes",
    owner: tooling,
    removal:
      "when the count reaches zero and the lint rules refuse every escape",
    rule: "no file gains a type escape the TypeScript parser finds",
    runs: "pre-push; CI static checks",
    source: "scripts/quality/shrink/type-escapes.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "test-quarantine",
    owner: tooling,
    removal: "when one expiry list covers every kind of temporary code",
    rule: "a quarantined test has an owner and expires",
    runs: "CI static checks",
    source: "scripts/quality/test-policy/test-quarantine.mjs",
  }),
  solo({
    ci: "growth job",
    command: ["scripts/quality/growth.mjs", "--base", "{base}"],
    id: "growth",
    owner: tooling,
    removal: "never: the budget only tightens",
    rule: "changes stay small",
    runs: "pre-push; CI growth",
    source: "scripts/quality/growth.mjs",
  }),
  solo({
    ci: "growth job",
    command: [
      "scripts/quality/change-guard.mjs",
      "content",
      "--base",
      "{base}",
    ],
    id: "change-guard",
    owner: tooling,
    removal: "never: extend it so boundary files need a decision",
    rule: "no token-shaped strings or oversized files in a change",
    runs: "pre-commit; CI growth",
    source: "scripts/quality/change-guard.mjs",
  }),
  solo({
    ci: "static checks job",
    id: "documentation-contract",
    owner: documentation,
    removal: "when the docs site no longer imports docs/ from this repository",
    rule: "docs/ follows the layout the docs site imports",
    runs: "pre-push; CI static checks",
    source: "scripts/quality/documentation/documentation-contract.mjs",
  }),
  {
    ci: "static checks job",
    command: ["scripts/quality/documentation/documentation-policy.mjs"],
    id: "documentation-policy",
    local: true,
    rules: [
      {
        id: "documentation-drift",
        owner: documentation,
        removal: "never: extend it to AGENTS.md",
        rule: "counts and lists in docs match the code; the architecture page names the published packages and the checks below",
        source: "scripts/quality/documentation/documentation-drift.mjs",
      },
      {
        id: "instruction-budget",
        owner: documentation,
        removal: "never: budgets only go down",
        rule: "each AGENTS.md stays within its line budget and has its exact CLAUDE.md copy",
        source: "scripts/quality/ci-guards/instruction-budget.mjs",
      },
    ],
    runs: "pnpm lint:documentation; CI static checks",
    script: "scripts/quality/documentation/documentation-policy.mjs",
  },
  solo({
    ci: "genericity workflow",
    id: "genericity",
    local: false,
    owner: release,
    removal: "never",
    rule: "no deployment-specific identifiers in tracked files or commits",
    runs: "pre-push with the private term list; the CI genericity workflow",
    source: "scripts/quality/genericity/genericity.mjs",
  }),
  solo({
    ci: "no CI job",
    id: "public-check",
    local: false,
    owner: release,
    removal: "when the per-change scans cover every check it runs",
    rule: "nothing private is published, over the whole history",
    runs: "no CI job: a person runs pnpm public:check on a mirror clone",
    source: "scripts/quality/public-check/public-check.mjs",
  }),
];

const checkFields = /** @type {const} */ (["ci", "id", "runs", "script"]);
const ruleFields = /** @type {ReadonlyArray<keyof Rule>} */ (
  "id owner removal rule source".split(" ")
);

const manifestFix = "fill it in scripts/quality/arch/architecture-manifest.mjs";

/** @param {Check} check @returns {ReadonlyArray<string>} */
const entryFindings = (check) => [
  ...checkFields
    .filter((field) => check[field].trim() === "")
    .map(
      (field) =>
        `${check.id.trim() || "a check"}: names no ${field}; ${manifestFix}`,
    ),
  ...(check.rules.length === 0
    ? [`${check.id}: guards no rule; ${manifestFix}`]
    : []),
  ...(check.command.length === 0 ||
  check.command.some((part) => part.trim() === "")
    ? [`${check.id}: has an empty command; ${manifestFix}`]
    : []),
  ...check.rules.flatMap((entry) =>
    ruleFields
      .filter((field) => entry[field].trim() === "")
      .map(
        (field) =>
          `${check.id}/${entry.id || "a rule"}: names no ${field}; ${manifestFix}`,
      ),
  ),
];

/**
 * Findings for manifest entries that leave a field empty, guard no rule or
 * reuse an id. Every rule names its owner and the condition that removes it.
 * @param {ReadonlyArray<Check>} list
 * @returns {ReadonlyArray<string>}
 */
export const manifestFindings = (list) => {
  const ids = list.flatMap(({ id, rules }) => [
    id.trim(),
    ...rules.map((entry) => `${id.trim()}/${entry.id.trim()}`),
  ]);
  return [
    ...list.flatMap((check) => entryFindings(check)),
    ...ids
      .filter((id, index) => ids.indexOf(id) !== index)
      .map((id) => `${id}: the id is used twice; rename one`),
  ];
};

/** @param {Check} check @returns {string} */
const describe = ({ command, id, local, rules, runs, skip }) =>
  [
    `${id}: node ${command.join(" ")}${local ? "" : ` (skipped by check:architecture: ${skip ?? "needs private input"})`}`,
    `  runs: ${runs}`,
    ...rules.flatMap(({ id: rule, owner, removal, rule: text, source }) => [
      `  - ${rule}: ${text}`,
      `    source: ${source}`,
      `    owner: ${owner}`,
      `    removal: ${removal}`,
    ]),
  ].join("\n");

/** @param {ReadonlyArray<Check>} list @returns {string} */
export const listChecks = (list) => list.map(describe).join("\n");

/**
 * @typedef {Readonly<{
 *   base: string;
 *   exists: (path: string) => boolean;
 *   list: ReadonlyArray<Check>;
 *   run: (arguments_: ReadonlyArray<string>) => number;
 * }>} Context
 * @typedef {Readonly<{ check: Check; detail: string; outcome: Outcome }>} Result
 */

/**
 * The result of one check: missing files fail before anything runs.
 * @param {Check} check @param {Context} context
 * @returns {Result}
 */
const resultFor = (check, { base, exists, run }) => {
  const missing = [
    ...new Set([check.script, ...check.rules.map(({ source }) => source)]),
  ].filter((path) => !exists(path));
  if (missing.length > 0)
    return {
      check,
      detail: `${missing.join(", ")} is missing; restore the check or remove its entry from scripts/quality/arch/architecture-manifest.mjs`,
      outcome: "missing",
    };
  if (!check.local)
    return {
      check,
      detail: check.skip === undefined ? check.runs : `not run: ${check.skip}`,
      outcome: "skipped",
    };
  const arguments_ = check.command.map((part) =>
    part === "{base}" ? base : part,
  );
  const status = run(arguments_);
  return status === 0
    ? { check, detail: "", outcome: "passed" }
    : {
        check,
        detail: `node ${arguments_.join(" ")} exited ${String(status)}; run it alone for its findings`,
        outcome: "failed",
      };
};

/**
 * Runs each local check once. `ok` holds when every entry names its fields,
 * no check failed and no named file is missing; skipped checks do not count
 * as passed.
 * @param {Context} context
 * @returns {Readonly<{ findings: ReadonlyArray<string>; ok: boolean; results: ReadonlyArray<Result> }>}
 */
export const checkArchitecture = (context) => {
  const findings = manifestFindings(context.list);
  const results = context.list.map((check) => resultFor(check, context));
  return {
    findings,
    ok:
      findings.length === 0 &&
      results.every(
        ({ outcome }) => outcome === "passed" || outcome === "skipped",
      ),
    results,
  };
};

/**
 * @param {ReadonlyArray<Result>} results
 * @param {ReadonlyArray<string>} [findings] manifest findings
 * @returns {ReadonlyArray<string>}
 */
export const reportLines = (results, findings = []) => {
  /** @param {Outcome} outcome */
  const ids = (outcome) =>
    results
      .filter((result) => result.outcome === outcome)
      .map(({ check }) => check.id);
  const passed = ids("passed");
  const skipped = ids("skipped");
  const failed = [...ids("failed"), ...ids("missing")];
  return [
    ...findings.map((finding) => `FAIL manifest: ${finding}`),
    ...results.map(({ check, detail, outcome }) =>
      outcome === "passed"
        ? `pass ${check.id}`
        : `${outcome === "skipped" ? "SKIP" : "FAIL"} ${check.id}: ${detail}`,
    ),
    `check:architecture: ${String(passed.length)} of ${String(results.length - skipped.length)} local checks passed${failed.length > 0 ? `; failed: ${failed.join(", ")}` : ""}${findings.length > 0 ? `; the manifest has ${String(findings.length)} incomplete entries` : ""}.`,
    skipped.length > 0
      ? `Not run, and not passes: ${skipped.join(", ")}. Exit 0 covers the local checks only.`
      : "Every listed check ran.",
  ];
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
    console.info(listChecks(checks));
  } else {
    const { findings, ok, results } = checkArchitecture({
      base: values.base,
      exists: (path) => existsSync(join(repositoryRoot, path)),
      list: checks,
      run: runNode,
    });
    reportLines(results, findings).forEach((line) => {
      console.info(line);
    });
    if (!ok) process.exitCode = 1;
  }
}
