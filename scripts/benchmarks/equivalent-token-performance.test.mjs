import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setImmediate } from "node:timers";
import { fileURLToPath, URL } from "node:url";

import { repositoryRoot } from "../dev/environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import {
  approximateTokens,
  assertSafeOutputPath,
  BENCHMARK_VERSION,
  classifyIdentityCompleteness,
  classifyNamedSurface,
  collectSourceIdentity,
  compactStableJson,
  createDryRunPlan,
  createExecuteUnsupportedResult,
  decodeDryRunPlan,
  decodeEquivalenceCatalog,
  decodeExecuteReport,
  evaluateByteGate,
  extractLayerB,
  FIXTURE_SCHEMA_VERSION,
  loadEquivalenceCases,
  normalizeLayerAPrime,
  parseEquivalentTokenArguments,
  parseEquivalentTokenFixture,
  parseJsonEncoding,
  parseReferenceClass,
  QUALIFICATION_RUNS,
  REQUIRED_NODE_VERSION,
  REQUIRED_ORCA_APP_VERSION,
  runEquivalentTokenCli,
  runEquivalentTokenExecute,
  SCHEMA_VERSION,
  stripDocumentedVolatiles,
  summarizeNumericSamples,
  summarizeQualificationSamples,
} from "./equivalent-token-performance.mjs";

const runnerPath = fileURLToPath(
  new URL("equivalent-token-performance.mjs", import.meta.url),
);
const catalog = loadEquivalenceCases();
const equivalentIds = ["E1", "E2", "E3"];
const nearMissIds = [
  "N1",
  "N2",
  "N3",
  "N4",
  "N5",
  "N6",
  "N7",
  "N8",
  "N9",
  "N10",
  "N11",
  "N12",
  "N13",
];
const unavailable = { reason: "test", status: "unavailable" };
const fixtureIdentity = {
  completeness: "diagnostic",
  fixture: unavailable,
  host: {
    arch: "arm64",
    cpuCount: 12,
    cpuModel: "Apple M4 Pro",
    loadAverage: { fifteen: 1, five: 1, one: 1, status: "observed" },
    memoryBytes: 16 * 1024 * 1024 * 1024,
    osRelease: "27.0.0",
    platform: "darwin",
    referenceClass: "local-unqualified",
  },
  maia: {
    cli: unavailable,
    node: unavailable,
    nodeExecutableSha256: "a".repeat(64),
    nodeRuntime: REQUIRED_NODE_VERSION,
    source: {
      digest: "abc",
      kind: "working-tree",
      revision: "abc",
    },
  },
  orca: {
    appVersion: unavailable,
    cli: unavailable,
  },
};
const thirtyAscending = Array.from(
  { length: QUALIFICATION_RUNS },
  (_value, index) => index + 1,
);
/** @param {number} value @returns {number[]} */
const thirtyCopies = (value) =>
  Array.from({ length: QUALIFICATION_RUNS }, () => value);

/**
 * @param {unknown} value
 * @returns {{
 *   cases?: {
 *     id: string;
 *     maiaWorkflowMs?: number[];
 *     meets25PercentBytes?: boolean;
 *     orcaWorkflowMs?: number[];
 *     reason?: string;
 *     samples?: { side: string }[];
 *   }[];
 *   reason?: string;
 *   verdict?: Record<string, string>;
 *   winClaim: boolean;
 * }}
 */
const executeDocument = (value) => {
  if (value === undefined || typeof value !== "object") {
    throw new Error("missing execute document");
  }
  return /** @type {{ cases?: { id: string; maiaWorkflowMs?: number[]; meets25PercentBytes?: boolean; orcaWorkflowMs?: number[]; reason?: string; samples?: { side: string }[] }[]; reason?: string; verdict?: Record<string, string>; winClaim: boolean }} */ (
    value
  );
};

/** @param {readonly string[]} argumentList */
const runCli = (argumentList) =>
  spawnSync(process.execPath, [runnerPath, ...argumentList], {
    cwd: repositoryRoot,
    encoding: "utf8",
    timeout: 20_000,
  });

const dryPlan = () => createDryRunPlan({ identity: fixtureIdentity });

void test("loads E1 E2 E3 as equivalent 25-percent pairs", () => {
  assert.deepEqual(
    catalog.pairs
      .filter((entry) => entry.equivalence === "equivalent")
      .map((entry) => entry.id),
    equivalentIds,
  );
  assert.ok(
    equivalentIds.every(
      (id) => classifyNamedSurface(catalog, id).eligible25Percent,
    ),
  );
});

void test("loads N1 through N15 as ineligible near-miss or forbidden pairs", () => {
  const ids = catalog.pairs
    .filter((entry) => entry.equivalence !== "equivalent")
    .map((entry) => entry.id);
  assert.deepEqual(
    ids.toSorted((left, right) => left.localeCompare(right)),
    [
      "N1",
      "N10",
      "N11",
      "N12",
      "N13",
      "N14",
      "N15",
      "N2",
      "N3",
      "N4",
      "N5",
      "N6",
      "N7",
      "N8",
      "N9",
    ],
  );
  assert.ok(
    ids.every((id) => !classifyNamedSurface(catalog, id).eligible25Percent),
  );
});

void test("keeps the near-miss identifier set stable", () => {
  assert.deepEqual(
    catalog.pairs
      .filter((entry) => entry.equivalence === "near_miss")
      .map((entry) => entry.id),
    nearMissIds,
  );
});

void test("fails closed on an unknown surface", () => {
  assert.throws(
    () => classifyNamedSurface(catalog, "E99"),
    /unknown equivalent-token surface e99 failed closed/iu,
  );
});

