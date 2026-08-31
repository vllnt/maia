import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  assertInstalledClosure,
  assertStableVersionOutput,
  bindPackedNativeArtifacts,
  cleanupLiveBoundary,
  createLocalArtifactRuntimeRoot,
  deriveRuntimeClosurePlan,
  descendantProcessIds,
  inventoryMaterializedPackages,
  isReadyCliStatusResult,
  LOCAL_NPM_ARTIFACT_SCHEMA_VERSION,
  LOCAL_NPM_PACKAGE_IDS,
  makeLocalArtifactEnvironment,
  makeLocalArtifactManifest,
  makeStoreDiscoveryEnvironment,
  parseLocalNpmArtifactArguments,
  parseProcessTable,
  prepareLocalArtifactParent,
  requireInstalledPackageDirectory,
  verifyRuntimeClosure,
} from "./local-npm-artifacts.mjs";

/** @typedef {Record<string, unknown>} UnknownRecord */
/** @typedef {Record<string, UnknownRecord>} NestedUnknownRecord */
/** @typedef {Record<string, { resolution: UnknownRecord }>} FixturePackages */
/** @typedef {{ importers: NestedUnknownRecord; packages: FixturePackages; snapshots: NestedUnknownRecord }} RuntimeLockFixture */

const expectedPackageIds = Object.freeze([
  "@maiaos/local-ipc",
  "@maiaos/protocol",
  "@maiaos/telemetry",
  "@maiaos/sdk",
  "@maiaos/node",
  "@maiaos/cli",
]);

void test("exposes only the non-publishing local create command", () => {
  assert.deepEqual(parseLocalNpmArtifactArguments(["create"]), {
    command: "create",
    unpublishedLocalHead: false,
  });
  assert.deepEqual(
    parseLocalNpmArtifactArguments(["create", "--unpublished-local-head"]),
    {
      command: "create",
      unpublishedLocalHead: true,
    },
  );
  [
    [],
    ["publish"],
    ["create", "--registry", "https://registry.npmjs.org"],
    ["create", "--tag", "latest"],
  ].forEach((arguments_) => {
    assert.throws(
      () => parseLocalNpmArtifactArguments(arguments_),
      /Usage|Unknown option/u,
    );
  });
});

void test("derives the current six-package identity without local-node drift", () => {
  assert.deepEqual(LOCAL_NPM_PACKAGE_IDS, expectedPackageIds);
  assert.ok(!LOCAL_NPM_PACKAGE_IDS.includes("@maiaos/local-node"));
});

const hostileEnvironment = Object.fromEntries([
  ["AWS_SECRET_ACCESS_KEY", "secret"],
  ["COREPACK_NPM_TOKEN", "secret"],
  ["GITHUB_TOKEN", "secret"],
  ["GIT_CONFIG_GLOBAL", "/hostile/gitconfig"],
  ["GIT_DIR", "/hostile/git"],
  ["GIT_INDEX_FILE", "/hostile/index"],
  ["GIT_WORK_TREE", "/hostile/worktree"],
  ["LANG", "en_US.UTF-8"],
  ["LOGNAME", "maia-test-user"],
  ["MAIA_NPM_CANARY_VERSION", "hostile"],
  ["MAIA_NPM_RELEASE_VERSION", "hostile"],
  ["NODE_AUTH_TOKEN", "secret"],
  ["NPM_CONFIG_OTP", "123456"],
  ["PATH", "/usr/bin:/bin"],
  ["PNPM_HOME", "/tmp/pnpm-home"],
  ["USER", "maia-test-user"],
]);
const sensitiveNames = Object.freeze([
  "AWS_SECRET_ACCESS_KEY",
  "COREPACK_NPM_TOKEN",
  "GITHUB_TOKEN",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_WORK_TREE",
  "MAIA_NPM_CANARY_VERSION",
  "MAIA_NPM_RELEASE_VERSION",
  "NODE_AUTH_TOKEN",
  "NPM_CONFIG_OTP",
]);
const expectedDiagnosticEvidence = Object.freeze({
  cleanHost: false,
  installedDependencyClosure: "normalized_source_resolved_lock_graph",
  materializedDependencyInventory:
    "observed_platform_subset_of_source_resolved_graph",
  networkRegistryAccess:
    "package_manager_offline_configured_observation_unavailable",
  ordinaryProductComposition: false,
  packageMetadataCache: "existing_host_cache_unqualified",
  packageStore: "existing_host_store_integrity_verified_unqualified",
  processContainment: "direct_child_only_no_descendant_containment",
  registryProvenance: false,
  sourceLockfileTrust: "exact_source_revision",
  sourceRevisionAuthority: "locally_observed_origin_main",
  stagedLockfile: "source_validated_not_rewritten",
  testRuntimeRootAuthority: true,
});

