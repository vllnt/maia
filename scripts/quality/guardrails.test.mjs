import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { basename, relative, sep } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import { planGate } from "./check-changed.mjs";
import { toolsPath } from "./native-gate.mjs";
import { relatedTests } from "./related-tests.mjs";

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

/**
 * What CI runs for a tool the gate calls directly, and in which jobs: the
 * package tasks the gate runs in one Turborepo call run in two CI jobs.
 * @type {ReadonlyMap<string, ReadonlyArray<readonly [job: string, text: string]>>}
 */
const toolEvidence = new Map([
  ["eslint", [["static", "eslint scripts --max-warnings 0"]]],
  ["pnpm format:check", [["static", "prettier --check"]]],
  ["pnpm test:tooling", [["test", "scripts/**/*.test.mjs"]]],
  ["prettier", [["static", "prettier --check"]]],
  ["tsc", [["static", "tsc --project scripts/tsconfig.json --noEmit"]]],
  [
    "turbo",
    [
      ["lint", "turbo run lint"],
      ["quality", "turbo run typecheck build"],
    ],
  ],
]);

/** The related tests run a part of the tests; CI runs them all. */
const relatedTestEvidence = /** @type {const} */ ([
  ["test", "scripts/**/*.test.mjs"],
  ["test", "turbo run test"],
  ["test-node", "turbo run test --only --filter=@maiaos/node"],
]);

/**
 * The CI jobs and the text that prove CI runs a gate step.
 * @param {import("./check-changed.mjs").GateStep} step
 * @returns {ReadonlyArray<readonly [job: string, text: string]>}
 */