void test("classifies out-of-slice surfaces as forbidden or maia-only", () => {
  assert.equal(
    classifyNamedSurface(catalog, "session.start").equivalence,
    "forbidden",
  );
  assert.equal(
    classifyNamedSurface(catalog, "run.list").equivalence,
    "forbidden",
  );
  assert.equal(
    classifyNamedSurface(catalog, "context.show").equivalence,
    "forbidden",
  );
  assert.equal(
    classifyNamedSurface(catalog, "maia.runtime.list").equivalence,
    "maia_only",
  );
});

void test("marks C0 as a forbidden baseline and C1-C3 as equivalent", () => {
  assert.equal(classifyNamedSurface(catalog, "C0").equivalence, "forbidden");
  assert.equal(classifyNamedSurface(catalog, "C0").eligible25Percent, false);
  assert.equal(classifyNamedSurface(catalog, "C1").equivalence, "equivalent");
  assert.equal(classifyNamedSurface(catalog, "C2").equivalence, "equivalent");
  assert.equal(classifyNamedSurface(catalog, "C3").equivalence, "equivalent");
});

void test("uses the startup-budget percentile contract on 30 samples", () => {
  const summary = summarizeQualificationSamples(thirtyAscending);
  assert.equal(summary.p50, thirtyAscending[14]);
  assert.equal(summary.p95, thirtyAscending[28]);
  assert.equal(summary.max, thirtyAscending[29]);
});

void test("fails closed on missing negative or non-finite samples", () => {
  assert.throws(() => summarizeQualificationSamples(thirtyAscending.slice(1)));
  assert.throws(() => summarizeNumericSamples([1, -1, 2]));
  assert.throws(() => summarizeNumericSamples([1, Number.NaN]));
  assert.throws(() => summarizeNumericSamples([]));
});

void test("uses ceil bytes over four as the token proxy", () => {
  assert.equal(approximateTokens(0), 0);
  assert.equal(approximateTokens(1), 1);
  assert.equal(approximateTokens(4), 1);
  assert.equal(approximateTokens(5), 2);
  assert.throws(() => approximateTokens(1.5));
});

void test("strips only documented Orca volatiles from Layer A prime", () => {
  const stripped = stripDocumentedVolatiles("orca", {
    _meta: { keep: true, runtimeId: "rt-1" },
    capabilities: ["window"],
    id: "request-uuid",
    objective: "do work",
  });
  assert.deepEqual(stripped, {
    _meta: { keep: true },
    capabilities: ["window"],
    objective: "do work",
  });
});

void test("does not strip Maia processResources or Orca icons", () => {
  const maia = {
    processResources: { nextStep: "retry" },
    result: { ok: true },
  };
  assert.deepEqual(stripDocumentedVolatiles("maia", maia), maia);
  assert.equal(
    JSON.stringify(
      stripDocumentedVolatiles("orca", { icon: "repo.png", id: "x" }),
    ).includes("icon"),
    true,
  );
});

void test("classifies non-JSON Orca help as text encoding", () => {
  assert.equal(parseJsonEncoding("Usage: orca <command>").encoding, "text");
  assert.equal(
    normalizeLayerAPrime("orca", "Usage: orca <command>").encoding,
    "text",
  );
});

void test("compacts JSON with sorted keys for Layer A prime", () => {
  const normalized = normalizeLayerAPrime(
    "maia",
    '{\n  "zeta": 1,\n  "alpha": 2\n}',
  );
  assert.equal(normalized.encoding, "json");
  assert.equal(normalized.prettyPrinted, true);
  assert.equal(
    compactStableJson({ alpha: 2, zeta: 1 }),
    '{"alpha":2,"zeta":1}',
  );
  assert.equal(compactStableJson(JSON.parse('{"a":1,"Z":2}')), '{"Z":2,"a":1}');
});

void test("extracts E1 Layer B success and error cores", () => {
  assert.equal(
    extractLayerB("E1", "maia", {
      ok: true,
      result: {
        lifecycle: "ready",
        processResources: { nextStep: "none" },
        profile: { name: "desktop" },
      },
    }).layerBOk,
    true,
  );
  assert.equal(
    extractLayerB("E1", "maia", {
      error: { code: "node_unavailable", retryable: true },
      ok: false,
    }).layerBOk,
    true,
  );
});

void test("rejects E1 Layer B when required fields are missing", () => {
  assert.equal(
    extractLayerB("E1", "maia", { ok: true, result: { profile: {} } }).layerBOk,
    false,
  );
  assert.equal(
    extractLayerB("E1", "orca", { ok: true, result: { runtime: {} } }).layerBOk,
    false,
  );
});

void test("extracts E2 and E3 decision cores", () => {
  assert.equal(
    extractLayerB("E2", "maia", {
      ok: true,
      result: { items: [{ id: "p1", name: "one" }], nextCursor: undefined },
    }).layerBOk,
    true,
  );
  assert.equal(
    extractLayerB("E3", "orca", {
      result: { canonicalKey: "git", id: "r1", name: "repo", path: "/tmp/x" },
    }).layerBOk,
    true,
  );
  assert.equal(
    extractLayerB("E3", "maia", {
      result: { id: "p1", name: "one", repositories: [{ id: "r1" }] },
    }).layerBOk,
    true,
  );
});

void test("rejects empty E2 items as incomplete Layer B", () => {
  assert.equal(
    extractLayerB("E2", "maia", { ok: true, result: { items: [] } }).layerBOk,
    false,
  );
  assert.equal(
    extractLayerB("E2", "orca", { ok: true, result: { projects: [] } })
      .layerBOk,
    false,
  );
});

void test("rejects empty E3 Maia repositories as incomplete Layer B", () => {
  assert.equal(
    extractLayerB("E3", "maia", {
      result: { id: "p1", name: "one", repositories: [] },
    }).layerBOk,
    false,
  );
});

