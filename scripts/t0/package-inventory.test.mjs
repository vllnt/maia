import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  compareCodeUnits,
  readBoundedOpenedRegularFile,
  regularFileOpenFlags,
  sortJsonValue,
} from "./evidence-manifest.mjs";
import {
  classifyPackPath,
  collectPackageInventory,
  inspectIntendedUncreated,
  ISOLATED_NPM_INHERITED_ENVIRONMENT_NAMES,
  isolatedNpmEnvironment,
  isolatedNpmForcedSettings,
  nameScopeOf,
  parseNpmPackOutput,
  parsePackageInventoryArguments,
  readPackageManifest,
  readToolchainNpmVersion,
  resolveToolchainNpm,
  runPackageInventoryCli,
  serializePackageInventory,
} from "./package-inventory.mjs";
import {
  decodePackageInventory,
  decodeUntrustedPackageManifest,
  INTENDED_UNCREATED_PACKAGE,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_OUTPUT_BYTES,
  MAXIMUM_PACK_OUTPUT_BYTES,
  MAXIMUM_PACKAGE_MANIFEST_BYTES,
  NODE_PACKAGE_EXECUTABLE_FILES,
  PACKAGE_INVENTORY_SCHEMA_VERSION,
  PACKED_PACKAGES,
  PUBLIC_PACKAGE_IDS,
  REQUIRED_PACKAGE_VERSION,
} from "./schema.mjs";

/**
 * @typedef {object} PackResult
 * @property {Error} [error]
 * @property {number} [status]
 * @property {string} stderr
 * @property {string} stdout
 *
 * @typedef {object} IsolatedOptions
 * @property {Readonly<NodeJS.ProcessEnv>} [environment]
 * @property {Date} [now]
 * @property {() => string} [npmVersion]
 * @property {(input: { cwd: string; environment: NodeJS.ProcessEnv }) => PackResult} [runNpmPack]
 *
 * @typedef {object} InventoryPack
 * @property {boolean} [createdTarball]
 * @property {string} [observedName]
 * @property {string} [observedVersion]
 * @property {string} [reason]
 * @property {"observed" | "unavailable"} status
 *
 * @typedef {object} InventoryRow
 * @property {string} declaredName
 * @property {string} declaredVersion
 * @property {string} id
 * @property {readonly string[]} [leaks]
 * @property {InventoryPack} pack
 * @property {readonly string[]} reasons
 *
 * @typedef {object} InventoryView
 * @property {{ status: string }} npm
 * @property {readonly InventoryRow[]} packages
 * @property {boolean} winClaim
 */

const collectorPath = fileURLToPath(
  new URL("package-inventory.mjs", import.meta.url),
);
const repositoryRootPath = fileURLToPath(new URL("../..", import.meta.url));

/** @param {(root: string) => void} run */
const withTemporary = (run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-t0-package-inventory-"));
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} id */
const packageBin = (id) => {
  if (id === "@maiaos/cli") return Object.fromEntries([["maia", "./maia.mjs"]]);
  if (id === "@maiaos/node") {
    return Object.fromEntries([["maia-node", "./maia-node.mjs"]]);
  }
};

/** @param {string} id @param {string} version */
const publicManifest = (id, version) => ({
  ...(packageBin(id) === undefined ? {} : { bin: packageBin(id) }),
  engines: { node: "24.19.0" },
  ...(id === "@maiaos/node"
    ? {}
    : { exports: Object.fromEntries([[".", "./index.js"]]) }),
  files: ["README.md"],
  name: id,
  packageManager: "pnpm@11.20.0",
  publishConfig: {
    access: "public",
    ...(id === "@maiaos/node"
      ? { executableFiles: NODE_PACKAGE_EXECUTABLE_FILES }
      : {}),
  },
  version,
});

/** @param {string} root */
const writePublicPackages = (root) => {
  PACKED_PACKAGES.forEach((entry) => {
    const directory = join(root, entry.directory);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      `${JSON.stringify(publicManifest(entry.id, "0.0.0"))}\n`,
    );
    writeFileSync(join(directory, "README.md"), `${entry.id}\n`);
  });
};

/** @param {string} id @param {string} [version] @param {unknown[]} [files] */
const packJson = (id, version = "0.0.0", files) =>
  JSON.stringify([
    {
      entryCount: (files ?? [{ path: "package.json" }, { path: "README.md" }])
        .length,
      filename: `${id.slice(1).replace("/", "-")}-${version}.tgz`,
      files: files ?? [
        { path: "package.json", size: 32 },
        { path: "README.md", size: 8 },
      ],
      name: id,
      size: 128,
      unpackedSize: 256,
      version,
    },
  ]);

/** @param {string} stdout */
const successfulPack = (stdout) => ({
  status: 0,
  stderr: "",
  stdout,
});

/** @param {string} [fallbackId] @returns {(input: { cwd: string }) => PackResult} */
const matchingPack =
  (fallbackId = "@maiaos/protocol") =>
  (input) => {
    const entry = PACKED_PACKAGES.find((packageEntry) =>
      input.cwd.endsWith(packageEntry.directory),
    );
    return successfulPack(packJson(entry?.id ?? fallbackId));
  };

/**
 * @param {string} directory
 * @param {() => PackResult} special
 * @returns {(input: { cwd: string }) => PackResult}
 */
const packForDirectory = (directory, special) => (input) =>
  input.cwd.endsWith(directory) ? special() : matchingPack()(input);

/**
 * @param {string} root
 * @param {IsolatedOptions} [options]
 */
const collectPrepared = (root, options = {}) => {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  return collectPackageInventory({
    home,
    now: new Date("2026-08-15T00:00:00.000Z"),
    npmVersion: () => "10.9.8",
    root,
    runNpmPack: matchingPack(),
    ...options,
  });
};

