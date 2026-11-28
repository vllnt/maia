import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import {
  classifyReadinessCases,
  classifyRuntimeStatus,
  collectMaiaCatalogIdentity,
  collectOrcaBundleIdentity,
  collectOrcaCatalogIdentity,
  collectOrcaGuideIdentities,
  collectReleaseArtifactIdentity,
  createOrchestrationReadinessReport,
  loadOrchestrationReadinessCatalog,
  observeReadOnlyRequest,
  parseOrchestrationReadinessArguments,
  READ_ONLY_REQUEST_KINDS,
} from "./orchestration-readiness.mjs";
import {
  decodeOrchestrationReadinessReport,
  REPORT_SCHEMA_VERSION,
  REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION,
  REQUIRED_MAIA_VERSION,
  REQUIRED_NODE_VERSION,
} from "./orchestration-readiness-schema.mjs";

/** @param {string | Buffer} value */
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** @param {Buffer} value */
const integrity = (value) =>
  `sha512-${createHash("sha512").update(value).digest("base64")}`;

/** @param {string} stdout @param {number} [status] */
const observation = (stdout, status = 0) => ({
  status,
  stderr: "",
  stdout,
});

const catalog = loadOrchestrationReadinessCatalog();
const allFamilies = [
  ...new Set(
    catalog.cases.flatMap(({ requiredMaiaFamilies }) => requiredMaiaFamilies),
  ),
];
const allOrcaCommands = [
  ...new Set(
    catalog.cases.flatMap(({ requiredOrcaCommands }) => requiredOrcaCommands),
  ),
];

/** @typedef {{ readonly app: string; readonly asar: string; readonly cli: string; readonly electron: string; readonly info: string; readonly wrapper: string }} TestOrcaPaths */
/** @typedef {{ readonly calls?: string[]; readonly mutateOnDisplay?: () => void; readonly mutateOnGuide?: () => void }} FixtureOptions */
/** @typedef {{ readonly kind: string; readonly topic?: string }} FixtureRequest */
/** @typedef {(request: FixtureRequest, options: FixtureOptions) => import("./orchestration-readiness.mjs").ObservationResult} FixtureHandler */

/** @param {string} root */
const makeOrcaPaths = (root) => ({
  app: join(root, "Orca.app"),
  asar: join(root, "Orca.app", "Contents", "Resources", "app.asar"),
  cli: join(
    root,
    "Orca.app",
    "Contents",
    "Resources",
    "app.asar.unpacked",
    "out",
    "cli",
    "index.js",
  ),
  electron: join(root, "Orca.app", "Contents", "MacOS", "Orca"),
  info: join(root, "Orca.app", "Contents", "Info.plist"),
  wrapper: join(root, "Orca.app", "Contents", "Resources", "bin", "orca"),
});

/** @param {TestOrcaPaths} paths */
const createOrcaFixture = (paths) => {
  [paths.asar, paths.cli, paths.electron, paths.info, paths.wrapper].forEach(
    (path) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `fixture:${path}\n`);
    },
  );
};

const codesignDisplay = [
  "Identifier=com.stablyai.orca",
  "flags=0x10000(runtime)",
  `CandidateCDHashFull sha256=${"a".repeat(64)}`,
  "Authority=Developer ID Application: Lovecast LLC (6CX3WHS9HZ)",
  "Timestamp=13 Aug 2026 at 18:59:27",
  "Notarization Ticket=stapled",
  "TeamIdentifier=6CX3WHS9HZ",
].join("\n");

const maiaCatalogObservation = () =>
  observation(
    JSON.stringify({
      ok: true,
      result: {
        commands: allFamilies.map((name) => ({
          availability: "implemented",
          children: [
            {
              availability: "implemented",
              kind: "operation",
              name: "show",
              usage: `maia ${name} show`,
            },
          ],
          kind: "group",
          name,
        })),
        registryDigest: "registry-fixture",
        version: REQUIRED_MAIA_VERSION,
      },
    }),
  );

const runtimeUnavailableObservation = () =>
  observation(
    JSON.stringify({ error: { code: "runtime_unavailable" }, ok: false }),
    1,
  );