void test("does not treat a near-miss as a 25-percent pair even when smaller", () => {
  const verdict = evaluateByteGate({
    equivalence: "near_miss",
    layerBOk: true,
    maiaStdoutBytes: thirtyCopies(100),
    orcaStdoutBytes: thirtyCopies(400),
  });
  assert.equal(verdict.eligible, false);
  assert.equal(verdict.meets25PercentBytes, false);
});

void test("evaluates the 25-percent byte math only after Layer B", () => {
  const pass = evaluateByteGate({
    equivalence: "equivalent",
    layerBOk: true,
    maiaStdoutBytes: thirtyCopies(100),
    orcaStdoutBytes: thirtyCopies(200),
  });
  const fail = evaluateByteGate({
    equivalence: "equivalent",
    layerBOk: true,
    maiaStdoutBytes: thirtyCopies(160),
    orcaStdoutBytes: thirtyCopies(200),
  });
  assert.equal(pass.meets25PercentBytes, true);
  assert.equal(fail.meets25PercentBytes, false);
});

void test("refuses a 25-percent pass when Layer B is incomplete", () => {
  const verdict = evaluateByteGate({
    equivalence: "equivalent",
    layerBOk: false,
    maiaStdoutBytes: thirtyCopies(10),
    orcaStdoutBytes: thirtyCopies(400),
  });
  assert.equal(verdict.meets25PercentBytes, false);
  assert.equal(verdict.reason, "layer_b_incomplete");
});

void test("refuses execute 25-percent math unless fixture cardinality is exactly 3", () => {
  const verdict = evaluateByteGate({
    equivalence: "equivalent",
    fixtureCardinalityOk: false,
    layerBOk: true,
    maiaStdoutBytes: thirtyCopies(100),
    orcaStdoutBytes: thirtyCopies(200),
  });
  assert.equal(verdict.meets25PercentBytes, false);
  assert.equal(verdict.reason, "fixture_cardinality_mismatch");
});

void test("rejects excess properties on the catalog and dry-run plan", () => {
  assert.throws(() => decodeEquivalenceCatalog({ ...catalog, extra: true }));
  assert.throws(() => decodeDryRunPlan({ ...dryPlan(), extra: true }));
});

void test("dry-run plan is diagnostic and never claims a win", () => {
  const plan = dryPlan();
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.schemaVersion, SCHEMA_VERSION);
  assert.equal(plan.benchmarkVersion, BENCHMARK_VERSION);
  assert.equal(plan.winClaim, false);
  assert.equal(plan.verdict.overall, "diagnostic");
  assert.ok(plan.cases.every((entry) => !entry.meets25PercentBytes));
});

void test("defaults the CLI to dry-run", () => {
  const parsed = parseEquivalentTokenArguments([]);
  assert.equal(parsed.mode, "dry-run");
  assert.equal(parsed.referenceClass, "local-unqualified");
});

void test("rejects combining dry-run with execute and unknown reference classes", () => {
  assert.throws(() =>
    parseEquivalentTokenArguments(["--dry-run", "--execute"]),
  );
  assert.throws(() => parseReferenceClass("apple-silicon-darwin-arm64/v1"));
  assert.throws(() => parseReferenceClass("darwin-g2-soak"));
});

void test("fails closed when execute has no fixture even on Node 24.19.0", () => {
  const result = createExecuteUnsupportedResult({
    nodeRuntime: REQUIRED_NODE_VERSION,
  });
  assert.equal(result.mode, "execute");
  assert.equal(result.reason, "fixture_required");
  assert.equal("futureWork" in result, false);
  assert.equal(result.winClaim, false);
});

void test("fails closed when execute is asked to run on the wrong Node", () => {
  const result = createExecuteUnsupportedResult({ nodeRuntime: "v22.23.2" });
  assert.equal(result.reason, "node_runtime_unsupported");
  assert.equal(result.requiredNode, REQUIRED_NODE_VERSION);
});

/** @param {string} outputPath */
const refuseOutput = (outputPath) => {
  assert.throws(() => {
    assertSafeOutputPath(outputPath);
  });
};

void test("refuses sealed G2 evidence output paths", () => {
  refuseOutput(
    join(
      repositoryRoot,
      "services/node/dist/evidence/darwin-g2-soak-3600s.json",
    ),
  );
  refuseOutput("/tmp/darwin-g2-not-g2.json");
  assert.doesNotThrow(() => {
    assertSafeOutputPath(
      join(
        repositoryRoot,
        ".artifacts/benchmarks/equivalent-token-performance.json",
      ),
    );
  });
});

void test("refuses case-folded G2 evidence output paths", () => {
  refuseOutput(join(repositoryRoot, "services/node/dist/Evidence/other.json"));
  refuseOutput(join(repositoryRoot, "services/node/DIST/evidence/other.json"));
  refuseOutput(join(repositoryRoot, "services/node/dist/EVIDENCE/other.json"));
  refuseOutput(`${repositoryRoot}/services/node/dist/Evidence/other.json`);
});

void test("refuses a symlink that realpaths into evidence", (context) => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-equivalent-token-fence-"));
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const evidenceRoot = join(sandbox, "evidence-stand-in");
  mkdirSync(evidenceRoot);
  const target = join(evidenceRoot, "other.json");
  writeFileSync(target, "{}\n");
  const artifacts = join(sandbox, ".artifacts", "benchmarks");
  mkdirSync(artifacts, { recursive: true });
  const link = join(artifacts, "escape.json");
  symlinkSync(target, link);
  assert.throws(() => {
    assertSafeOutputPath(link, { evidenceRoot, root: sandbox });
  });
});

void test("records dirty trees as local-unqualified working-tree identity", () => {
  assert.equal(classifyIdentityCompleteness(fixtureIdentity), "diagnostic");
  assert.equal(fixtureIdentity.maia.source.kind, "working-tree");
});