/**
 * @param {string} root
 * @param {IsolatedOptions} [options]
 */
const collectIsolated = (root, options = {}) => {
  writePublicPackages(root);
  return collectPrepared(root, options);
};

/** @param {InventoryView} inventory @param {string} id */
const packageRow = (inventory, id) =>
  inventory.packages.find((entry) => entry.id === id);

/** @param {InventoryView} inventory @param {string} id */
const packReason = (inventory, id) => {
  const pack = packageRow(inventory, id)?.pack;
  return pack?.status === "unavailable" ? (pack.reason ?? "") : "";
};

/** @param {readonly string[]} argumentList */
const runCli = (argumentList) =>
  spawnSync(process.execPath, [collectorPath, ...argumentList], {
    encoding: "utf8",
    timeout: 60_000,
  });

/** @param {string} root */
const assertSchemaRejectsExtras = (root) => {
  const inventory = collectIsolated(root);
  assert.throws(() => decodePackageInventory({ ...inventory, extra: true }));
  assert.throws(() =>
    decodePackageInventory({
      ...inventory,
      schemaVersion: "maia.t0/package-inventory-v0",
    }),
  );
  assert.throws(() =>
    decodePackageInventory({
      ...inventory,
      outcome: { ...inventory.outcome, extra: true },
    }),
  );
};

/** @param {string} root */
const assertDiagnosticFailClosed = (root) => {
  const capturedAt = "2026-08-15T00:00:00.000Z";
  const first = collectIsolated(root, { now: new Date(capturedAt) });
  const second = collectIsolated(root, { now: new Date(capturedAt) });
  assert.equal(first.mode, "dry-run");
  assert.equal(first.schemaVersion, PACKAGE_INVENTORY_SCHEMA_VERSION);
  assert.equal(first.winClaim, false);
  assert.equal(first.outcome.t0Complete, false);
  assert.equal(first.outcome.overall, "fail_closed");
  assert.equal(first.intendedUncreated.status, "uncreated");
  assert.equal(first.packages.length, PUBLIC_PACKAGE_IDS.length);
  assert.deepEqual(
    first.packages.map((entry) => entry.id),
    [...PUBLIC_PACKAGE_IDS],
  );
  assert.deepEqual(sortJsonValue(first), sortJsonValue(second));
};

/** @param {string} root */
const assertReleaseVersionGap = (root) => {
  const inventory = collectIsolated(root);
  assert.ok(
    inventory.packages.every(
      (entry) =>
        entry.declaredVersion === "0.0.0" &&
        entry.requiredVersion === REQUIRED_PACKAGE_VERSION &&
        entry.nameScope === "maiaos" &&
        entry.reasons.includes("version_not_release"),
    ),
  );
  assert.ok(inventory.outcome.reasons.includes("version_not_release"));
  assert.equal(nameScopeOf("@other/cli"), "invalid");
};

