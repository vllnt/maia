import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import { planGate } from "./check-changed.mjs";

/**
 * The guardrail map (docs/contributing/development.mdx#guardrail-map): CI is
 * the one gate a change must pass to merge, so every check a Git hook or the
 * local gate runs has a CI job that runs it again. A check added to a hook
 * without its CI copy fails here, and so does a weaker dependency-age rule.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
/** @param {string} path */
const read = (path) => readFileSync(`${root}/${path}`, "utf8");

const { scripts } = /** @type {{ scripts: Record<string, string> }} */ (
  JSON.parse(read("package.json"))
);

/**
 * A root script with every `pnpm <script>` it names replaced by that script.
 * @param {string} name
 * @returns {string}
 */
const expand = (name) =>
  (scripts[name] ?? "").replaceAll(
    /pnpm ([\w:-]+)/gu,
    (call, /** @type {string} */ script) =>
      script in scripts ? expand(script) : call,
  );

/** @typedef {{ run?: string; strategy?: unknown }} Step */
const { jobs } =
  /** @type {{ jobs: Record<string, { steps: ReadonlyArray<Step>; strategy?: unknown }> }} */ (
    parse(read(".github/workflows/ci.yml"))
  );

/** Everything a CI job runs: its steps, its matrix commands and the root scripts they call. @param {string} job */
const runs = (job) =>
  [
    ...(jobs[job]?.steps ?? []).map(({ run = "" }) => run),
    JSON.stringify(jobs[job]?.strategy ?? ""),
  ]
    .join("\n")
    .replaceAll(/pnpm ([\w:-]+)/gu, (call, /** @type {string} */ script) =>
      script in scripts ? expand(script) : call,
    );

/** What CI runs for a tool the gate calls directly, and in which job. */
const toolEvidence = new Map([
  ["eslint", ["quality", "eslint scripts --max-warnings 0"]],
  ["pnpm format:check", ["quality", "prettier --check"]],
  ["pnpm test:tooling", ["test", "scripts/**/*.test.mjs"]],
  ["prettier", ["quality", "prettier --check"]],
  ["tsc", ["quality", "tsc --project scripts/tsconfig.json --noEmit"]],
  ["turbo", ["quality", "turbo run lint typecheck build"]],
]);

/**
 * The CI job and the text that prove CI runs a gate step.
 * @param {import("./check-changed.mjs").GateStep} step
 * @returns {readonly [job: string, text: string]}
 */
const evidence = ({ arguments: arguments_, command, name }) => {
  if (command === process.execPath) {
    const script = `scripts/quality/${basename(arguments_[0] ?? "")}`;
    return [name === "growth budget" ? "growth" : "quality", script];
  }
  const tool =
    command === "pnpm" ? `pnpm ${arguments_[0] ?? ""}` : basename(command);
  const found = toolEvidence.get(tool);
  assert.ok(found, `"${name}" runs ${tool}: name the CI job that runs it too`);
  return [found[0] ?? "", found[1] ?? ""];
};

/** @param {boolean} quick */
const steps = (quick) =>
  planGate({
    base: "origin/main",
    changedPaths: ["README.md", "eslint.config.mjs", "turbo.json"],
    environment: {},
    quick,
    root,
    scope: { kind: "all", reason: "turbo.json" },
  });

void test("CI runs every check the pre-push hook runs", () => {
  const quick = steps(true);
  assert.ok(quick.length >= 10, "the quick checks for a root change");
  quick.forEach((step) => {
    const [job, text] = evidence(step);
    assert.ok(
      runs(job).includes(text),
      `"${step.name}" runs before a push, and the CI ${job} job must run ${text}`,
    );
  });
});

void test("CI runs every check the local gate runs", () => {
  steps(false).forEach((step) => {
    const [job, text] = evidence(step);
    assert.ok(
      runs(job).includes(text),
      `"${step.name}" runs in the local gate, and the CI ${job} job must run ${text}`,
    );
  });
  // The gate's package step also tests; CI tests in its own jobs.
  assert.match(runs("test"), /turbo run test/u);
  assert.match(runs("test-node"), /--include @maiaos\/node turbo run test/u);
});

void test("CI runs the checks that only the pre-commit and commit-msg hooks ran", () => {
  assert.match(read("scripts/hooks/pre-commit.mjs"), /checkStagedGuard/u);
  assert.match(read("scripts/quality/change-guard.mjs"), /checkStagedGuard/u);
  assert.match(read("scripts/quality/change-guard.mjs"), /checkCommitMessage/u);
  assert.match(runs("growth"), /change-guard\.mjs content --base/u);
  assert.match(runs("growth"), /change-guard\.mjs subject/u);
});

void test("the guardrail map in the development guide names every check of the hooks", () => {
  const guide = read("docs/contributing/development.mdx");
  const start = guide.indexOf("### Guardrail map");
  assert.notEqual(start, -1, "the development guide has a guardrail map");
  const map = guide.slice(start, guide.indexOf("\n## ", start)).toLowerCase();
  steps(true).forEach(({ name }) => {
    const label = name.replace(/ \(.*\)$/u, "");
    assert.ok(map.includes(label), `the guardrail map lacks "${label}"`);
  });
});

void test("a new dependency version waits 7 days, and only the approved packages skip the wait", () => {
  const workspace =
    /** @type {{ minimumReleaseAge: number; minimumReleaseAgeExclude: ReadonlyArray<string> }} */ (
      parse(read("pnpm-workspace.yaml"))
    );
  assert.equal(workspace.minimumReleaseAge, 7 * 24 * 60, "minutes");
  // Each entry carries a dated operator approval next to it in the file.
  assert.deepEqual(workspace.minimumReleaseAgeExclude, [
    "@anthropic-ai/claude-agent-sdk",
    "@anthropic-ai/claude-agent-sdk-*",
    "effect",
    "@effect/*",
    "@vllnt/*",
    "@earendil-works/pi-*",
  ]);
});