/** @param {string} root */
const initializeIsolatedRepository = (root) => {
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: root,
  });
  writeFileSync(join(root, "README.md"), "fixture\n");
  runIsolatedGit({ arguments: ["add", "README.md"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture"],
    cwd: root,
  });
};

void test("hashes an isolated dirty repository without mutating refs", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeIsolatedRepository(root);
  const headBefore = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).trim();
  const referencesBefore = runIsolatedGit({
    arguments: ["show-ref", "--head"],
    cwd: root,
  });
  writeFileSync(join(root, "dirty.txt"), "changed\n");
  const identity = collectSourceIdentity(root);
  const headAfter = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  }).trim();
  const referencesAfter = runIsolatedGit({
    arguments: ["show-ref", "--head"],
    cwd: root,
  });
  assert.equal(identity.kind, "working-tree");
  assert.notEqual(identity.digest, identity.revision);
  assert.equal(identity.revision, headBefore);
  assert.equal(headAfter, headBefore);
  assert.equal(referencesAfter, referencesBefore);
});

void test("untracked directory child content changes the dirty-tree digest", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-untracked-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeIsolatedRepository(root);
  const readme = join(root, "fixtures", "equivalent-inventory", "README.md");
  mkdirSync(join(root, "fixtures", "equivalent-inventory"), {
    recursive: true,
  });
  writeFileSync(readme, "v1\n");
  const first = collectSourceIdentity(root);
  writeFileSync(readme, "v2-changed-content\n");
  const second = collectSourceIdentity(root);
  assert.equal(first.kind, "working-tree");
  assert.equal(second.kind, "working-tree");
  assert.notEqual(second.digest, first.digest);
});

void test("untracked path with a space hashes file bytes", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-space-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeIsolatedRepository(root);
  const spaced = join(root, "file with space.txt");
  writeFileSync(spaced, "v1\n");
  const first = collectSourceIdentity(root);
  writeFileSync(spaced, "v2-changed\n");
  const second = collectSourceIdentity(root);
  assert.equal(first.kind, "working-tree");
  assert.notEqual(second.digest, first.digest);
});

void test("does not follow dirty-tree symlinks and records deleted paths", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-guards-"));
  const outside = mkdtempSync(join(tmpdir(), "maia-equivalent-token-outside-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
    rmSync(outside, { force: true, recursive: true });
  });
  initializeIsolatedRepository(root);
  writeFileSync(join(root, "tracked.txt"), "keep\n");
  runIsolatedGit({ arguments: ["add", "tracked.txt"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "tracked"],
    cwd: root,
  });
  rmSync(join(root, "tracked.txt"));
  const secret = join(outside, "secret.txt");
  writeFileSync(secret, "v1\n");
  symlinkSync(secret, join(root, "link.txt"));
  const first = collectSourceIdentity(root);
  writeFileSync(secret, "v2-changed\n");
  const second = collectSourceIdentity(root);
  writeFileSync(join(root, "tracked.txt"), "keep\n");
  const restored = collectSourceIdentity(root);
  assert.equal(first.kind, "working-tree");
  assert.equal(second.digest, first.digest);
  assert.notEqual(restored.digest, first.digest);
});

void test("the CLI dry-run prints a classified plan and does not spawn Maia", () => {
  const result = runCli(["--dry-run"]);
  /** @type {{ cases: { length: number }; mode: string; winClaim: boolean }} */
  const plan = JSON.parse(result.stdout);
  assert.equal(result.status, 0);
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.winClaim, false);
  assert.equal(plan.cases.length, 5);
});

void test("the CLI execute path fails closed without a 30-sample loop", () => {
  const started = Date.now();
  const result = runCli(["--execute"]);
  /** @type {{ mode: string; reason: string; winClaim: boolean }} */
  const body = JSON.parse(result.stdout);
  assert.notEqual(result.status, 0);
  assert.equal(body.mode, "execute");
  assert.equal(body.reason, "fixture_required");
  assert.equal(body.winClaim, false);
  assert.equal("samples" in body, false);
  assert.ok(Date.now() - started < 5000);
});

void test("in-process execute does not write samples or claim a win", async () => {
  const result = executeDocument(
    await runEquivalentTokenCli(["--execute"], {
      identity: fixtureIdentity,
      nodeRuntime: REQUIRED_NODE_VERSION,
    }),
  );
  assert.equal(result.winClaim, false);
  assert.equal("samples" in result, false);
});

void test("dry-run C0 keeps agent-context as a non-compared reference", () => {
  const baseline = dryPlan().cases.find((entry) => entry.id === "C0");
  assert.deepEqual(baseline?.nonComparedReferences, ["orca.agent-context"]);
  assert.equal(baseline?.eligible25Percent, false);
});

const fixtureProjects = [
  {
    maiaProjectId: "prj_alpha",
    name: "alpha",
    orcaProjectId: "orca_alpha",
    orcaRepoId: "repo_alpha",
  },
  {
    maiaProjectId: "prj_beta",
    name: "beta",
    orcaProjectId: "orca_beta",
    orcaRepoId: "repo_beta",
  },
  {
    maiaProjectId: "prj_gamma",
    name: "gamma",
    orcaProjectId: "orca_gamma",
    orcaRepoId: "repo_gamma",
  },
];