const orcaCatalogObservation = () =>
  observation(
    JSON.stringify({
      commandCount: allOrcaCommands.length,
      commands: allOrcaCommands.map((command) => ({ command })),
      schemaVersion: 1,
    }),
  );

const orcaPlistObservation = () =>
  observation(
    JSON.stringify({
      ["CFBundleIdentifier"]: "com.stablyai.orca",
      ["CFBundleShortVersionString"]: "1.4.182",
      ["CFBundleVersion"]: "1.4.182",
      ["ElectronAsarIntegrity"]: {
        ["Resources/app.asar"]: {
          algorithm: "SHA256",
          hash: "b".repeat(64),
        },
      },
    }),
  );

/** @param {FixtureRequest} request @param {FixtureOptions} options */
const orcaGuideObservation = (request, options) => {
  options.mutateOnGuide?.();
  return observation(
    JSON.stringify({
      content: `guide:${request.topic ?? "missing"}`,
      topic: request.topic,
    }),
  );
};

/** @param {FixtureRequest} _request @param {FixtureOptions} options */
const codesignDisplayObservation = (_request, options) => {
  options.mutateOnDisplay?.();
  return { status: 0, stderr: codesignDisplay, stdout: "" };
};

const fixtureHandlers = /** @type {ReadonlyMap<string, FixtureHandler>} */ (
  new Map([
    ["host-build", () => observation("26A5406e\n")],
    ["host-model", () => observation("Mac16,11\n")],
    ["maia-catalog", maiaCatalogObservation],
    ["maia-status", runtimeUnavailableObservation],
    ["orca-catalog", orcaCatalogObservation],
    ["orca-codesign-display", codesignDisplayObservation],
    ["orca-codesign-verify", () => observation("")],
    ["orca-guide", orcaGuideObservation],
    ["orca-plist", orcaPlistObservation],
    ["orca-status", runtimeUnavailableObservation],
  ])
);

/** @param {FixtureOptions} [options] */
const fixtureObserver =
  (options = {}) =>
  /** @param {FixtureRequest} request */
  (request) => {
    options.calls?.push(request.kind);
    const handler = fixtureHandlers.get(request.kind);
    if (handler === undefined) {
      throw new Error(`unexpected request ${request.kind}`);
    }
    return handler(request, options);
  };

/** @param {string} root */
const initializeRepository = (root) => {
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  runIsolatedGit({
    arguments: ["config", "user.email", "readiness@example.invalid"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Readiness fixture"],
    cwd: root,
  });
  runIsolatedGit({ arguments: ["add", "."], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "readiness fixture"],
    cwd: root,
  });
  return runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: root }).trim();
};

/** @param {readonly unknown[]} packages @param {string} revision */
const releaseManifest = (packages, revision) => ({
  evidence: {
    cleanHost: true,
    ordinaryProductComposition: true,
    registryProvenance: true,
  },
  nodeVersion: "v24.22.1",
  packages,
  releaseQualified: true,
  revision,
  schemaVersion: REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION,
  version: REQUIRED_MAIA_VERSION,
});

/** @param {string} root @param {string} revision */
const createReleaseArtifactFixture = (root, revision) => {
  const directory = join(
    root,
    ".artifacts",
    "npm-local",
    `0.1.0-${revision.slice(0, 12)}`,
  );
  mkdirSync(directory, { recursive: true });
  const packages = catalog.maiaPackages.map(({ file, id }) => {
    const content = Buffer.from(`package:${id}\n`);
    writeFileSync(join(directory, file), content);
    return {
      bytes: content.byteLength,
      file,
      id,
      integrity: integrity(content),
      sha256: sha256(content),
      version: REQUIRED_MAIA_VERSION,
    };
  });
  writeFileSync(
    join(directory, "local-artifacts.json"),
    `${JSON.stringify(releaseManifest(packages, revision))}\n`,
  );
  return directory;
};