const evidence = ({ arguments: arguments_, command, name }) => {
  if (command === process.execPath) {
    if (name === "related tests") return relatedTestEvidence;
    if (name === "exact metrics") {
      return [["metrics", "scripts/metrics/compare/compare.mjs"]];
    }
    const script = relative(root, arguments_[0] ?? root).replaceAll(sep, "/");
    assert.ok(script, `"${name}" must name a script`);
    const budget = name === "size gate" || name === "growth budget";
    return [[budget ? "growth" : "static", script]];
  }
  const tool =
    command === "pnpm" ? `pnpm ${arguments_[0] ?? ""}` : basename(command);
  const found = toolEvidence.get(tool);
  assert.ok(found, `"${name}" runs ${tool}: name the CI job that runs it too`);
  return found;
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

void test("the quick checks can run the size guardrail from source", () => {
  const [guardrail] = relatedTests({
    changedPaths: ["scripts/quality/guardrails.test.mjs"],
    read,
    trackedPaths: [
      "scripts/quality/check-changed.mjs",
      "scripts/quality/gate-stamp.mjs",
      "scripts/quality/related-tests.mjs",
    ],
  });
  assert.equal(guardrail?.builtCode, false);
});

void test("CI runs every check the pre-push hook runs", () => {
  const quick = steps(true);
  assert.ok(quick.length >= 10, "the quick checks for a root change");
  quick.forEach((step) => {
    evidence(step).forEach(([job, text]) => {
      assert.ok(
        runs(job).includes(text),
        `"${step.name}" runs before a push, and the CI ${job} job must run ${text}`,
      );
    });
  });
});

void test("CI runs every check the local gate runs", () => {
  steps(false).forEach((step) => {
    evidence(step).forEach(([job, text]) => {
      assert.ok(
        runs(job).includes(text),
        `"${step.name}" runs in the local gate, and the CI ${job} job must run ${text}`,
      );
    });
  });
  // The exact metrics judge what CI's Metrics job does, with its required size.
  const metrics = steps(false).find(({ name }) => name === "exact metrics");
  assert.ok(metrics, "the local gate runs the exact metrics");
  assert.match(runs("metrics"), /--suite size,health,startup /u);
  const required =
    metrics.arguments[metrics.arguments.indexOf("--require") + 1];
  assert.ok(
    runs("metrics").includes(`SIZE_METRICS='${required ?? ""}'`),
    "the gate requires the size metrics CI's Metrics job requires",
  );
  // The gate's package step also tests; CI tests in its own jobs.
  assert.match(runs("test"), /turbo run test/u);
  assert.match(
    runs("test-node"),
    /turbo run test --only --filter=@maiaos\/node/u,
  );
});

void test("CI runs the checks that only the pre-commit and commit-msg hooks ran", () => {
  assert.match(read("scripts/hooks/pre-commit.mjs"), /checkStagedGuard/u);
  assert.match(read("scripts/quality/change-guard.mjs"), /checkStagedGuard/u);
  assert.match(read("scripts/quality/change-guard.mjs"), /checkCommitMessage/u);
  assert.match(runs("growth"), /change-guard\.mjs content --base/u);
  assert.match(runs("growth"), /change-guard\.mjs subject/u);
  assert.match(runs("growth"), /change-guard\.mjs identity --base/u);
});

/** The secret scan job of ci.yml, which the CI result job waits on. */
const secretScan =
  /** @type {{ env: Record<string, string>; steps: ReadonlyArray<Step> } | undefined} */ (
    jobs["secret-scan"]
  );

void test("the secret scan job runs the scanner the pre-commit hook runs, pinned and redacted", () => {
  assert.match(read("scripts/hooks/pre-commit.mjs"), /checkStagedSecrets/u);
  const hook = read("scripts/hooks/secret-scan.mjs");
  const version = /secretScannerVersion = "([\d.]+)"/u.exec(hook)?.[1] ?? "";
  assert.notEqual(version, "");
  const job = secretScan;
  assert.equal(job?.env.SCANNER_VERSION, version);
  assert.match(job?.env.SCANNER_ARCHIVE_SHA256 ?? "", /^[0-9a-f]{64}$/u);
  const scripts_ = (job?.steps ?? []).map(({ run = "" }) => run);
  assert.ok(
    scripts_.some((run) => run.includes("sha256sum --check --strict")),
    "the download is checked against the pinned sha256",
  );
  const scans = scripts_.filter((run) => run.includes('gitleaks" git '));
  assert.equal(scans.length, 3, "a pull request, a push and a merge group");
  scans.forEach((run) => {
    assert.ok(run.includes("--redact"), run);
    assert.ok(run.includes("--config .gitleaks.toml"), run);
    assert.ok(run.includes("--log-opts="), run);
  });
  assert.ok(hook.includes('"--config",\n  ".gitleaks.toml"'), "the hook too");
});

/**
 * Redaction masks a finding's own value and leaves the text around it, so
 * the scanner prints no finding: it writes its report to a file, and the
 * hook's reader prints a file, a line, a rule and a short commit.
 */
void test("the secret scan job prints no finding of its own: the hook's reader reads the report file", () => {
  const lines = (secretScan?.steps ?? []).flatMap(
    (/** @type {Step & { uses?: string }} */ { run = "", uses = "" }) => [
      uses,
      ...run.split("\n"),
    ],
  );
  const scans = lines.filter((line) => line.includes('gitleaks" git '));
  assert.equal(scans.length, 3, "a pull request, a push and a merge group");
  const report = '"$RUNNER_TEMP/secret-scan.json"';
  assert.equal(
    lines.filter((line) => line.includes(`--report-path ${report}`)).length,
    3,
  );
  assert.equal(
    lines.filter((line) =>
      line.includes(
        `node scripts/hooks/secret-scan.mjs --report ${report} --status "$status"`,
      ),
    ).length,
    3,
  );
  lines.forEach((line) => {
    assert.doesNotMatch(line, /--verbose|(?<![\w-])-v(?![\w-])/u, line);
    assert.doesNotMatch(line, /upload-artifact|\b(?:cat|jq)\b/u, line);
  });
});

/**
 * The lines an allowlist entry may hold: a description, the rules it allows
 * and paths that each name one whole file, `^` to `$`. An entry may also
 * name full commit IDs (40 lowercase hex digits) and say `condition = "AND"`,
 * so a path counts in those commits and in no others. An entry with any other line (no
 * rules, a path that matches inside a name, a value pattern, a short commit
 * ID, another condition) fails here.
 */
const allowlistLine =
  /^(?:description = "[^"]+"|condition = "AND"|targetRules = \["[\w-]+"(?:, "[\w-]+")*\]|paths = \[(?:'''\^[^$^']+\$'''\])?|'''\^[^$^']+\$''',|commits = \[(?:"[\da-f]{40}"\])?|"[\da-f]{40}",|\])$/u;

void test("every allowlist entry of the secret scan names its rules and whole paths", () => {
  const [head = "", ...entries] =
    read(".gitleaks.toml").split(/^\[\[allowlists\]\]$/mu);
  assert.doesNotMatch(head, /^\[allowlist\]/mu, "no entry for every rule");
  assert.ok(entries.length > 0);
  entries.forEach((entry) => {
    const lines = entry
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    lines.forEach((line) => {
      assert.match(line, allowlistLine, line);
    });
    assert.ok(
      lines.some((line) => line.startsWith("targetRules = ")),
      entry,
    );
    assert.ok(
      lines.some((line) => line.includes("'''^")),
      entry,
    );
    // Without AND, a commit list allows every file of those commits.
    assert.ok(
      !lines.some((line) => line.startsWith("commits = ")) ||
        lines.includes('condition = "AND"'),
      "an entry with commits says condition = AND",
    );
  });
});

void test("the allowlist's shape rejects an entry without rules, a loose path and a value pattern", () => {
  [
    String.raw`paths = ['''scripts/.*\.test\.mjs''']`,
    String.raw`'''^scripts/dev/lab/ssh\.test\.mjs''',`,
    String.raw`'''scripts/dev/lab/ssh\.test\.mjs$''',`,
    `regexes = ['''made-up''']`,
    `commits = ["0123456"]`,
    `commits = ["${"0123456789abcdef".repeat(2)}0123456"]`,
    `commits = ["${"0123456789abcdef".repeat(2)}012345678"]`,
    `"${"0123456789ABCDEF".repeat(2)}01234567",`,
    '"0123456",',
    'condition = "OR"',
    'condition = "and"',
    "condition = AND",
    "targetRules = []",
  ].forEach((line) => {
    assert.doesNotMatch(line, allowlistLine, line);
  });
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

void test("the owners file names an owner for each path that gates or ships a change, and each path exists", () => {
  const owned = read(".github/CODEOWNERS")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(" "));
  owned.forEach(([path = "", ...owners]) => {
    assert.ok(existsSync(`${root}${path}`), path);
    assert.ok(
      owners.length > 0 && owners.every((owner) => /^@\w/u.test(owner)),
    );
  });
  assert.deepEqual(
    owned.map(([path]) => path),
    [
      "/.githooks/",
      "/.github/",
      "/.gitleaks.toml",
      "/scripts/release/",
      "/scripts/hooks/",
      "/scripts/quality/",
      "/scripts/eslint/",
      "/pnpm-workspace.yaml",
      "/scripts/quality/native/",
      "/services/host-prototype/pnpm-workspace.yaml",
      "/services/model-proxy-prototype/pnpm-workspace.yaml",
      "/.github/SECURITY.md",
      "/packages/protocol/",
    ],
  );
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
    "scriptc",
    "@scriptc/*",
    "@vllnt/*",
    "@earendil-works/pi-*",
  ]);
});