const maiaStatusJson = JSON.stringify({
  ok: true,
  result: {
    lifecycle: "ready",
    processResources: { nextStep: "none" },
    profile: { name: "desktop" },
  },
});
const orcaStatusJson = JSON.stringify({
  ok: true,
  result: {
    runtime: {
      appVersion: REQUIRED_ORCA_APP_VERSION,
      reachable: true,
      state: "ready",
    },
  },
});
const maiaListJson = JSON.stringify({
  ok: true,
  result: {
    items: fixtureProjects.map((project) => ({
      id: project.maiaProjectId,
      name: project.name,
    })),
  },
});
const orcaListPaddedJson = JSON.stringify({
  ok: true,
  padding: "x".repeat(400),
  result: {
    projects: fixtureProjects.map((project) => ({
      displayName: project.name,
      id: project.orcaProjectId,
    })),
  },
});
const maiaShowJson = JSON.stringify({
  ok: true,
  result: {
    id: "prj_alpha",
    name: "alpha",
    repositories: [{ id: "repo_alpha" }],
  },
});
const orcaShowJson = JSON.stringify({
  canonicalKey: "git",
  id: "repo_alpha",
  name: "alpha",
  padding: "y".repeat(400),
  path: "/tmp/maia-equivalent-inventory-3/alpha",
});
const emptyMaiaListJson = JSON.stringify({
  ok: true,
  result: { items: [] },
});
const emptyOrcaListJson = JSON.stringify({
  ok: true,
  result: { projects: [] },
});

/** @param {string} root @param {Record<string, unknown>} [overrides] */
const writeFixtureManifest = (root, overrides = {}) => {
  const projects = fixtureProjects.map((project) => {
    const gitPath = join(root, "repos", project.name);
    mkdirSync(gitPath, { recursive: true });
    initializeIsolatedRepository(gitPath);
    return { ...project, gitPath };
  });
  const first = projects[0];
  if (first === undefined) throw new Error("fixture project missing");
  const manifest = {
    id: "equivalent-inventory-3",
    maia: { profile: "default" },
    orca: {},
    projectCount: 3,
    projects,
    schemaVersion: FIXTURE_SCHEMA_VERSION,
    show: {
      maiaProjectId: first.maiaProjectId,
      orcaRepoSelector: `id:${first.orcaRepoId}`,
    },
    ...overrides,
  };
  const path = join(root, "manifest.json");
  writeFileSync(path, `${JSON.stringify(manifest)}\n`);
  return { manifest, path, projects };
};

/**
/** @param {{ argv: readonly string[]; side: string }} request */
const commandName = (request) => {
  const argv = request.argv;
  if (request.side === "maia") {
    return argv
      .slice(1)
      .filter((part) => part !== "--json")
      .join(" ");
  }
  return argv
    .filter((part) => part !== "--json" && part !== "--environment")
    .join(" ");
};

/** @param {{ argv: readonly string[]; side: string }} request */
const defaultInjectedStdout = (request) => {
  const name = commandName(request);
  if (request.side === "maia" && name === "status") return maiaStatusJson;
  if (request.side === "orca" && name.startsWith("status"))
    return orcaStatusJson;
  if (request.side === "maia" && name === "project list --limit 3") {
    return maiaListJson;
  }
  if (request.side === "orca" && name.startsWith("project list")) {
    return orcaListPaddedJson;
  }
  if (request.side === "maia" && name.startsWith("project show")) {
    return maiaShowJson;
  }
  if (request.side === "orca" && name.startsWith("repo show")) {
    return orcaShowJson;
  }
  return "{}";
};

/**
 * @param {(
 *   request: { argv: readonly string[]; purpose: string; side: string },
 *   calls: { argv: readonly string[]; purpose: string; side: string }[],
 * ) => { elapsedMs?: number; exitCode?: number; stderr?: string; stdout?: string; timedOut?: boolean } | undefined} [override]
 */
const createInjectedSpawn = (override) => {
  /** @type {{ argv: readonly string[]; purpose: string; side: string }[]} */
  const calls = [];
  return {
    calls,
    spawnSample: (
      /** @type {{ argv: readonly string[]; purpose: string; side: string }} */ request,
    ) => {
      calls.push(request);
      const customized = override?.(request, calls);
      if (customized !== undefined) return customized;
      return {
        elapsedMs: 1,
        exitCode: 0,
        stderr: "",
        stdout: defaultInjectedStdout(request),
      };
    },
  };
};

/** @param {import("node:test").TestContext} context */
const createFixtureSandbox = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-fixture-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return writeFixtureManifest(root);
};

/**
 * @param {import("node:test").TestContext} context
 * @param {(
 *   request: { argv: readonly string[]; purpose: string; side: string },
 *   calls: { argv: readonly string[]; purpose: string; side: string }[],
 * ) => { elapsedMs?: number; exitCode?: number; stderr?: string; stdout?: string; timedOut?: boolean } | undefined} [override]
 */
const runInjectedExecute = async (context, override) => {
  const fixture = createFixtureSandbox(context);
  const injected = createInjectedSpawn(override);
  const raw = await runEquivalentTokenExecute({
    fixturePath: fixture.path,
    identity: fixtureIdentity,
    nodeRuntime: REQUIRED_NODE_VERSION,
    spawnSample: injected.spawnSample,
  });
  return { calls: injected.calls, raw, result: executeDocument(raw) };
};

/** @param {{ argv: readonly string[] }[]} calls */
const neverOpenedOrca = (calls) =>
  calls.every((call) => !call.argv.includes("open"));

/** @param {Record<string, unknown>} runtime */
const orcaRuntimeStdout = (runtime) =>
  JSON.stringify({ ok: true, result: { runtime } });

void test("execute without fixture fails closed in under five seconds", async () => {
  const started = Date.now();
  const { calls, spawnSample } = createInjectedSpawn();
  const result = executeDocument(
    await runEquivalentTokenExecute({
      identity: fixtureIdentity,
      nodeRuntime: REQUIRED_NODE_VERSION,
      spawnSample,
    }),
  );
  assert.equal(result.reason, "fixture_required");
  assert.equal(result.winClaim, false);
  assert.equal("samples" in result, false);
  assert.equal(calls.length, 0);
  assert.ok(Date.now() - started < 5000);
});