/** @param {import("node:test").TestContext} context */
const createReportFixture = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-orchestration-readiness-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const paths = makeOrcaPaths(root);
  createOrcaFixture(paths);
  mkdirSync(join(root, "scripts", "benchmarks"), { recursive: true });
  writeFileSync(
    join(root, "scripts", "benchmarks", "orchestration-cases.json"),
    readFileSync(
      join(repositoryRoot, "scripts", "benchmarks", "orchestration-cases.json"),
    ),
  );
  const cli = join(root, "apps", "cli", "dist", "bin", "maia.mjs");
  const node = join(root, "services", "node", "dist", "bin", "maia-node.mjs");
  mkdirSync(dirname(cli), { recursive: true });
  mkdirSync(dirname(node), { recursive: true });
  writeFileSync(cli, "fixture cli\n");
  writeFileSync(node, "fixture node launcher\n");
  writeFileSync(join(dirname(node), "maia-node-main.mjs"), "fixture node\n");
  writeFileSync(join(root, ".gitignore"), ".artifacts/\n");
  const revision = initializeRepository(root);
  createReleaseArtifactFixture(root, revision);
  return { paths, root };
};

void test("loads the frozen B0 through B7 catalog and exact five-package closure", () => {
  assert.deepEqual(
    catalog.cases.map(({ id }) => id),
    ["B0", "B1", "B2", "B3", "B4", "B5", "B6", "B7"],
  );
  assert.deepEqual(catalog.maiaPackages.map(({ id }) => id).toSorted(), [
    "@maiaos/cli",
    "@maiaos/local-ipc",
    "@maiaos/node",
    "@maiaos/protocol",
    "@maiaos/sdk",
  ]);
});

void test("rejects a schema-valid catalog whose frozen case order drifts", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-readiness-catalog-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const directory = join(root, "scripts", "benchmarks");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "orchestration-cases.json"),
    JSON.stringify({ ...catalog, cases: catalog.cases.toReversed() }),
  );
  assert.throws(() => loadOrchestrationReadinessCatalog(root));
});

void test("accepts only the no-output inventory CLI grammar", () => {
  assert.deepEqual(parseOrchestrationReadinessArguments([]), { json: true });
  assert.deepEqual(parseOrchestrationReadinessArguments(["--json"]), {
    json: true,
  });
  assert.throws(() => parseOrchestrationReadinessArguments(["--execute"]));
  assert.throws(() => parseOrchestrationReadinessArguments(["--out", "x"]));
  assert.throws(() => parseOrchestrationReadinessArguments(["open"]));
});

void test("the default observer rejects commands outside the static read-only allowlist", () => {
  assert.ok(READ_ONLY_REQUEST_KINDS.includes("orca-status"));
  assert.ok(!READ_ONLY_REQUEST_KINDS.includes("orca-open"));
  assert.throws(() => observeReadOnlyRequest({ kind: "orca-open" }));
  assert.throws(() =>
    observeReadOnlyRequest({
      kind: "orca-guide",
      path: "/tmp/orca",
      topic: "install",
    }),
  );
});

/** @param {TestOrcaPaths} paths */
const assertObservedOrcaBundle = (paths) => {
  const observed = collectOrcaBundleIdentity({
    observe: fixtureObserver(),
    paths,
    platform: "darwin",
  });
  assert.equal(observed.status, "observed");
  assert.ok("shortVersion" in observed);
  assert.equal(observed.shortVersion, "1.4.182");
  assert.equal(observed.files.length, 5);
  assert.equal(observed.signature.status, "observed");
  assert.ok("verified" in observed.signature);
  assert.equal(observed.signature.verified, true);
};

void test("collects a signed full Orca bundle and detects mid-observation replacement", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-orca-bundle-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const paths = makeOrcaPaths(root);
  createOrcaFixture(paths);
  assertObservedOrcaBundle(paths);

  const replaced = collectOrcaBundleIdentity({
    observe: fixtureObserver({
      mutateOnDisplay: () => {
        writeFileSync(paths.wrapper, "replaced\n");
      },
    }),
    paths,
    platform: "darwin",
  });
  assert.deepEqual(replaced, {
    reason: "orca_bundle_replaced_during_observation",
    status: "unavailable",
  });
});

const driftedCatalogObserver = () =>
  observation(
    JSON.stringify({
      commandCount: 2,
      commands: [{ command: "status" }],
      schemaVersion: 1,
    }),
  );