void test("scrubs credentials and disables package-manager network access", () => {
  const environment = makeLocalArtifactEnvironment(hostileEnvironment, {
    corepackHome: "/tmp/corepack",
    home: "/tmp/home",
    npmConfig: "/tmp/home/npmrc",
  });
  assert.equal(environment.COREPACK_ENABLE_NETWORK, "0");
  assert.equal(environment.NPM_CONFIG_OFFLINE, "true");
  assert.equal(environment.NPM_CONFIG_IGNORE_SCRIPTS, "true");
  assert.equal(environment.HOME, "/tmp/home");
  assert.equal(environment.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(environment.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(environment.LANG, "en_US.UTF-8");
  assert.equal(environment.LC_ALL, "en_US.UTF-8");
  assert.equal(environment.LOGNAME, "maia-test-user");
  assert.equal(environment.PNPM_HOME, undefined);
  assert.equal(environment.USER, "maia-test-user");
  assert.equal(
    environment.PATH,
    [dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(
      delimiter,
    ),
  );
  sensitiveNames.forEach((name) => {
    assert.equal(environment[name], undefined);
  });
});

void test("discovers the host store without imposing Linux XDG defaults", () => {
  const environment = makeStoreDiscoveryEnvironment(
    Object.fromEntries([
      ["HOME", "/temporary/home"],
      ["XDG_CACHE_HOME", "/temporary/cache"],
      ["XDG_CONFIG_HOME", "/temporary/config"],
      ["XDG_DATA_HOME", "/temporary/data"],
    ]),
  );
  assert.equal(environment.HOME, homedir());
  assert.equal(environment.USERPROFILE, homedir());
  assert.ok(!Object.hasOwn(environment, "XDG_CACHE_HOME"));
  assert.ok(!Object.hasOwn(environment, "XDG_CONFIG_HOME"));
  assert.ok(!Object.hasOwn(environment, "XDG_DATA_HOME"));
});

void test("rejects a symlinked local artifact output component", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-local-output-"));
  const outside = mkdtempSync(join(tmpdir(), "maia-local-outside-"));
  try {
    symlinkSync(outside, join(root, ".artifacts"));
    assert.throws(
      () => prepareLocalArtifactParent(root),
      /artifact output component is unsafe/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(outside, { force: true, recursive: true });
  }
});

void test("requires exact stable executable versions", () => {
  assert.doesNotThrow(() => {
    assertStableVersionOutput("0.1.0\n", "maia");
  });
  assert.throws(() => {
    assertStableVersionOutput("0.1.0-canary.deadbee.1.1\n", "maia");
  }, /did not report 0\.1\.0/u);
});

/** @param {string} installRoot */
const writeMaiaVirtualStoreFixture = (installRoot) => {
  expectedPackageIds.forEach((id, index) => {
    const [, name] = id.split("/");
    assert.ok(name !== undefined);
    const packageDirectory = join(
      installRoot,
      "node_modules",
      ".pnpm",
      `maia-${String(index)}`,
      "node_modules",
      "@maiaos",
      name,
    );
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(
      join(packageDirectory, "package.json"),
      JSON.stringify({ name: id, version: "0.1.0" }),
    );
  });
};

void test("verifies transitive Maia packages inside the pnpm virtual store", () => {
  const installRoot = mkdtempSync(join(tmpdir(), "maia-installed-closure-"));
  try {
    writeMaiaVirtualStoreFixture(installRoot);
    assert.doesNotThrow(() => {
      assertInstalledClosure(installRoot);
    });
    assert.equal(
      requireInstalledPackageDirectory(installRoot, "@maiaos/sdk"),
      realpathSync(
        join(
          installRoot,
          "node_modules",
          ".pnpm",
          "maia-3",
          "node_modules",
          "@maiaos",
          "sdk",
        ),
      ),
    );
  } finally {
    rmSync(installRoot, { force: true, recursive: true });
  }
});

void test("finds the bounded transitive descendant set from a process table", () => {
  const rows = parseProcessTable(`
      10     1
      11    10
      12    11
      13     1
      14    12
      invalid
  `);
  assert.deepEqual(descendantProcessIds(rows, 10), [11, 12, 14]);
  assert.deepEqual(descendantProcessIds(rows, 13), []);
});

void test("allocates a canonical runtime root within the Unix socket budget", () => {
  const root = createLocalArtifactRuntimeRoot();
  try {
    assert.equal(realpathSync(root), root);
    assert.ok(Buffer.byteLength(join(root, "runtime"), "utf8") <= 64);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const compactReadyStatus = Object.freeze({
  ok: true,
  result: {
    command: "status",
    instanceId: "instance_local_artifact_01",
    lifecycle: "ready",
  },
});
const rejectedReadyStatusCandidates = Object.freeze([
  {
    ok: true,
    result: {
      command: "status",
      node: {
        instanceId: "instance_obsolete_nested_01",
        lifecycle: "ready",
      },
    },
  },
  {
    ok: true,
    result: {
      command: "version",
      instanceId: "instance_wrong_command_01",
      lifecycle: "ready",
    },
  },
  {
    ok: true,
    result: { command: "status", instanceId: "", lifecycle: "ready" },
  },
  {
    ok: false,
    result: {
      command: "status",
      instanceId: "instance_failed_01",
      lifecycle: "ready",
    },
  },
]);

void test("recognizes only the current compact ready status projection", () => {
  assert.equal(isReadyCliStatusResult(compactReadyStatus), true);
  rejectedReadyStatusCandidates.forEach((value) => {
    assert.equal(isReadyCliStatusResult(value), false);
  });
});

void test("stops an early-exited installed node and retains exact bounded output evidence", async () => {
  let stops = 0;
  const handle = /** @type {never} */ ({
    child: { exitCode: 70, signalCode: undefined },
    label: "installed Maia node",
    stderr: () => "fatal startup\n",
    stdout: () => "readiness candidate\n",
  });
  const failure = await cleanupLiveBoundary(
    { handle },
    { authenticatedShutdown: false, descendants: [] },
    /** @type {never} */ ({
      stop: (/** @type {unknown} */ stopped) => {
        assert.equal(stopped, handle);
        stops += 1;
        return Promise.resolve();
      },
    }),
  );
  assert.equal(stops, 1);
  assert.ok(failure instanceof Error);
  assert.match(failure.message, /final descendant snapshot was lost/u);
  assert.match(failure.message, /"exitCode":70/u);
  assert.match(failure.message, /"stderr":"fatal startup\\n"/u);
  assert.match(failure.message, /"stdout":"readiness candidate\\n"/u);
});

/** @returns {RuntimeLockFixture} */
const sourceRuntimeLock = () => ({
  importers: Object.fromEntries([
    ["apps/cli", {}],
    ["packages/local-ipc", {}],
    [
      "packages/protocol",
      {
        dependencies: {
          effect: { specifier: "1.0.0", version: "1.0.0" },
        },
      },
    ],
    ["packages/sdk", {}],
    ["packages/telemetry", {}],
    ["services/node", {}],
  ]),
  packages: Object.fromEntries([
    ["child@2.0.0", { resolution: { integrity: "sha512-child" } }],
    ["effect@1.0.0", { resolution: { integrity: "sha512-effect" } }],
  ]),
  snapshots: Object.fromEntries([
    ["child@2.0.0", {}],
    ["effect@1.0.0", { dependencies: { child: "2.0.0" } }],
  ]),
});

void test("binds the installed external graph to the source runtime closure", () => {
  const source = sourceRuntimeLock();
  const plan = deriveRuntimeClosurePlan(source);
  assert.deepEqual(plan.externalOverrides, {
    child: "2.0.0",
  });
  const installed = {
    packages: Object.fromEntries([
      ["@maiaos/cli@file:/artifacts/cli.tgz", { resolution: {} }],
      ...Object.entries(source.packages),
    ]),
    snapshots: Object.fromEntries([
      ["@maiaos/cli@file:/artifacts/cli.tgz", {}],
      ...Object.entries(source.snapshots),
    ]),
  };
  installed.snapshots["child@2.0.0"] = { optional: true };
  const identity = verifyRuntimeClosure(source, installed, plan);
  assert.equal(identity.packageCount, 2);
  assert.equal(identity.snapshotCount, 2);
  assert.match(identity.sourceSha256, /^[0-9a-f]{64}$/u);
  assert.equal(identity.installedSha256, identity.sourceSha256);
  installed.snapshots["effect@1.0.0"] = {
    dependencies: { child: "2.0.1" },
  };
  assert.throws(
    () => verifyRuntimeClosure(source, installed, plan),
    /Expected values to be strictly deep-equal/u,
  );
});

/** @param {string} packageDirectory @param {string} version */
const writeMaterializedManifest = (packageDirectory, version) => {
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(
    join(packageDirectory, "package.json"),
    `${JSON.stringify({ name: "effect", version })}\n`,
    "utf8",
  );
};

void test("separately inventories only physically materialized platform packages", () => {
  const installRoot = mkdtempSync(join(tmpdir(), "maia-materialized-"));
  try {
    const packageDirectory = join(
      installRoot,
      "node_modules/.pnpm/effect@1.0.0/node_modules/effect",
    );
    writeMaterializedManifest(packageDirectory, "1.0.0");
    const plan = deriveRuntimeClosurePlan(sourceRuntimeLock());
    const inventory = inventoryMaterializedPackages(installRoot, plan);
    assert.deepEqual(inventory.packages, [
      { name: "effect", version: "1.0.0" },
    ]);
    assert.equal(inventory.packageCount, 1);
    assert.match(inventory.sha256, /^[0-9a-f]{64}$/u);
    writeMaterializedManifest(packageDirectory, "9.0.0");
    assert.throws(
      () => inventoryMaterializedPackages(installRoot, plan),
      /outside the source graph/u,
    );
  } finally {
    rmSync(installRoot, { force: true, recursive: true });
  }
});

void test("rejects ambiguous runtime versions and missing registry integrity", () => {
  const source = sourceRuntimeLock();
  source.importers["services/node"] = {
    dependencies: {
      effect: { specifier: "1.1.0", version: "1.1.0" },
    },
  };
  source.packages["effect@1.1.0"] = {
    resolution: { integrity: "sha512-effect-new" },
  };
  source.snapshots["effect@1.1.0"] = {};
  assert.throws(
    () => deriveRuntimeClosurePlan(source),
    /multiple runtime versions/u,
  );
  const validSource = sourceRuntimeLock();
  const plan = deriveRuntimeClosurePlan(validSource);
  validSource.packages["child@2.0.0"] = { resolution: {} };
  assert.throws(
    () => verifyRuntimeClosure(validSource, validSource, plan),
    /no registry integrity/u,
  );
});

/** @param {string | Buffer} value */
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

const artifactBody = Buffer.from("native helper fixture\n", "utf8");
const metadataBody = Buffer.from('{"fixture":true}\n', "utf8");
const nativeRevision = "a".repeat(40);
const artifactPath = "package/dist/bin/maia-process-host-darwin-arm64";
const buildMetadataPath = `${artifactPath}.build.json`;
const packedNativeFixture = /** @type {const} */ ({
  entries: [
    {
      body: artifactBody,
      mode: 0o755,
      path: artifactPath,
      size: artifactBody.length,
      type: "file",
    },
    {
      body: metadataBody,
      mode: 0o644,
      path: buildMetadataPath,
      size: metadataBody.length,
      type: "file",
    },
  ],
  nativeArtifacts: [
    {
      artifact: {
        bytes: artifactBody.length,
        path: "services/node/dist/bin/maia-process-host-darwin-arm64",
        role: "native-helper",
        sha256: sha256(artifactBody),
      },
      artifactPath: "services/node/dist/bin/maia-process-host-darwin-arm64",
      buildMetadata: {
        bytes: metadataBody.length,
        path: "services/node/dist/bin/maia-process-host-darwin-arm64.build.json",
        role: "native-build-metadata",
        sha256: sha256(metadataBody),
      },
      buildMetadataPath:
        "services/node/dist/bin/maia-process-host-darwin-arm64.build.json",
      missingReleaseEvidence: ["macos-hardened-runtime-helper-signature"],
      protocolVersion: 3,
      releaseQualified: false,
      signingState: "missing_release_signature",
      sourceRevision: nativeRevision,
      targetTriple: "darwin-arm64",
    },
  ],
  revision: nativeRevision,
});

void test("binds exact packed native-helper bytes, mode, metadata, and source revision", () => {
  const fixture = packedNativeFixture;
  const [identity] = bindPackedNativeArtifacts(
    fixture.entries,
    fixture.nativeArtifacts,
    fixture.revision,
  );
  assert.equal(identity?.artifact.mode, "755");
  assert.equal(
    identity?.artifact.path,
    "dist/bin/maia-process-host-darwin-arm64",
  );
  assert.equal(identity?.buildMetadata.mode, "644");
  assert.equal(identity?.sourceRevision, fixture.revision);
  assert.equal(identity?.releaseQualified, false);
  assert.equal(identity?.signingState, "missing_release_signature");
});

void test("rejects a changed packed native-helper mode", () => {
  const fixture = packedNativeFixture;
  assert.throws(
    () =>
      bindPackedNativeArtifacts(
        [{ ...fixture.entries[0], mode: 0o644 }, fixture.entries[1]],
        fixture.nativeArtifacts,
        fixture.revision,
      ),
    /packed native artifact identity changed/u,
  );
});

void test("rejects an unbound packed native-helper", () => {
  const fixture = packedNativeFixture;
  const unbound = {
    body: Buffer.from("unbound", "utf8"),
    mode: 0o755,
    path: "package/dist/bin/maia-process-host-linux-x64",
    size: 7,
    type: /** @type {const} */ ("file"),
  };
  assert.throws(
    () =>
      bindPackedNativeArtifacts(
        [...fixture.entries, unbound],
        fixture.nativeArtifacts,
        fixture.revision,
      ),
    /packed native artifact set differs/u,
  );
});

void test("rejects a stale packed native-helper revision", () => {
  const fixture = packedNativeFixture;
  assert.throws(
    () =>
      bindPackedNativeArtifacts(
        fixture.entries,
        fixture.nativeArtifacts,
        "b".repeat(40),
      ),
    /source identity is invalid/u,
  );
});

void test("accepts an explicit empty packed native-helper set", () => {
  assert.deepEqual(bindPackedNativeArtifacts([], [], "a".repeat(40)), []);
});

const diagnosticManifestInput = () => ({
  externalClosure: {
    installedSha256: "b".repeat(64),
    packageCount: 23,
    snapshotCount: 23,
    sourceSha256: "b".repeat(64),
  },
  liveBoundary: {
    authenticatedShutdown: true,
    descendantCleanup: "observed_known_identities_absent",
    observationScope: "sampled_known_descendants_only",
    status: "observed",
  },
  materializedPackages: {
    packageCount: 20,
    packages: [{ name: "effect", version: "4.0.0-beta.106" }],
    platform: "darwin-arm64",
    sha256: "c".repeat(64),
  },
  nativeArtifacts: [],
  packages: expectedPackageIds.map((id) => ({ id, version: "0.1.0" })),
  revision: "a".repeat(40),
  toolchain: {
    npmCli: "/toolchain/npm-cli.js",
    npmVersion: "11.17.0",
    pnpmCli: "/toolchain/pnpm.js",
    pnpmVersion: "11.20.0",
  },
});

void test("keeps local artifact evidence explicitly diagnostic", () => {
  const manifest = makeLocalArtifactManifest(diagnosticManifestInput());
  assert.equal(manifest.schemaVersion, LOCAL_NPM_ARTIFACT_SCHEMA_VERSION);
  assert.equal(manifest.releaseQualified, false);
  assert.deepEqual(manifest.evidence, expectedDiagnosticEvidence);
  assert.deepEqual(manifest.nativeArtifacts, []);
});

void test("labels an unpublished local-main artifact without qualifying it", () => {
  const manifest = makeLocalArtifactManifest({
    ...diagnosticManifestInput(),
    sourceRevisionAuthority: "unpublished_local_main",
  });
  assert.equal(
    manifest.evidence.sourceRevisionAuthority,
    "unpublished_local_main",
  );
  assert.equal(manifest.releaseQualified, false);
});