void test("injected maia node_unavailable fails closed without samples", async (context) => {
  const started = Date.now();
  const { calls, result } = await runInjectedExecute(context, (request) => {
    if (request.side === "maia" && commandName(request) === "status") {
      return {
        elapsedMs: 1,
        exitCode: 69,
        stdout: JSON.stringify({
          error: { code: "node_unavailable", retryable: true },
          ok: false,
        }),
      };
    }
  });
  assert.equal(result.reason, "maia_node_unavailable");
  assert.equal(result.winClaim, false);
  assert.equal(
    result.cases?.some((entry) => (entry.samples?.length ?? 0) > 0),
    false,
  );
  assert.equal(neverOpenedOrca(calls), true);
  assert.ok(Date.now() - started < 5000);
});

void test("injected unreachable orca never asks for orca open", async (context) => {
  const { calls, result } = await runInjectedExecute(context, (request) => {
    if (request.side === "orca" && commandName(request).startsWith("status")) {
      return {
        elapsedMs: 1,
        exitCode: 0,
        stdout: orcaRuntimeStdout({
          appVersion: REQUIRED_ORCA_APP_VERSION,
          reachable: false,
          state: "offline",
        }),
      };
    }
  });
  assert.equal(result.reason, "orca_runtime_unavailable");
  assert.equal(neverOpenedOrca(calls), true);
});

void test("injected orca 1.4.177 fails as orca_version_mismatch", async (context) => {
  const { result } = await runInjectedExecute(context, (request) => {
    if (request.side === "orca" && commandName(request).startsWith("status")) {
      return {
        elapsedMs: 1,
        exitCode: 0,
        stdout: orcaRuntimeStdout({
          appVersion: "1.4.177",
          reachable: true,
          state: "ready",
        }),
      };
    }
  });
  assert.equal(result.reason, "orca_version_mismatch");
});

void test("injected twelve-project orca list fails fixture cardinality", async (context) => {
  const { result } = await runInjectedExecute(context, (request) => {
    if (
      request.side !== "orca" ||
      !commandName(request).startsWith("project list")
    ) {
      return;
    }
    return {
      elapsedMs: 1,
      exitCode: 0,
      stdout: JSON.stringify({
        ok: true,
        result: {
          projects: Array.from({ length: 12 }, (_value, index) => ({
            displayName: `project-${String(index)}`,
            id: `orca_${String(index)}`,
          })),
        },
      }),
    };
  });
  assert.equal(result.reason, "fixture_cardinality_mismatch");
});

void test("injected empty E2 list is not 25-percent eligible", async (context) => {
  const { raw } = await runInjectedExecute(context, (request) => {
    if (request.purpose !== "sample") return;
    if (commandName(request) === "project list --limit 3") {
      return { elapsedMs: 1, exitCode: 0, stdout: emptyMaiaListJson };
    }
    if (commandName(request).startsWith("project list")) {
      return { elapsedMs: 1, exitCode: 0, stdout: emptyOrcaListJson };
    }
  });
  const c2 = decodeExecuteReport(raw).cases.find((entry) => entry.id === "C2");
  assert.equal(c2?.meets25PercentBytes, false);
  assert.equal(c2?.reason, "layer_b_incomplete");
});

const expectedTimedOrder = ["C1", "C2", "C3"].flatMap(() => [
  ...Array.from({ length: 3 }, () => ({ purpose: "warmup", side: "maia" })),
  ...Array.from({ length: 30 }, () => ({ purpose: "sample", side: "maia" })),
  ...Array.from({ length: 3 }, () => ({ purpose: "warmup", side: "orca" })),
  ...Array.from({ length: 30 }, () => ({ purpose: "sample", side: "orca" })),
]);

void test("injected exact-3 lists measure 30 samples in Maia-then-Orca order", async (context) => {
  const { calls, raw } = await runInjectedExecute(context);
  const report = decodeExecuteReport(raw);
  const timed = calls
    .filter((call) => call.purpose !== "preflight")
    .map((call) => ({ purpose: call.purpose, side: call.side }));
  assert.equal(report.winClaim, false);
  assert.equal(report.verdict.overall, "diagnostic");
  assert.equal(
    report.cases.find((entry) => entry.id === "C1")?.samples?.length,
    60,
  );
  assert.equal(
    report.cases.find((entry) => entry.id === "C2")?.samples?.length,
    60,
  );
  assert.equal(
    report.cases.find((entry) => entry.id === "C3")?.samples?.length,
    60,
  );
  assert.equal(
    report.cases.find((entry) => entry.id === "C4")?.maiaWorkflowMs?.length,
    30,
  );
  assert.deepEqual(timed, expectedTimedOrder);
  assert.equal(neverOpenedOrca(calls), true);
});

void test("twenty-nine injected samples fail closed", async (context) => {
  const { raw } = await runInjectedExecute(context, (request, calls) => {
    const measuredMaia = calls.filter(
      (call) =>
        call.purpose === "sample" &&
        call.side === "maia" &&
        commandName(call) === "status",
    ).length;
    if (request.purpose === "sample" && measuredMaia >= 30) {
      return { elapsedMs: 1, exitCode: 1, stdout: "failed" };
    }
  });
  const c1 = decodeExecuteReport(raw).cases.find((entry) => entry.id === "C1");
  assert.equal(decodeExecuteReport(raw).verdict.overall, "fail");
  assert.equal(c1?.reason, "sample_nonzero_exit");
  assert.equal(
    c1?.samples?.filter((sample) => sample.side === "maia").length,
    30,
  );
  assert.ok((c1?.samples?.length ?? 0) < 60);
});

void test("injected timeout on sample zero does not continue to 30", async (context) => {
  const { calls, raw } = await runInjectedExecute(context, (request) => {
    if (request.purpose === "sample" && request.side === "maia") {
      return { elapsedMs: 8000, stdout: "", timedOut: true };
    }
  });
  const c1 = decodeExecuteReport(raw).cases.find((entry) => entry.id === "C1");
  assert.equal(c1?.reason, "sample_timeout");
  assert.ok((c1?.samples?.length ?? 0) <= 1);
  assert.equal(calls.filter((call) => call.purpose === "sample").length, 1);
});