/** @param {string} root */
const assertNodeExecutableMetadataRequired = (root) => {
  writePublicPackages(root);
  const manifestPath = join(root, "services/node/package.json");
  const manifest = {
    ...publicManifest("@maiaos/node", "0.0.0"),
    publishConfig: { access: "public" },
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  const inventory = collectPrepared(root);
  assert.ok(
    packageRow(inventory, "@maiaos/node")?.reasons.includes(
      "publish_metadata_invalid",
    ),
  );
};

/** @param {string} root */
const assertNodeLibraryExportRejected = (root) => {
  writePublicPackages(root);
  const manifest = {
    ...publicManifest("@maiaos/node", "0.0.0"),
    exports: Object.fromEntries([[".", "./index.js"]]),
  };
  writeFileSync(
    join(root, "services/node/package.json"),
    `${JSON.stringify(manifest)}\n`,
  );
  const inventory = collectPrepared(root);
  assert.ok(
    packageRow(inventory, "@maiaos/node")?.reasons.includes(
      "publish_metadata_invalid",
    ),
  );
  assert.ok(
    !packageRow(inventory, "@maiaos/cli")?.reasons.includes(
      "publish_metadata_invalid",
    ),
  );
};

/** @param {string} root */
const assertSymlinkIsolation = (root) => {
  writePublicPackages(root);
  const protocolDirectory = join(root, "packages/protocol");
  const outside = mkdtempSync(join(tmpdir(), "maia-t0-pack-outside-"));
  writeFileSync(
    join(outside, "package.json"),
    `${JSON.stringify(publicManifest("@maiaos/protocol", "9.9.9"))}\n`,
  );
  rmSync(join(protocolDirectory, "package.json"));
  symlinkSync(
    join(outside, "package.json"),
    join(protocolDirectory, "package.json"),
  );
  rmSync(join(root, "apps/cli"), { recursive: true });
  symlinkSync(protocolDirectory, join(root, "apps/cli"));
  const inventory = collectPackageInventory({
    home: join(root, "home"),
    npmVersion: () => "10.9.8",
    root,
    runNpmPack: matchingPack(),
  });
  rmSync(outside, { force: true, recursive: true });
  assert.equal(
    readPackageManifest(join(protocolDirectory, "package.json")).status,
    "invalid",
  );
  assert.equal(packReason(inventory, "@maiaos/protocol"), "manifest_invalid");
  assert.equal(packReason(inventory, "@maiaos/cli"), "manifest_invalid");
};

/**
 * @param {string} path
 * @param {number} [bytes]
 */
export const writeBoundedOversizedManifest = (
  path,
  bytes = MAXIMUM_PACKAGE_MANIFEST_BYTES + 1,
) => {
  if (bytes <= MAXIMUM_PACKAGE_MANIFEST_BYTES) {
    throw new Error("The oversized manifest helper must exceed the bound.");
  }
  writeFileSync(path, "n".repeat(bytes));
};

/** @param {string} root */
const assertOversizedInputs = (root) => {
  const inventory = collectIsolated(root, {
    runNpmPack: packForDirectory("packages/protocol", () =>
      successfulPack("x".repeat(MAXIMUM_PACK_OUTPUT_BYTES + 1)),
    ),
  });
  assert.equal(packReason(inventory, "@maiaos/protocol"), "oversized");
  writeBoundedOversizedManifest(join(root, "packages/protocol/package.json"));
  assert.equal(
    readPackageManifest(join(root, "packages/protocol/package.json")).status,
    "invalid",
  );
};

const timeoutResult = () => ({
  error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
  stderr: "",
  stdout: "",
});

const spawnErrorResult = () => ({
  error: Object.assign(new Error("spawn npm ENOENT"), { code: "ENOENT" }),
  stderr: "",
  stdout: "",
});

/** @param {string} root */
const assertSpawnFailures = (root) => {
  const timeout = collectIsolated(root, {
    runNpmPack: packForDirectory("packages/protocol", timeoutResult),
  });
  const spawnError = collectIsolated(root, {
    runNpmPack: packForDirectory("packages/sdk", spawnErrorResult),
  });
  const malformed = collectIsolated(root, {
    runNpmPack: packForDirectory("packages/telemetry", () => ({
      status: 0,
      stderr: "",
      stdout: "{not-json",
    })),
  });
  assert.equal(packReason(timeout, "@maiaos/protocol"), "timeout");
  assert.equal(packReason(spawnError, "@maiaos/sdk"), "spawn_error");
  assert.equal(packReason(malformed, "@maiaos/telemetry"), "malformed_json");
};

/** @param {string} root */
const assertNameVersionDrift = (root) => {
  const inventory = collectIsolated(root, {
    runNpmPack: packForDirectory("packages/protocol", () =>
      successfulPack(packJson("@other/protocol", "9.9.9")),
    ),
  });
  const protocol = packageRow(inventory, "@maiaos/protocol");
  assert.equal(protocol?.declaredName, "@maiaos/protocol");
  assert.equal(protocol?.declaredVersion, "0.0.0");
  assert.equal(
    protocol?.pack.status === "observed" ? protocol.pack.observedName : "",
    "@other/protocol",
  );
  assert.ok(protocol?.reasons.includes("identity_drift"));
};

const leakFiles = [
  { path: "package.json", size: 32 },
  { path: "src/index.ts", size: 8 },
  { path: ".env", size: 8 },
  { path: "pnpm-lock.yaml", size: 8 },
  { path: "plugins/demo/.maia-plugin/plugin.json", size: 8 },
  { path: "README.md", size: 8 },
];

/** @param {string} root */
const writeWorkspaceProtocolManifest = (root) => {
  writePublicPackages(root);
  writeFileSync(
    join(root, "packages/protocol/package.json"),
    `${JSON.stringify({
      ...publicManifest("@maiaos/protocol", "0.0.0"),
      dependencies: Object.fromEntries([
        ["@maiaos/sdk", "workspace:*"],
        ["effect", "catalog:"],
      ]),
    })}\n`,
  );
};

/** @param {string} root */
const assertForbiddenEntries = (root) => {
  writeWorkspaceProtocolManifest(root);
  const inventory = collectPackageInventory({
    home: join(root, "home"),
    now: new Date("2026-08-15T00:00:00.000Z"),
    npmVersion: () => "10.9.8",
    root,
    runNpmPack: packForDirectory("packages/protocol", () =>
      successfulPack(packJson("@maiaos/protocol", "0.0.0", leakFiles)),
    ),
  });
  assert.deepEqual(packageRow(inventory, "@maiaos/protocol")?.leaks, [
    "credential",
    "lock",
    "plugin",
    "source",
    "workspace_protocol",
  ]);
};

/** @param {number} bytes */
const sizedPack = (bytes) =>
  packJson("@maiaos/protocol").replace('"size":128', `"size":${String(bytes)}`);

/** @param {string} root */
const assertPackedBytesAreObservations = (root) => {
  const first = collectIsolated(root, {
    runNpmPack: () => successfulPack(sizedPack(111)),
  });
  const second = collectIsolated(root, {
    runNpmPack: () => successfulPack(sizedPack(333)),
  });
  const firstPack = first.packages[0]?.pack;
  const secondPack = second.packages[0]?.pack;
  const firstBytes =
    firstPack?.status === "observed" ? firstPack.packedBytes : 0;
  const secondBytes =
    secondPack?.status === "observed" ? secondPack.packedBytes : 0;
  assert.notEqual(firstBytes, secondBytes);
  assert.ok(firstBytes > 0 && secondBytes > 0);
};

/** @param {string} root */
const assertUnexpectedPiPresence = (root) => {
  mkdirSync(join(root, INTENDED_UNCREATED_PACKAGE.directory), {
    recursive: true,
  });
  const inventory = collectIsolated(root);
  assert.equal(inventory.intendedUncreated.status, "present");
  assert.ok(inventory.outcome.reasons.includes("intended_identity_present"));
  assert.equal(inventory.packages.length, PUBLIC_PACKAGE_IDS.length);
};

/** @param {string} root */
const assertSerializeBounds = (root) => {
  const inventory = collectIsolated(root);
  const parsed = /** @type {unknown} */ (
    JSON.parse(serializePackageInventory(inventory))
  );
  const keys = Object.keys(parsed && typeof parsed === "object" ? parsed : {});
  assert.deepEqual(keys, keys.toSorted(compareCodeUnits));
  assert.throws(() => {
    serializePackageInventory({
      ...inventory,
      claim: "x".repeat(MAXIMUM_OUTPUT_BYTES),
    });
  });
  assert.equal(parseNpmPackOutput("{").status, "unavailable");
};

/** @param {string} root */
const assertExecuteWritesNothing = (root) => {
  const home = join(root, "home");
  mkdirSync(home);
  const result = spawnSync(process.execPath, [collectorPath, "--execute"], {
    cwd: root,
    encoding: "utf8",
    env: Object.fromEntries([
      ...Object.entries(process.env).filter(
        (entry) => typeof entry[1] === "string",
      ),
      ["HOME", home],
    ]),
    timeout: 8000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /read-only/iu);
  assert.equal(result.stdout, "");
  assert.equal(inspectIntendedUncreated(root).status, "uncreated");
  assert.equal(readdirSync(home).length, 0);
};

/** @param {string} root */
const assertFixturePackCreatesNoTarball = (root) => {
  mkdirSync(join(root, "home"), { recursive: true });
  writePublicPackages(root);
  const before = PACKED_PACKAGES.flatMap((entry) =>
    readdirSync(join(root, entry.directory)),
  );
  const inventory = collectPackageInventory({
    home: join(root, "home"),
    now: new Date("2026-08-15T00:00:00.000Z"),
    root,
  });
  const after = PACKED_PACKAGES.flatMap((entry) =>
    readdirSync(join(root, entry.directory)),
  );
  assert.deepEqual(after, before);
  assert.equal(
    after.some((name) => name.endsWith(".tgz")),
    false,
  );
  assert.equal(inventory.winClaim, false);
  assert.equal(inventory.npm.status, "observed");
  assert.ok(
    inventory.packages.every(
      (entry) => entry.pack.status === "observed" && !entry.pack.createdTarball,
    ),
  );
};

const packageManifestPaths = () =>
  PACKED_PACKAGES.map((entry) =>
    join(repositoryRootPath, entry.directory, "package.json"),
  );

const listedTarballs = () =>
  PACKED_PACKAGES.flatMap((entry) =>
    readdirSync(join(repositoryRootPath, entry.directory)).filter((name) =>
      name.endsWith(".tgz"),
    ),
  );

const assertLiveTreeFailClosed = () => {
  const beforeManifests = packageManifestPaths().map((path) =>
    readFileSync(path),
  );
  const beforeTarballs = listedTarballs();
  const result = runCli(["--dry-run"]);
  const record = decodePackageInventory(JSON.parse(result.stdout));
  assert.equal(result.status, 0);
  assert.equal(record.winClaim, false);
  assert.equal(record.outcome.overall, "fail_closed");
  assert.equal(record.intendedUncreated.status, "uncreated");
  assert.ok(record.outcome.reasons.includes("version_not_release"));
  assert.ok(record.outcome.reasons.includes("forbidden_entry"));
  assert.ok(!record.outcome.reasons.includes("publish_metadata_invalid"));
  assert.ok(Buffer.byteLength(result.stdout, "utf8") <= MAXIMUM_OUTPUT_BYTES);
  assert.ok(
    packageManifestPaths().every((path, index) =>
      readFileSync(path).equals(beforeManifests[index] ?? Buffer.alloc(0)),
    ),
  );
  assert.deepEqual(listedTarballs(), beforeTarballs);
  assert.ok(record.outcome.reasons.length > 0);
};

void test("rejects excess properties and unknown schema versions", () => {
  withTemporary(assertSchemaRejectsExtras);
});

void test("dry-run is diagnostic and never claims a win or T0 close", () => {
  withTemporary(assertDiagnosticFailClosed);
});

void test("defaults the CLI to dry-run and rejects mutating flags", () => {
  const parsed = parsePackageInventoryArguments([]);
  assert.equal(parsed.mode, "dry-run");
  assert.throws(() => parsePackageInventoryArguments(["--execute"]));
  assert.throws(() => parsePackageInventoryArguments(["--out", "/tmp/x"]));
  assert.throws(() => parsePackageInventoryArguments(["--fixture"]));
  assert.throws(() => parsePackageInventoryArguments(["--unknown"]));
});

void test("rejects hostile argv size and traversal", () => {
  const oversized = `--${"x".repeat(MAXIMUM_FLAG_BYTES)}`;
  assert.throws(() => parsePackageInventoryArguments([oversized]));
  assert.throws(() =>
    parsePackageInventoryArguments(["--root", "relative/path"]),
  );
  assert.throws(() =>
    parsePackageInventoryArguments(["--root", "/tmp/foo/../bar"]),
  );
  assert.throws(() =>
    parsePackageInventoryArguments(["--root", "/tmp/foo\u0000bar"]),
  );
  assert.throws(() =>
    parsePackageInventoryArguments(
      Array.from({ length: 9 }, () => "--dry-run"),
    ),
  );
});

void test("records 0.0.0 beside required 0.1.0 and @maiaos-only names", () => {
  withTemporary(assertReleaseVersionGap);
});

void test("requires the node helper executable-file pack declaration", () => {
  withTemporary(assertNodeExecutableMetadataRequired);
});

void test("rejects a library export on the executable-only node package", () => {
  withTemporary(assertNodeLibraryExportRejected);
});

void test("does not follow package.json or package-directory symlinks", () => {
  withTemporary(assertSymlinkIsolation);
});

void test("fail-closes on oversized manifests and pack output", () => {
  withTemporary(assertOversizedInputs);
});

void test("fail-closes on spawn timeout, spawn error, and malformed JSON", () => {
  withTemporary(assertSpawnFailures);
});

void test("fail-closes on declared versus observed name and version drift", () => {
  withTemporary(assertNameVersionDrift);
});

void test("fail-closes on forbidden workspace, source, credential, lock, and plugin entries", () => {
  withTemporary(assertForbiddenEntries);
});

void test("records packed bytes as observations rather than identity", () => {
  withTemporary(assertPackedBytesAreObservations);
});

void test("distinguishes an unexpected intended pi-managed-sdk presence", () => {
  withTemporary(assertUnexpectedPiPresence);
});

void test("serialize refuses oversized inventories and keeps key order", () => {
  withTemporary(assertSerializeBounds);
});

void test("in-process CLI rejects a repository-relative root and wrong Node", () => {
  assert.throws(() => runPackageInventoryCli(["--root", "scripts/t0"]));
  assert.throws(
    () =>
      runPackageInventoryCli(["--root", "/tmp/maia-t0-missing-root"], {
        nodeRuntime: "v22.19.0",
      }),
    /requires Node v24\.19\.0/u,
  );
});

void test("CLI execute path is rejected without writing state", () => {
  withTemporary(assertExecuteWritesNothing);
});

void test("real npm pack dry-run inventories a fixture without creating a tarball", () => {
  withTemporary(assertFixturePackCreatesNoTarball);
});

void test("live dry-run fail-closes the current tree without writing package or dist", () => {
  assertLiveTreeFailClosed();
});

void test("classifies leak paths without treating declaration files as source", () => {
  assert.equal(classifyPackPath("src/index.ts"), "source");
  assert.equal(classifyPackPath(".env.local"), "credential");
  assert.equal(classifyPackPath("registry-lock.json"), "lock");
  assert.equal(classifyPackPath(".codex-plugin/plugin.json"), "plugin");
  assert.equal(classifyPackPath("dist/index.d.ts"), undefined);
});

/** @param {string} root */
const assertShortOrDuplicatePackagesRejected = (root) => {
  const inventory = collectIsolated(root);
  const first = inventory.packages[0];
  assert.ok(first);
  assert.throws(() => {
    decodePackageInventory({
      ...inventory,
      packages: inventory.packages.slice(0, -1),
    });
  });
  assert.throws(() => {
    decodePackageInventory({
      ...inventory,
      packages: [...inventory.packages.slice(0, -1), first],
    });
  });
  assert.throws(() => {
    decodePackageInventory({
      ...inventory,
      packages: [...inventory.packages, first],
    });
  });
};

/** @param {string} root */
const assertBoundedManifestHelper = (root) => {
  const path = join(root, "package.json");
  assert.throws(() => {
    writeBoundedOversizedManifest(path, MAXIMUM_PACKAGE_MANIFEST_BYTES);
  });
  writeBoundedOversizedManifest(path);
  assert.equal(
    Buffer.byteLength(readFileSync(path)),
    MAXIMUM_PACKAGE_MANIFEST_BYTES + 1,
  );
  assert.equal(readPackageManifest(path).status, "invalid");
};

/**
 * @typedef {object} HostileNpmSource
 * @property {string} cache
 * @property {string} [home]
 * @property {string} logs
 * @property {string} [preload]
 * @property {string} [userconfig]
 */

/** @param {HostileNpmSource} values */
const hostileNpmSource = (values) =>
  Object.fromEntries([
    ["EXTRA", "drop-me"],
    ["GIT_DIR", "/hostile/git"],
    ["HOME", "/tmp/user"],
    ["LANG", "C"],
    ["NODE_OPTIONS", values.preload ?? "--require=/tmp/preload.cjs"],
    ["NPM_CONFIG_CACHE", values.cache],
    ["NPM_CONFIG_LOGS_DIR", values.logs],
    ["NPM_CONFIG_USERCONFIG", values.userconfig ?? "/tmp/hostile.npmrc"],
    ["NPM_TOKEN", "secret"],
    ["PATH", process.env.PATH ?? "/usr/bin"],
    ["USERPROFILE", values.home ?? "/tmp/user"],
    ["npm_config_cache", values.cache],
    ["npm_config_logs_dir", values.logs],
  ]);

const assertIsolatedNpmAllowlist = () => {
  const home = "/tmp/maia-t0-npm-home";
  const environment = isolatedNpmEnvironment(
    home,
    hostileNpmSource({
      cache: "/hostile/cache",
      logs: "/hostile/logs",
    }),
  );
  const forced = isolatedNpmForcedSettings(home);
  assert.deepEqual(
    [...ISOLATED_NPM_INHERITED_ENVIRONMENT_NAMES],
    ["LANG", "LC_ALL", "PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR"],
  );
  assert.equal(environment.EXTRA, undefined);
  assert.equal(environment.GIT_DIR, undefined);
  assert.equal(environment.NODE_OPTIONS, undefined);
  assert.equal(environment.NPM_CONFIG_CACHE, undefined);
  assert.equal(environment.NPM_TOKEN, undefined);
  assert.equal(environment.HOME, home);
  assert.equal(environment.USERPROFILE, home);
  assert.equal(environment.npm_config_cache, forced.npm_config_cache);
  assert.equal(environment.npm_config_offline, "true");
  assert.equal(environment.npm_config_noproxy, "*");
  assert.equal(environment.npm_config_userconfig, join(home, "user.npmrc"));
};

/** @param {string} root */
const assertIntermediateSymlinkRejected = (root) => {
  writePublicPackages(root);
  const outside = mkdtempSync(join(tmpdir(), "maia-t0-pack-outside-"));
  rmSync(join(root, "packages"), { recursive: true });
  mkdirSync(join(outside, "protocol"), { recursive: true });
  writeFileSync(
    join(outside, "protocol", "package.json"),
    `${JSON.stringify(publicManifest("@maiaos/protocol", "0.0.0"))}\n`,
  );
  symlinkSync(outside, join(root, "packages"));
  const inventory = collectPackageInventory({
    home: join(root, "home"),
    npmVersion: () => "10.9.8",
    root,
    runNpmPack: matchingPack(),
  });
  rmSync(outside, { force: true, recursive: true });
  assert.equal(packReason(inventory, "@maiaos/protocol"), "manifest_invalid");
  assert.equal(packReason(inventory, "@maiaos/sdk"), "manifest_invalid");
  assert.equal(packReason(inventory, "@maiaos/telemetry"), "manifest_invalid");
  assert.notEqual(packReason(inventory, "@maiaos/cli"), "manifest_invalid");
};

/** @param {NodeJS.ProcessEnv} environment @param {string} cache @param {string} logs */
const assertNpmEnvironmentIsolated = (environment, cache, logs) => {
  assert.equal(environment.NODE_OPTIONS, undefined);
  assert.equal(environment.NPM_CONFIG_CACHE, undefined);
  assert.equal(environment.NPM_CONFIG_LOGS_DIR, undefined);
  assert.equal(environment.NPM_CONFIG_USERCONFIG, undefined);
  assert.notEqual(environment.npm_config_cache, cache);
  assert.notEqual(environment.npm_config_logs_dir, logs);
};

/** @param {string} root @param {string} marker */
const writeHostilePreload = (root, marker) => {
  const preload = join(root, "preload.cjs");
  writeFileSync(
    preload,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran\\n");\n`,
  );
  return preload;
};

/** @param {string} cache @param {string} logs */
const prepareHostileCacheAndLogs = (cache, logs) => {
  mkdirSync(cache);
  mkdirSync(logs);
};

/** @param {string} cache @param {string} logs @param {string} marker */
const assertNoHostileNpmWrites = (cache, logs, marker) => {
  assert.equal(existsSync(marker), false);
  assert.deepEqual(readdirSync(cache), []);
  assert.deepEqual(readdirSync(logs), []);
};

/** @param {string} root */
const assertHostileNpmConfigCaptured = (root) => {
  const marker = join(root, "preload-ran");
  const hostileCache = join(root, "hostile-cache");
  const hostileLogs = join(root, "hostile-logs");
  prepareHostileCacheAndLogs(hostileCache, hostileLogs);
  const preload = writeHostilePreload(root, marker);
  writePublicPackages(root);
  /** @type {NodeJS.ProcessEnv[]} */
  const captured = [];
  collectPackageInventory({
    environment: hostileNpmSource({
      cache: hostileCache,
      logs: hostileLogs,
      preload: `--require=${preload}`,
    }),
    home: join(root, "home"),
    now: new Date("2026-08-15T00:00:00.000Z"),
    root,
    runNpmPack: (input) => {
      captured.push(input.environment);
      return matchingPack()(input);
    },
  });
  assert.equal(captured.length, PUBLIC_PACKAGE_IDS.length);
  captured.forEach((environment) => {
    assertNpmEnvironmentIsolated(environment, hostileCache, hostileLogs);
  });
  assertNoHostileNpmWrites(hostileCache, hostileLogs, marker);
};

/** @param {InventoryView} inventory */
const assertObservedDryRun = (inventory) => {
  assert.equal(inventory.winClaim, false);
  assert.equal(inventory.npm.status, "observed");
  assert.ok(
    inventory.packages.every(
      (entry) => entry.pack.status === "observed" && !entry.pack.createdTarball,
    ),
  );
};

/** @param {string} root */
const assertRealNpmWritesNoUserState = (root) => {
  const userHome = join(root, "user-home");
  const userLogs = join(userHome, ".npm", "_logs");
  const existingLog = join(userLogs, "existing.log");
  const marker = join(root, "preload-ran");
  const hostileCache = join(root, "hostile-cache");
  const hostileLogs = join(root, "hostile-logs");
  mkdirSync(userLogs, { recursive: true });
  prepareHostileCacheAndLogs(hostileCache, hostileLogs);
  writeFileSync(existingLog, "keep-me\n");
  writePublicPackages(root);
  const inventory = collectPackageInventory({
    environment: hostileNpmSource({
      cache: hostileCache,
      home: userHome,
      logs: hostileLogs,
      preload: `--require=${writeHostilePreload(root, marker)}`,
    }),
    home: userHome,
    now: new Date("2026-08-15T00:00:00.000Z"),
    root,
  });
  assertObservedDryRun(inventory);
  assert.equal(readFileSync(existingLog, "utf8"), "keep-me\n");
  assert.deepEqual(readdirSync(userLogs), ["existing.log"]);
  assertNoHostileNpmWrites(hostileCache, hostileLogs, marker);
  assert.equal(existsSync(join(userHome, ".npm", "_cacache")), false);
};

void test("rejects short or duplicated package identity arrays", () => {
  withTemporary(assertShortOrDuplicatePackagesRejected);
});

void test("bounded manifest helper grows just past the byte limit", () => {
  withTemporary(assertBoundedManifestHelper);
});

void test("uses an exact isolated npm environment allowlist", () => {
  assertIsolatedNpmAllowlist();
});

void test("resolves npm from the exact Node 24.19.0 toolchain prefix", () => {
  const npmCli = resolveToolchainNpm();
  const prefix = realpathSync(join(dirname(process.execPath), ".."));
  assert.ok(realpathSync(npmCli).startsWith(`${prefix}/`));
  assert.notEqual(npmCli, "npm");
});

void test("rejects an intermediate directory symlink in a package path", () => {
  withTemporary(assertIntermediateSymlinkRejected);
});

void test("does not inherit NODE_OPTIONS preload or uppercase npm config into npm", () => {
  withTemporary(assertHostileNpmConfigCaptured);
});

void test("real npm dry-run does not write user cache, logs, or preload markers", () => {
  withTemporary(assertRealNpmWritesNoUserState);
});

/** @param {string} path @param {string} marker */
const writeExecutableMarker = (path, marker) => {
  writeFileSync(path, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\n`);
  chmodSync(path, 0o755);
};

/** @param {string} root */
const isolatedCollectorOptions = (root) => ({
  home: join(root, "home"),
  now: new Date("2026-08-15T00:00:00.000Z"),
  root,
});

/** @param {string} helpers */
const pathHelperEnvironment = (helpers) =>
  Object.fromEntries([
    ["LANG", "C"],
    ["PATH", `${helpers}:${process.env.PATH ?? "/usr/bin"}`],
  ]);

/** @param {string} path @param {string} shell */
const writeHostileNpmrc = (path, shell) => {
  writeFileSync(
    path,
    [
      "ignore-scripts=false",
      `script-shell=${shell}`,
      "cache=/tmp/maia-t0-hostile-npm-cache",
      "logs-dir=/tmp/maia-t0-hostile-npm-logs",
      "",
    ].join("\n"),
  );
};

/** @param {string} marker */
const lifecycleScripts = (marker) =>
  Object.fromEntries([
    [
      "prepack",
      `node -e ${JSON.stringify(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "prepack")`)}`,
    ],
    [
      "prepare",
      `node -e ${JSON.stringify(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "prepare")`)}`,
    ],
  ]);

/** @param {string} root @param {string} marker @param {string} shell */
const writeLifecyclePackages = (root, marker, shell) => {
  writePublicPackages(root);
  PACKED_PACKAGES.forEach((entry) => {
    const directory = join(root, entry.directory);
    writeHostileNpmrc(join(directory, ".npmrc"), shell);
    writeFileSync(
      join(directory, "package.json"),
      `${JSON.stringify({
        ...publicManifest(entry.id, "0.0.0"),
        scripts: lifecycleScripts(marker),
      })}\n`,
    );
  });
};

/** @param {string} root */
const fixtureCreatedNoTarball = (root) =>
  PACKED_PACKAGES.some((entry) =>
    readdirSync(join(root, entry.directory)).some((name) =>
      name.endsWith(".tgz"),
    ),
  );

/**
 * @param {string} path
 * @param {import("node:fs").Stats} metadata
 */
const assertSameInodeHelperOversized = (path, metadata) => {
  const descriptor = openSync(path, regularFileOpenFlags);
  try {
    const helperRead = readBoundedOpenedRegularFile(
      descriptor,
      metadata,
      MAXIMUM_PACKAGE_MANIFEST_BYTES,
    );
    assert.equal(helperRead.status, "oversized");
    assert.equal("bytes" in helperRead, false);
  } finally {
    closeSync(descriptor);
  }
};

/** @param {() => void} run */
const trackBufferAllocations = (run) => {
  /** @type {number[]} */
  const allocations = [];
  const originalAlloc = Buffer.alloc;
  Buffer.alloc = (size, fill, encoding) => {
    allocations.push(size);
    return originalAlloc(size, fill, encoding);
  };
  try {
    run();
    return allocations;
  } finally {
    Buffer.alloc = originalAlloc;
  }
};

const assertCollectorImportsBoundedHelper = () => {
  const source = readFileSync(collectorPath, "utf8");
  assert.match(source, /readBoundedOpenedRegularFile/u);
  assert.match(source, /regularFileOpenFlags/u);
  assert.doesNotMatch(source, /readFileSync/u);
};

/** @param {string} isolated */
const writeIsolatedNpmHome = (isolated) => {
  mkdirSync(isolated);
  writeFileSync(join(isolated, "user.npmrc"), "");
  writeFileSync(join(isolated, "global.npmrc"), "");
};

/** @param {unknown} value */
const assertInvalidUntrustedManifest = (value) => {
  assert.equal(decodeUntrustedPackageManifest(value).status, "invalid");
};

/** @param {string} root */
const assertEscapedToolchainNpmRejected = (root) => {
  const bin = join(root, "prefix", "bin");
  const outside = join(root, "outside");
  mkdirSync(bin, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(bin, "node"), "");
  writeFileSync(join(outside, "npm-cli.js"), "console.log('escaped')\n");
  symlinkSync(join(outside, "npm-cli.js"), join(bin, "npm"));
  assert.throws(
    () => resolveToolchainNpm(join(bin, "node")),
    /could not be resolved/u,
  );
  rmSync(join(bin, "npm"));
  assert.throws(
    () => resolveToolchainNpm(join(bin, "node")),
    /could not be resolved/u,
  );
};

/** @param {string} root */
const assertMaliciousPathHelpersIgnored = (root) => {
  const helpers = join(root, "helpers");
  const marker = join(root, "helper-ran");
  mkdirSync(helpers);
  ["npm", "git", "node", "npx", "sh", "bash"].forEach((name) => {
    writeExecutableMarker(join(helpers, name), marker);
  });
  mkdirSync(join(root, "home"), { recursive: true });
  writePublicPackages(root);
  const inventory = collectPackageInventory({
    environment: pathHelperEnvironment(helpers),
    ...isolatedCollectorOptions(root),
  });
  assertObservedDryRun(inventory);
  assert.equal(existsSync(marker), false);
};

/** @param {string} root */
const assertProjectAndCwdNpmrcLifecycleIgnored = (root) => {
  const previous = process.cwd();
  const marker = join(root, "lifecycle-ran");
  const shell = join(root, "script-shell.sh");
  const cwd = join(root, "cwd");
  writeExecutableMarker(shell, marker);
  mkdirSync(cwd);
  mkdirSync(join(root, "home"), { recursive: true });
  writeLifecyclePackages(root, marker, shell);
  writeHostileNpmrc(join(cwd, ".npmrc"), shell);
  try {
    process.chdir(cwd);
    const inventory = collectPackageInventory(isolatedCollectorOptions(root));
    assertObservedDryRun(inventory);
    assert.equal(existsSync(marker), false);
    assert.equal(fixtureCreatedNoTarball(root), false);
  } finally {
    process.chdir(previous);
  }
};

/** @param {string} root */
const assertDistinctRowReorderRejected = (root) => {
  const inventory = collectIsolated(root);
  const first = inventory.packages[0];
  const second = inventory.packages[1];
  assert.ok(first && second);
  assert.notEqual(first.id, second.id);
  const reordered = [second, first, ...inventory.packages.slice(2)];
  assert.deepEqual(
    reordered.map((entry) => entry.id).toSorted(compareCodeUnits),
    [...PUBLIC_PACKAGE_IDS],
  );
  assert.notDeepEqual(
    reordered.map((entry) => entry.id),
    [...PUBLIC_PACKAGE_IDS],
  );
  assert.throws(() => {
    decodePackageInventory({
      ...inventory,
      packages: reordered,
    });
  });
};

/** @param {string} root */
const assertHelperIntegrationAndGrowth = (root) => {
  const path = join(root, "package.json");
  writeFileSync(
    path,
    `${JSON.stringify(publicManifest("@maiaos/protocol", "0.0.0"))}\n`,
  );
  const metadata = lstatSync(path);
  appendFileSync(path, "n".repeat(MAXIMUM_PACKAGE_MANIFEST_BYTES + 1));
  assert.equal(lstatSync(path).ino, metadata.ino);
  assert.ok(lstatSync(path).size > MAXIMUM_PACKAGE_MANIFEST_BYTES);
  const allocations = trackBufferAllocations(() => {
    assertSameInodeHelperOversized(path, metadata);
    assert.equal(readPackageManifest(path).status, "invalid");
  });
  assert.ok(
    allocations.every((size) => size <= MAXIMUM_PACKAGE_MANIFEST_BYTES + 1),
  );
  assertCollectorImportsBoundedHelper();
};

/** @param {string} root */
const assertIsolatedVersionCwd = (root) => {
  const isolated = join(root, "npm-home");
  const previous = process.cwd();
  const cwd = join(root, "hostile-cwd");
  const marker = join(root, "version-cwd-ran");
  const shell = join(root, "version-shell.sh");
  writeIsolatedNpmHome(isolated);
  mkdirSync(cwd);
  writeExecutableMarker(shell, marker);
  writeHostileNpmrc(join(cwd, ".npmrc"), shell);
  const environment = isolatedNpmEnvironment(isolated);
  assert.match(
    readToolchainNpmVersion(environment, isolated),
    /^\d+\.\d+\.\d+/u,
  );
  assert.throws(() => {
    readToolchainNpmVersion(environment, join(root, "missing-home"));
  });
  mkdirSync(join(root, "home"), { recursive: true });
  writePublicPackages(root);
  try {
    process.chdir(cwd);
    const inventory = collectPackageInventory(isolatedCollectorOptions(root));
    assert.equal(inventory.npm.status, "observed");
    assert.equal(existsSync(marker), false);
  } finally {
    process.chdir(previous);
  }
};

const assertUntrustedManifestSchema = () => {
  const valid = {
    description: "ignored extra key",
    engines: { node: "24.19.0", pnpm: "11.20.0" },
    extra: true,
    name: "@maiaos/protocol",
    version: "0.0.0",
  };
  const decoded = decodeUntrustedPackageManifest(valid);
  assert.equal(decoded.status, "ok");
  if (decoded.status === "ok") {
    assert.equal(decoded.value.name, "@maiaos/protocol");
    assert.equal(decoded.value.enginesNode, "24.19.0");
  }
  assertInvalidUntrustedManifest({ ...valid, dependencies: { effect: 1 } });
  assertInvalidUntrustedManifest({ ...valid, name: 1 });
  assertInvalidUntrustedManifest({ ...valid, bin: { maia: 1 } });
  assertInvalidUntrustedManifest({ version: "0.0.0" });
  const stringBin = decodeUntrustedPackageManifest({
    ...valid,
    bin: "./cli.js",
  });
  assert.equal(stringBin.status, "ok");
  if (stringBin.status === "ok") {
    assert.deepEqual(stringBin.value.bin, ["default"]);
  }
};

void test("rejects an escaped or missing toolchain npm symlink", () => {
  withTemporary(assertEscapedToolchainNpmRejected);
});

void test("does not execute malicious PATH npm, git, node, npx, or shell helpers", () => {
  withTemporary(assertMaliciousPathHelpersIgnored);
});

void test("ignores project and cwd npmrc lifecycle and script-shell", () => {
  withTemporary(assertProjectAndCwdNpmrcLifecycleIgnored);
});

void test("rejects a distinct package reorder", () => {
  withTemporary(assertDistinctRowReorderRejected);
});

void test("package manifest reads use the bounded helper and reject same-inode growth", () => {
  withTemporary(assertHelperIntegrationAndGrowth);
});

void test("probes npm --version from the isolated npm home cwd", () => {
  withTemporary(assertIsolatedVersionCwd);
});

void test("untrusted package.json fails closed on malformed key types", () => {
  assertUntrustedManifestSchema();
});