void test("the native compiler's install root keeps the same policy: 7 days, only scriptc skips the wait, only scriptc builds", () => {
  const workspace =
    /** @type {{ allowBuilds: unknown; minimumReleaseAge: number; minimumReleaseAgeExclude: ReadonlyArray<string> }} */ (
      parse(read(`${toolsPath}/pnpm-workspace.yaml`))
    );
  assert.equal(workspace.minimumReleaseAge, 7 * 24 * 60, "minutes");
  // Approved by the operator on 11 Dec 2026, next to the entry in the file.
  assert.deepEqual(workspace.minimumReleaseAgeExclude, [
    "scriptc",
    "@scriptc/*",
  ]);
  assert.deepEqual(workspace.allowBuilds, { scriptc: true });
});

void test("Dependabot and the owners file watch the native compiler's install root where the native gate installs it", () => {
  assert.ok(existsSync(`${root}/${toolsPath}/pnpm-lock.yaml`), toolsPath);
  const { updates } =
    /** @type {{ updates: ReadonlyArray<{ directory?: string; "package-ecosystem": string }> }} */ (
      parse(read(".github/dependabot.yml"))
    );
  assert.ok(
    updates.some(
      (update) =>
        update["package-ecosystem"] === "npm" &&
        update.directory === `/${toolsPath}`,
    ),
    `Dependabot updates /${toolsPath}`,
  );
  assert.ok(
    read(".github/CODEOWNERS")
      .split("\n")
      .some((line) => line.startsWith(`/${toolsPath}/ `)),
    `a code owner reviews /${toolsPath}/`,
  );
});