/** @param {import("node:test").TestContext} context */
const createOutSandbox = (context) => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-equivalent-token-out-"));
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const evidenceRoot = join(sandbox, "evidence-stand-in");
  const artifacts = join(sandbox, ".artifacts", "benchmarks");
  mkdirSync(evidenceRoot);
  mkdirSync(artifacts, { recursive: true });
  const link = join(artifacts, "escape.json");
  symlinkSync(join(evidenceRoot, "other.json"), link);
  return { allowed: join(artifacts, "safe-out.json"), link };
};

void test("execute out path still refuses evidence and dest symlinks", async (context) => {
  const { allowed, link } = createOutSandbox(context);
  await assert.rejects(() =>
    runEquivalentTokenCli(["--execute", "--out", link], {
      identity: fixtureIdentity,
      nodeRuntime: REQUIRED_NODE_VERSION,
    }),
  );
  const written = executeDocument(
    await runEquivalentTokenCli(["--execute", "--out", allowed], {
      identity: fixtureIdentity,
      nodeRuntime: REQUIRED_NODE_VERSION,
    }),
  );
  assert.equal(written.reason, "fixture_required");
  assert.equal(written.winClaim, false);
});

void test("dry-run default does not call the spawn seam", async () => {
  let called = false;
  await runEquivalentTokenCli(["--dry-run"], {
    identity: fixtureIdentity,
    spawnSample: () => {
      called = true;
      return { exitCode: 0, stdout: "{}" };
    },
  });
  assert.equal(called, false);
});

void test("win32 execute is platform_unsupported without spawn", async () => {
  const { calls, spawnSample } = createInjectedSpawn();
  const result = executeDocument(
    await runEquivalentTokenExecute({
      identity: fixtureIdentity,
      nodeRuntime: REQUIRED_NODE_VERSION,
      platform: "win32",
      spawnSample,
    }),
  );
  assert.equal(result.reason, "platform_unsupported");
  assert.equal(calls.length, 0);
});

/** @param {string} fixturePath */
const executeInvalidManifest = async (fixturePath) =>
  executeDocument(
    await runEquivalentTokenExecute({
      fixturePath,
      identity: fixtureIdentity,
      nodeRuntime: REQUIRED_NODE_VERSION,
      spawnSample: () => ({ exitCode: 0, stdout: "{}" }),
    }),
  );

/** @param {string} root */
const writeRelativeManifest = (root) => {
  const relativePath = join(root, "relative.json");
  writeFileSync(
    relativePath,
    `${JSON.stringify({
      id: "equivalent-inventory-3",
      maia: { profile: "default" },
      orca: {},
      projectCount: 3,
      projects: fixtureProjects.map((project) => ({
        ...project,
        gitPath: `repos/${project.name}`,
      })),
      schemaVersion: FIXTURE_SCHEMA_VERSION,
      show: {
        maiaProjectId: "prj_alpha",
        orcaRepoSelector: "id:repo_alpha",
      },
    })}\n`,
  );
  return relativePath;
};

void test("manifest projectCount 2 or relative gitPath is fixture_invalid", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-bad-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const counted = await executeInvalidManifest(
    writeFixtureManifest(root, { projectCount: 2 }).path,
  );
  const relative = await executeInvalidManifest(writeRelativeManifest(root));
  assert.equal(counted.reason, "fixture_invalid");
  assert.equal(relative.reason, "fixture_invalid");
});

/** @param {string} id @param {string} name */
const maiaListItem = (id, name) => ({ id, name });
/** @param {string} id @param {string} name */
const orcaListItem = (id, name) => ({ displayName: name, id });

void test("duplicate-and-missing Maia list ids fail as fixture_identity_mismatch", async (context) => {
  const { result } = await runInjectedExecute(context, (request) => {
    if (commandName(request) !== "project list --limit 3") return;
    return {
      elapsedMs: 1,
      exitCode: 0,
      stdout: JSON.stringify({
        ok: true,
        result: {
          items: [
            maiaListItem("prj_alpha", "alpha"),
            maiaListItem("prj_alpha", "alpha"),
            maiaListItem("prj_beta", "beta"),
          ],
        },
      }),
    };
  });
  assert.equal(result.reason, "fixture_identity_mismatch");
  assert.equal(result.winClaim, false);
  assert.equal(
    result.cases?.some((entry) => (entry.samples?.length ?? 0) > 0),
    false,
  );
});

void test("duplicate-and-missing Orca list ids fail as fixture_identity_mismatch", async (context) => {
  const { result } = await runInjectedExecute(context, (request) => {
    if (
      request.side !== "orca" ||
      !commandName(request).startsWith("project list")
    ) {
      return;
    }
    return {
      elapsedMs: 1,
      exitCode: 0,
      stdout: JSON.stringify({
        ok: true,
        result: {
          projects: [
            orcaListItem("orca_alpha", "alpha"),
            orcaListItem("orca_alpha", "alpha"),
            orcaListItem("orca_beta", "beta"),
          ],
        },
      }),
    };
  });
  assert.equal(result.reason, "fixture_identity_mismatch");
  assert.equal(result.winClaim, false);
  assert.equal(
    result.cases?.some((entry) => (entry.samples?.length ?? 0) > 0),
    false,
  );
});

const twoItemMaiaListJson = JSON.stringify({
  ok: true,
  result: {
    items: [
      maiaListItem("prj_alpha", "alpha"),
      maiaListItem("prj_beta", "beta"),
    ],
  },
});
const twoItemOrcaListJson = JSON.stringify({
  ok: true,
  padding: "x".repeat(400),
  result: {
    projects: [
      orcaListItem("orca_alpha", "alpha"),
      orcaListItem("orca_beta", "beta"),
    ],
  },
});