void test("fails closed for catalog drift and requires both version-matched guides", () => {
  const valid = fixtureObserver();
  const catalogIdentity = collectOrcaCatalogIdentity("/tmp/orca", valid);
  assert.ok("commandCount" in catalogIdentity);
  assert.equal(catalogIdentity.commandCount, allOrcaCommands.length);
  const guideIdentity = collectOrcaGuideIdentities("/tmp/orca", valid);
  assert.ok("guides" in guideIdentity);
  assert.equal(guideIdentity.guides.length, 2);
  assert.deepEqual(
    collectOrcaCatalogIdentity("/tmp/orca", driftedCatalogObserver),
    {
      reason: "orca_catalog_unavailable",
      status: "unavailable",
    },
  );
});

/** A `maia help --json` family as HLS-1 prints it: every group states a status of its own. */
const statusFamily = {
  availability: "implemented",
  children: [
    {
      availability: "implemented",
      kind: "operation",
      name: "show",
      usage: "maia session show",
    },
    {
      availability: "implemented",
      forms: [
        { availability: "implemented", usage: "maia session list" },
        {
          availability: "source_implemented_candidate",
          usage: "maia session list --all",
        },
      ],
      kind: "operation",
      name: "list",
    },
    {
      availability: "source_implemented_candidate",
      children: [
        {
          availability: "source_implemented_candidate",
          kind: "operation",
          name: "send",
          usage: "maia session turn send",
        },
      ],
      kind: "group",
      name: "turn",
    },
  ],
  kind: "group",
  name: "session",
};

void test("counts each usage of the JSON help once, and never a group's own status", () => {
  const identity = collectMaiaCatalogIdentity("maia", () =>
    observation(
      JSON.stringify({
        ok: true,
        result: {
          commands: [statusFamily],
          registryDigest: "registry-fixture",
          version: REQUIRED_MAIA_VERSION,
        },
      }),
    ),
  );
  assert.deepEqual("families" in identity ? identity.families : identity, [
    { candidateUsageCount: 2, implementedUsageCount: 2, name: "session" },
  ]);
});

void test("records runtime_unavailable without converting it to readiness", () => {
  const status = classifyRuntimeStatus(
    observation(
      JSON.stringify({
        error: { code: "runtime_unavailable" },
        ok: false,
      }),
      1,
    ),
    "orca",
  );
  assert.deepEqual(status, {
    reason: "runtime_unavailable",
    status: "unavailable",
  });
});

/** @param {string} root @param {string} directory @param {string} revision */
const assertSymlinkedArtifactIsRejected = (root, directory, revision) => {
  if (process.platform === "win32") return;
  const target = join(root, "outside.tgz");
  const selected = catalog.maiaPackages[0];
  assert.ok(selected !== undefined);
  writeFileSync(target, "outside\n");
  rmSync(join(directory, selected.file));
  symlinkSync(target, join(directory, selected.file));
  assert.deepEqual(
    collectReleaseArtifactIdentity({
      expectedPackages: catalog.maiaPackages,
      root,
      sourceRevision: revision,
    }),
    {
      reason: "stable_release_artifacts_unavailable",
      status: "unavailable",
    },
  );
};

void test("verifies all five release artifacts and rejects a symlinked tarball", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-readiness-artifacts-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const revision = "1".repeat(40);
  const directory = createReleaseArtifactFixture(root, revision);
  const observed = collectReleaseArtifactIdentity({
    expectedPackages: catalog.maiaPackages,
    root,
    sourceRevision: revision,
  });
  assert.equal(observed.status, "observed");
  assert.ok("matchesSourceRevision" in observed);
  assert.equal(observed.matchesSourceRevision, true);
  assert.equal(observed.packages.length, 5);

  assertSymlinkedArtifactIsRejected(root, directory, revision);
});

const qualifiedReleaseIdentity = {
  evidence: {
    cleanHost: true,
    ordinaryProductComposition: true,
    registryProvenance: true,
  },
  matchesSourceRevision: true,
  nodeVersion: REQUIRED_NODE_VERSION,
  releaseQualified: true,
  schemaVersion: REQUIRED_LOCAL_ARTIFACT_SCHEMA_VERSION,
  status: "observed",
};

/** @param {boolean} qualificationEligible */
const classificationIdentity = (qualificationEligible) => ({
  identity: {
    maia: {
      catalog: {
        families: allFamilies.map((name) => ({
          implementedUsageCount: 1,
          name,
        })),
        status: "observed",
      },
      releaseArtifacts: qualifiedReleaseIdentity,
      status: { reachable: true, state: "ready", status: "observed" },
    },
    orca: {
      catalog: { commands: allOrcaCommands, status: "observed" },
      status: { reachable: true, state: "ready", status: "observed" },
    },
  },
  qualificationEligible,
});

const blockedClassificationIdentity = () => {
  const input = classificationIdentity(true);
  return {
    ...input,
    identity: {
      ...input.identity,
      maia: {
        ...input.identity.maia,
        status: { reason: "runtime_unavailable", status: "unavailable" },
      },
    },
  };
};

const assertReadinessClassifications = () => {
  const measurable = classifyReadinessCases({
    catalog,
    ...classificationIdentity(true),
  });
  assert.ok(measurable.every(({ status }) => status === "measurable"));
  const diagnostic = classifyReadinessCases({
    catalog,
    ...classificationIdentity(false),
  });
  assert.equal(diagnostic[0]?.status, "diagnostic");
  assert.ok(diagnostic.slice(1).every(({ status }) => status === "diagnostic"));
  const blocked = classifyReadinessCases({
    catalog,
    ...blockedClassificationIdentity(),
  });
  assert.equal(blocked[0]?.status, "measurable");
  assert.ok(blocked.slice(1).every(({ status }) => status === "blocked"));
  assert.ok(
    blocked.slice(1).every(({ reason }) => reason === "runtime_unavailable"),
  );
};

void test("classifies blocked, diagnostic, and measurable readiness without running scenarios", () => {
  assertReadinessClassifications();
});

/** @param {{ readonly effects: unknown; readonly identity: { readonly orca: { readonly status: { readonly status: string } } }; readonly schemaVersion: string; readonly winClaim: boolean }} report @param {readonly string[]} calls */
const assertReadOnlyReport = (report, calls) => {
  assert.equal(report.schemaVersion, REPORT_SCHEMA_VERSION);
  assert.deepEqual(report.effects, {
    modelCalls: 0,
    productMutations: 0,
    runtimeStarts: 0,
  });
  assert.equal(report.winClaim, false);
  assert.equal(report.identity.orca.status.status, "unavailable");
  assert.ok(calls.every((kind) => READ_ONLY_REQUEST_KINDS.includes(kind)));
  assert.ok(!calls.includes("orca-open"));
  assert.ok(!calls.includes("orca-serve"));
  assert.ok(!calls.includes("terminal-create"));
  assert.ok(!calls.includes("worker-start"));
};

void test("creates a schema-valid zero-effect report using only allowlisted observations", (context) => {
  const fixture = createReportFixture(context);
  /** @type {string[]} */
  const calls = [];
  const report = createOrchestrationReadinessReport({
    clock: () => new Date("2026-08-17T00:00:00.000Z"),
    observe: fixtureObserver({ calls }),
    orcaPaths: fixture.paths,
    platform: "darwin",
    root: fixture.root,
  });
  assertReadOnlyReport(report, calls);
  assert.deepEqual(report.identity.maia.node, {
    bytes: "fixture node\n".length,
    path: join(fixture.root, "services/node/dist/bin/maia-node-main.mjs"),
    sha256: sha256("fixture node\n"),
    status: "observed",
  });
  assert.throws(() =>
    decodeOrchestrationReadinessReport({ ...report, winClaim: true }),
  );
  assert.throws(() =>
    decodeOrchestrationReadinessReport({
      ...report,
      effects: { ...report.effects, modelCalls: 1 },
    }),
  );
});

void test("fences Orca catalog, guide, and status identity to one wrapper", (context) => {
  const fixture = createReportFixture(context);
  const report = createOrchestrationReadinessReport({
    observe: fixtureObserver({
      mutateOnGuide: () => {
        writeFileSync(fixture.paths.wrapper, "replaced during guide\n");
      },
    }),
    orcaPaths: fixture.paths,
    platform: "darwin",
    root: fixture.root,
  });
  const expected = {
    reason: "orca_wrapper_replaced_during_observation",
    status: "unavailable",
  };
  assert.deepEqual(report.identity.orca.catalog, expected);
  assert.deepEqual(report.identity.orca.guides, expected);
  assert.deepEqual(report.identity.orca.status, expected);
});