void test("two-item live C2 lists fail C2 and C4 25-percent byte gates", async (context) => {
  const { raw } = await runInjectedExecute(context, (request) => {
    if (request.purpose !== "sample") return;
    if (commandName(request) === "project list --limit 3") {
      return { elapsedMs: 1, exitCode: 0, stdout: twoItemMaiaListJson };
    }
    if (commandName(request).startsWith("project list")) {
      return { elapsedMs: 1, exitCode: 0, stdout: twoItemOrcaListJson };
    }
  });
  const report = decodeExecuteReport(raw);
  const c2 = report.cases.find((entry) => entry.id === "C2");
  const c4 = report.cases.find((entry) => entry.id === "C4");
  assert.equal(c2?.reason, "measured");
  assert.equal(c2?.fixtureCardinalityOk, false);
  assert.equal(c2?.meets25PercentBytes, false);
  assert.equal(c4?.reason, "measured");
  assert.equal(c4?.fixtureCardinalityOk, false);
  assert.equal(c4?.meets25PercentBytes, false);
  assert.equal(report.winClaim, false);
});

/** @param {number} pid */
const processStillRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * @param {(child: import("node:child_process").ChildProcess) => void} [trackChild]
 * @param {() => void} [fireInterrupt]
 */
const spawnDisposableHangingChild = (trackChild, fireInterrupt) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  trackChild?.(child);
  setImmediate(() => fireInterrupt?.());
  return {
    child,
    result: new Promise((resolveSpawn) => {
      const finish = () => {
        resolveSpawn({
          elapsedMs: 1,
          exitCode: child.exitCode ?? undefined,
          signal: child.signalCode ?? undefined,
          stdout: "",
        });
      };
      child.once("exit", finish);
      child.once("error", finish);
    }),
  };
};

/** @param {string} fixturePath */
const runInterruptedDisposableExecute = async (fixturePath) => {
  /** @type {(() => void) | undefined} */
  let fireInterrupt;
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let liveChild;
  const raw = await runEquivalentTokenExecute({
    fixturePath,
    identity: fixtureIdentity,
    nodeRuntime: REQUIRED_NODE_VERSION,
    registerInterrupt: (interrupt) => {
      fireInterrupt = interrupt;
    },
    spawnSample: (request, trackChild) => {
      if (request.purpose === "sample" && request.side === "maia") {
        const hanging = spawnDisposableHangingChild(trackChild, fireInterrupt);
        liveChild = hanging.child;
        return hanging.result;
      }
      return {
        elapsedMs: 1,
        exitCode: 0,
        stdout: defaultInjectedStdout(request),
      };
    },
  });
  return { liveChild, result: executeDocument(raw) };
};

void test("interrupt kills a disposable child and emits runner_interrupted", async (context) => {
  const { liveChild, result } = await runInterruptedDisposableExecute(
    createFixtureSandbox(context).path,
  );
  assert.equal(result.reason, "runner_interrupted");
  assert.equal(result.winClaim, false);
  assert.equal(result.verdict?.overall, "fail");
  assert.equal(liveChild?.signalCode, "SIGTERM");
  assert.equal(
    liveChild?.pid === undefined ? false : processStillRunning(liveChild.pid),
    false,
  );
});

/** @param {{ readonly manifest: Record<string, unknown>; readonly projects: { gitPath: string }[] }} fixture */
const refuseProtectedGitPaths = (fixture) => {
  const first = fixture.projects[0];
  if (first === undefined) throw new Error("missing fixture project");
  /** @param {string} gitPath */
  const parseWith = (gitPath) =>
    parseEquivalentTokenFixture(
      {
        ...fixture.manifest,
        projects: fixture.projects.map((project, index) =>
          index === 0 ? { ...project, gitPath } : project,
        ),
      },
      repositoryRoot,
    );
  /** @param {string} gitPath */
  const refuse = (gitPath) => {
    assert.throws(() => parseWith(gitPath), /fixture_invalid/u);
  };
  return { first, parseWith, refuse };
};

/** @param {string} root @param {(gitPath: string) => void} refuse */
const refuseIntermediateProtectedLinks = (root, refuse) => {
  const bridge = join(root, "bridge");
  mkdirSync(bridge);
  const checkoutLink = join(bridge, "checkout");
  symlinkSync(repositoryRoot, checkoutLink);
  refuse(join(checkoutLink, "scripts"));
  const maiaLink = join(bridge, "dotmaia");
  symlinkSync(join(homedir(), ".maia"), maiaLink);
  refuse(join(maiaLink, "profiles"));
  const orcaLink = join(bridge, "orca");
  symlinkSync(join(homedir(), "Orca"), orcaLink);
  refuse(join(orcaLink, "workspaces"));
  const dotOrcaLink = join(bridge, "dotorca");
  symlinkSync(join(homedir(), ".orca"), dotOrcaLink);
  refuse(join(dotOrcaLink, "workspaces"));
};

void test("fixture gitPath fence refuses leaf and intermediate protected symlinks", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-equivalent-token-gitpath-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const written = writeFixtureManifest(root);
  const { first, refuse } = refuseProtectedGitPaths(written);
  const leaf = join(root, "leaf-link");
  symlinkSync(first.gitPath, leaf);
  refuse(leaf);
  refuse(repositoryRoot);
  refuse(join(homedir(), ".maia"));
  refuse(join(homedir(), "Orca"));
  refuse(join(homedir(), ".orca"));
  refuseIntermediateProtectedLinks(root, refuse);
  assert.doesNotThrow(() =>
    parseEquivalentTokenFixture(written.manifest, repositoryRoot),
  );
});
