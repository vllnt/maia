import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { URL } from "node:url";
import { gzipSync } from "node:zlib";

import { parse as parseYaml } from "yaml";

import {
  AGENT_CANARY_PACKAGE,
  AGENT_CANARY_TAG,
  agentCanaryConfirmation,
  assertAgentCanaryConfirmation,
  assertAgentCanaryVersion,
  assertManagedWorkerBundleClosure,
  executeAgentPublication,
  makeAgentPublicationPlan,
  makeAgentReleaseEnvironment,
  makeAgentReleaseManifest,
  normalizedAgentPublicationPlan,
  parseRegistryIntegrityResult,
  parseRegistryTagsResult,
  prepareAgentCanary,
  resolveAgentCatalogDependencies,
  waitForAgentPublication,
} from "./agent-canary.mjs";

const version = "0.1.0-canary.61321b2.agent.1";
const tarballBytes = Buffer.alloc(64, 1);
const integrity = `sha512-${createHash("sha512").update(tarballBytes).digest("base64")}`;
const artifact = Object.freeze({
  archive: Object.freeze({ entryCount: 12, inventorySha256: "a".repeat(64) }),
  bytes: tarballBytes.byteLength,
  entrySha256: "b".repeat(64),
  file: `maiaos-agent-${version}.tgz`,
  integrity,
  packageClosureSha256: "c".repeat(64),
  sha256: createHash("sha256").update(tarballBytes).digest("hex"),
});
const missingSnapshot = Object.freeze({
  canaryTag: "0.1.0-canary.previous.1",
  integrity: undefined,
  latestTag: "0.0.9",
});

/** @typedef {Readonly<{ integrity: string | undefined; canaryTag: string | undefined; latestTag: string | undefined }>} RegistrySnapshot */
/** @typedef {Record<string, unknown>} UnknownRecord */
/** @typedef {(command: string, arguments_: ReadonlyArray<string>, options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; stdio?: "inherit" }) => { status: number | null; stderr: string; stdout: string }} CommandRunner */

const piAiDependency = "@earendil-works/pi-ai";
const piDependency = "@earendil-works/pi-coding-agent";
const workerInput = "src/managed-worker/main.ts";
const workerOutput = "dist/managed-worker/main.js";
const attemptMarker = "agent-canary-publish-attempt.json";
const runtimeDependencies = Object.freeze({
  effect: "4.0.0-beta.106",
  [piAiDependency]: "0.85.1",
  [piDependency]: "0.85.1",
  typebox: "1.3.22",
});

/** @param {URL} path @returns {UnknownRecord} */
const readJsonRecord = (path) => {
  const value = /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${path.pathname} must contain an object.`);
  }
  return /** @type {UnknownRecord} */ (value);
};

/** @param {URL} path @returns {UnknownRecord} */
const readYamlRecord = (path) => {
  const value = /** @type {unknown} */ (parseYaml(readFileSync(path, "utf8")));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${path.pathname} must contain an object.`);
  }
  return /** @type {UnknownRecord} */ (value);
};

/** @param {RegistrySnapshot} [registrySnapshot] */
const publicationPlan = (registrySnapshot = missingSnapshot) =>
  makeAgentPublicationPlan({ artifact, snapshot: registrySnapshot, version });

/** @param {...RegistrySnapshot} values */
const observationIterator = (...values) => {
  const observations = values.values();
  return () => {
    const observation = observations.next();
    if (observation.done) throw new Error("missing observation");
    return observation.value;
  };
};

/** @typedef {{ confirmation?: string; initialSnapshot?: RegistrySnapshot; observe?: () => RegistrySnapshot; publish?: (path: string) => void }} PublicationOverrides */

/** @param {string} directory @param {PublicationOverrides} [changes] */
const publicationInput = (directory, changes = {}) => {
  const initialSnapshot = changes.initialSnapshot ?? missingSnapshot;
  return {
    artifact,
    confirmation:
      changes.confirmation ??
      agentCanaryConfirmation(publicationPlan(initialSnapshot)),
    directory,
    initialSnapshot,
    observe: changes.observe ?? (() => initialSnapshot),
    publish: changes.publish ?? (() => false),
    version,
    waitOptions: { attempts: 1, delayMilliseconds: 0 },
  };
};

/** @param {Partial<RegistrySnapshot>} [changes] @returns {RegistrySnapshot} */
const snapshot = (changes = {}) =>
  Object.freeze({ ...missingSnapshot, ...changes });

/** @param {(directory: string) => Promise<void>} run */
const withPublicationDirectory = async (run) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-agent-publication-test-"));
  try {
    writeFileSync(join(directory, artifact.file), tarballBytes);
    await run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** @param {string} path @param {unknown} value */
const writeJson = (path, value) => {
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`, "utf8");
};

const sourceManifest = () => ({
  ...makeAgentReleaseManifest(version, {
    effect: "catalog:",
    [piAiDependency]: "catalog:",
    [piDependency]: "catalog:",
    typebox: "catalog:",
  }),
  packageManager: "pnpm@11.20.0",
  version: "0.0.0",
});

/** @param {string} root */
const writeCatalogFixture = (root) => {
  const catalog = Object.fromEntries(
    Object.entries(runtimeDependencies).map(([name, specifier]) => [
      name,
      { specifier, version: specifier },
    ]),
  );
  const dependencies = Object.fromEntries(
    Object.entries(runtimeDependencies).map(([name, dependencyVersion]) => [
      name,
      { specifier: "catalog:", version: dependencyVersion },
    ]),
  );
  writeJson(join(root, "pnpm-workspace.yaml"), {
    catalog: runtimeDependencies,
  });
  writeJson(join(root, "pnpm-lock.yaml"), {
    catalogs: { default: catalog },
    importers: { ["packages/agent"]: { dependencies } },
  });
};

/** @param {string} root */
const writeAgentFixture = (root) => {
  const packageRoot = join(root, "packages/agent");
  const managedWorker = join(packageRoot, "dist/managed-worker");
  mkdirSync(managedWorker, { recursive: true });
  writeJson(join(packageRoot, "package.json"), sourceManifest());
  writeFileSync(join(packageRoot, "README.md"), "# Maia agent\n", "utf8");
  writeFileSync(join(packageRoot, "dist/index.js"), "export {};\n", "utf8");
  writeFileSync(join(packageRoot, "dist/index.d.ts"), "export {};\n", "utf8");
  writeFileSync(
    join(managedWorker, "main.js"),
    "#!/usr/bin/env node\n",
    "utf8",
  );
  writeFileSync(join(managedWorker, "protocol.js"), "export {};\n", "utf8");
  writeFileSync(join(managedWorker, "protocol.d.ts"), "export {};\n", "utf8");
  writeWorkerMetafile(managedWorker);
};

/** @param {string} managedWorker */
const writeWorkerMetafile = (managedWorker) => {
  const main = readFileSync(join(managedWorker, "main.js"));
  writeJson(join(managedWorker, "main.meta.json"), {
    inputs: { [workerInput]: { bytes: 1, imports: [] } },
    outputs: {
      [workerOutput]: {
        bytes: main.byteLength,
        entryPoint: workerInput,
        imports: [{ external: true, path: "node:fs" }],
      },
    },
  });
};

/** @param {Buffer} header @param {number} value @param {readonly [number, number]} range */
const writeTarOctal = (header, value, [offset, length]) => {
  const text = `${value.toString(8).padStart(length - 1, "0")}\0`;
  header.write(text, offset, length, "ascii");
};

/** @param {string} path @param {Buffer} body @param {number} mode */
const tarEntry = (path, body, mode) => {
  const header = Buffer.alloc(512);
  header.write(path, 0, 100, "utf8");
  writeTarOctal(header, mode, [100, 8]);
  writeTarOctal(header, 0, [108, 8]);
  writeTarOctal(header, 0, [116, 8]);
  writeTarOctal(header, body.byteLength, [124, 12]);
  writeTarOctal(header, 0, [136, 12]);
  header.fill(32, 148, 156);
  header[156] = "0".codePointAt(0) ?? 0;
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  const checksum = [...header].reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  const padding = Buffer.alloc((512 - (body.byteLength % 512)) % 512);
  return Buffer.concat([header, body, padding]);
};

const packedPaths = Object.freeze([
  "README.md",
  "package.json",
  "dist/index.d.ts",
  "dist/index.js",
  "dist/managed-worker/main.js",
  "dist/managed-worker/main.meta.json",
  "dist/managed-worker/protocol.d.ts",
  "dist/managed-worker/protocol.js",
]);

/** @param {string} packageRoot @param {string} tarballPath */
const writeAgentTarball = (packageRoot, tarballPath) => {
  const paths = [...packedPaths];
  if (existsSync(join(packageRoot, "dist/secret.js"))) {
    paths.push("dist/secret.js");
  }
  const entries = paths.map((path) =>
    tarEntry(
      `package/${path}`,
      readFileSync(join(packageRoot, path)),
      path === "dist/managed-worker/main.js" ? 0o755 : 0o644,
    ),
  );
  writeFileSync(
    tarballPath,
    gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])),
  );
};

/** @param {(packageRoot: string) => void} [configure] @returns {CommandRunner} */
const packRunner =
  (configure) =>
  (command, arguments_, options = {}) => {
    assert.equal(command, "npm");
    assert.deepEqual(arguments_.slice(0, 3), [
      "pack",
      "--ignore-scripts",
      "--json",
    ]);
    assert.equal(typeof options.cwd, "string");
    const destination = arguments_.find((value) =>
      value.startsWith("--pack-destination="),
    );
    assert.notEqual(destination, undefined);
    configure?.(options.cwd ?? "");
    const tarballPath = join(
      destination?.slice("--pack-destination=".length) ?? "",
      artifact.file,
    );
    writeAgentTarball(options.cwd ?? "", tarballPath);
    return { status: 0, stderr: "", stdout: "[]" };
  };

/** @param {(input: { output: string; root: string }) => void} run */
const withAgentFixture = (run) => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "maia-agent-prepare-test-")),
  );
  try {
    writeCatalogFixture(root);
    writeAgentFixture(root);
    run({ output: join(root, "artifacts"), root });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("accepts only explicit canary prerelease versions", () => {
  assert.equal(assertAgentCanaryVersion(version), version);
  ["0.1.0", "0.1.0-beta.1", "latest", "0.1.0-canary"].forEach((candidate) => {
    assert.throws(() => assertAgentCanaryVersion(candidate), /-canary/u);
  });
});

const readCatalogInputs = () => {
  const root = new URL("../../", import.meta.url);
  return {
    lockfile: readYamlRecord(new URL("pnpm-lock.yaml", root)),
    sourceManifest: readJsonRecord(
      new URL("packages/agent/package.json", root),
    ),
    workspace: readYamlRecord(new URL("pnpm-workspace.yaml", root)),
  };
};

/** @param {UnknownRecord} lockfile */
const conflictEffectLock = (lockfile) => {
  const catalogs = /** @type {UnknownRecord} */ (lockfile.catalogs);
  const defaultCatalog = /** @type {UnknownRecord} */ (catalogs.default);
  const effect = /** @type {UnknownRecord} */ (defaultCatalog.effect);
  return {
    ...lockfile,
    catalogs: {
      ...catalogs,
      default: {
        ...defaultCatalog,
        effect: { ...effect, version: "4.0.0-beta.105" },
      },
    },
  };
};

void test("resolves exact agent catalog dependencies from workspace and lock", () => {
  const inputs = readCatalogInputs();
  assert.deepEqual(
    resolveAgentCatalogDependencies(inputs),
    runtimeDependencies,
  );
  assert.throws(
    () =>
      resolveAgentCatalogDependencies({
        ...inputs,
        lockfile: conflictEffectLock(inputs.lockfile),
      }),
    /catalog and lock versions disagree/u,
  );
});

void test("constructs only the exact public agent package contract", () => {
  const manifest = makeAgentReleaseManifest(version, runtimeDependencies);
  assert.equal(manifest.name, AGENT_CANARY_PACKAGE);
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.bin, {
    ["maia-agent-worker"]: "./dist/managed-worker/main.js",
  });
  assert.deepEqual(manifest.exports, {
    ["."]: { import: "./dist/index.js", types: "./dist/index.d.ts" },
    ["./managed-worker"]: "./dist/managed-worker/main.js",
    ["./managed-worker/protocol"]: {
      import: "./dist/managed-worker/protocol.js",
      types: "./dist/managed-worker/protocol.d.ts",
    },
  });
  assert.deepEqual(manifest.files, ["dist", "README.md"]);
  assert.deepEqual(manifest.publishConfig, { access: "public" });
  assert.deepEqual(manifest.engines, { node: "24.19.0" });
  assert.equal("scripts" in manifest, false);
  assert.equal("devDependencies" in manifest, false);
});

const workerBundleFixture = () => ({
  inputs: { [workerInput]: { bytes: 10, imports: [] } },
  outputs: {
    [workerOutput]: {
      bytes: 20,
      entryPoint: workerInput,
      imports: [{ external: true, path: "node:fs" }],
    },
  },
});

void test("prepares and inspects a deterministic agent tarball", () => {
  withAgentFixture(({ output, root }) => {
    const manifest = prepareAgentCanary(output, version, {
      root,
      run: packRunner(),
    });
    assert.equal(manifest.artifact.archive.entryCount, packedPaths.length);
    assert.match(manifest.artifact.entrySha256, /^[0-9a-f]{64}$/u);
    assert.match(manifest.artifact.packageClosureSha256, /^[0-9a-f]{64}$/u);
    assert.equal(manifest.artifact.file, artifact.file);
    assert.equal(existsSync(join(output, "agent-canary.json")), true);
  });
});

void test("rejects source manifest drift before packing", () => {
  withAgentFixture(({ output, root }) => {
    writeJson(join(root, "packages/agent/package.json"), {
      ...sourceManifest(),
      name: "@maiaos/drifted-agent",
    });
    assert.throws(
      () => prepareAgentCanary(output, version, { root, run: packRunner() }),
      /source manifest contract changed/u,
    );
  });
});

void test("rejects source lifecycle scripts before packing", () => {
  withAgentFixture(({ output, root }) => {
    writeJson(join(root, "packages/agent/package.json"), {
      ...sourceManifest(),
      scripts: { postinstall: "exit 1" },
    });
    assert.throws(
      () => prepareAgentCanary(output, version, { root, run: packRunner() }),
      /contains lifecycle script postinstall/u,
    );
  });
});

void test("rejects symlinks in the staged distribution", () => {
  withAgentFixture(({ output, root }) => {
    const linkedFile = join(root, "packages/agent/dist/index.js");
    rmSync(linkedFile);
    symlinkSync("../README.md", linkedFile);
    assert.throws(
      () => prepareAgentCanary(output, version, { root, run: packRunner() }),
      /must not be a symlink/u,
    );
  });
});

void test("rejects credential material in an otherwise allowed archive path", () => {
  withAgentFixture(({ output, root }) => {
    const run = packRunner((packageRoot) => {
      writeFileSync(
        join(packageRoot, "dist/secret.js"),
        "_authToken=fixture\n",
      );
    });
    assert.throws(
      () => prepareAgentCanary(output, version, { root, run }),
      /credential or private-path risk/u,
    );
  });
});

void test("requires a self-contained worker bundle graph", () => {
  const base = workerBundleFixture();
  assert.doesNotThrow(() => {
    assertManagedWorkerBundleClosure(base, 20);
  });
  const external = workerBundleFixture();
  external.outputs[workerOutput].imports.push({
    external: true,
    path: "unbundled-package",
  });
  assert.throws(() => {
    assertManagedWorkerBundleClosure(external, 20);
  }, /non-platform import/u);
  const traversal = {
    ...base,
    inputs: { ...base.inputs, ["/secret.ts"]: { bytes: 1, imports: [] } },
  };
  assert.throws(() => {
    assertManagedWorkerBundleClosure(traversal, 20);
  }, /unsafe path/u);
});

void test("scrubs ambient credentials and binds isolated npm configuration", () => {
  const environment = makeAgentReleaseEnvironment(
    {
      ["AWS_SECRET_ACCESS_KEY"]: "secret",
      ["HOME"]: "/host-home",
      ["NODE_AUTH_TOKEN"]: "secret",
      ["NPM_CONFIG_USERCONFIG"]: "/host-home/.npmrc",
      ["PATH"]: "/usr/bin",
    },
    "/isolated",
    "/isolated/user.npmrc",
  );
  assert.deepEqual(environment, {
    ["HOME"]: "/isolated",
    ["NPM_CONFIG_CACHE"]: "/isolated/.npm-cache",
    ["npm_config_cache"]: "/isolated/.npm-cache",
    ["NPM_CONFIG_GLOBALCONFIG"]: "/isolated/global.npmrc",
    ["npm_config_globalconfig"]: "/isolated/global.npmrc",
    ["NPM_CONFIG_REGISTRY"]: "https://registry.npmjs.org/",
    ["npm_config_registry"]: "https://registry.npmjs.org/",
    ["NPM_CONFIG_USERCONFIG"]: "/isolated/user.npmrc",
    ["npm_config_userconfig"]: "/isolated/user.npmrc",
    ["PATH"]: "/usr/bin",
  });
});

void test("parses bounded registry integrity observations", () => {
  assert.equal(
    parseRegistryIntegrityResult({
      status: 0,
      stderr: "",
      stdout: JSON.stringify(integrity),
    }),
    integrity,
  );
  assert.equal(
    parseRegistryIntegrityResult({
      status: 1,
      stderr: "npm error code E404",
      stdout: "",
    }),
    undefined,
  );
  assert.throws(
    () =>
      parseRegistryIntegrityResult({
        status: 1,
        stderr: "network failure",
        stdout: "",
      }),
    /network failure/u,
  );
});

void test("parses bounded registry tag observations", () => {
  assert.deepEqual(
    parseRegistryTagsResult({
      status: 0,
      stderr: "",
      stdout: JSON.stringify({ canary: version, latest: "0.0.9" }),
    }),
    { canary: version, latest: "0.0.9" },
  );
});

const expectedPublicationPlan = Object.freeze({
  action: "publish",
  artifact: {
    entrySha256: artifact.entrySha256,
    file: artifact.file,
    integrity,
    packageClosureSha256: artifact.packageClosureSha256,
    sha256: artifact.sha256,
  },
  observed: {
    canaryTag: "0.1.0-canary.previous.1",
    integrity: "missing",
    latestTag: "0.0.9",
  },
  operation: "publish",
  package: AGENT_CANARY_PACKAGE,
  provenance: false,
  releaseQualified: false,
  schemaVersion: "maia.agent-canary-plan/v1alpha1",
  tag: AGENT_CANARY_TAG,
  version,
});

void test("creates a normalized canary-only plan bound to exact bytes", () => {
  const plan = publicationPlan();
  assert.deepEqual(plan, expectedPublicationPlan);
  assert.equal(normalizedAgentPublicationPlan(plan), JSON.stringify(plan));
  const confirmation = agentCanaryConfirmation(plan);
  assert.match(confirmation, /^publish @maiaos\/agent@/u);
  assert.match(confirmation, / tag canary integrity sha512-/u);
  assert.match(confirmation, / plan [0-9a-f]{64}$/u);
  assert.doesNotThrow(() => {
    assertAgentCanaryConfirmation(confirmation, plan);
  });
  assert.throws(() => {
    assertAgentCanaryConfirmation(`${confirmation} `, plan);
  }, /nothing was published/u);
});

void test("fails closed on integrity, canary-tag, and protected latest conflicts", () => {
  assert.throws(
    () =>
      makeAgentPublicationPlan({
        artifact,
        snapshot: snapshot({ integrity: "sha512-different" }),
        version,
      }),
    /different bytes/u,
  );
  assert.throws(
    () =>
      makeAgentPublicationPlan({
        artifact,
        snapshot: snapshot({ canaryTag: "0.1.0-canary.other.1", integrity }),
        version,
      }),
    /canary tag conflicts/u,
  );
  assert.throws(
    () =>
      makeAgentPublicationPlan({
        artifact,
        snapshot: snapshot({ latestTag: version }),
        version,
      }),
    /never be the latest tag/u,
  );
});

void test("accepts an immutable exact version only when the intended tag is exact", () => {
  const exact = snapshot({ canaryTag: version, integrity });
  assert.equal(publicationPlan(exact).action, "already-published-exact");
});

void test("rechecks the exact normalized plan after confirmation and before a write", async () => {
  let published = false;
  const input = publicationInput("/artifacts", {
    observe: () => snapshot({ canaryTag: "0.1.0-canary.changed.1" }),
    publish: () => {
      published = true;
    },
  });
  await assert.rejects(
    executeAgentPublication(input),
    /Registry state changed after confirmation/u,
  );
  assert.equal(published, false);
});

void test("publishes exactly once and verifies integrity, tag, and latest", async () => {
  await withPublicationDirectory(async (directory) => {
    const exact = snapshot({ canaryTag: version, integrity });
    const published = /** @type {string[]} */ ([]);
    const input = publicationInput(directory, {
      observe: observationIterator(missingSnapshot, exact),
      publish: (path) => published.push(path),
    });
    const result = await executeAgentPublication(input);
    assert.equal(result.state, "published");
    assert.deepEqual(published, [join(directory, artifact.file)]);
    assert.equal(existsSync(join(directory, attemptMarker)), true);
  });
});

void test("rejects a successful publish when protected latest changed", async () => {
  await withPublicationDirectory(async (directory) => {
    const conflicting = snapshot({
      canaryTag: version,
      integrity,
      latestTag: version,
    });
    let publishes = 0;
    const input = publicationInput(directory, {
      observe: observationIterator(missingSnapshot, conflicting),
      publish: () => {
        publishes += 1;
      },
    });
    await assert.rejects(
      executeAgentPublication(input),
      /protected latest tag changed/u,
    );
    assert.equal(publishes, 1);
    assert.equal(existsSync(join(directory, attemptMarker)), true);
  });
});

void test("reconciles a publish error but never retries blindly", async () => {
  await withPublicationDirectory(async (directory) => {
    const exact = snapshot({ canaryTag: version, integrity });
    let publishes = 0;
    const input = publicationInput(directory, {
      observe: observationIterator(missingSnapshot, exact),
      publish: () => {
        publishes += 1;
        throw new Error("npm timed out");
      },
    });
    const result = await executeAgentPublication(input);
    assert.equal(result.state, "recovered-exact");
    assert.equal(publishes, 1);
  });
});

void test("durable attempt marker blocks a later blind publish", async () => {
  await withPublicationDirectory(async (directory) => {
    let publishes = 0;
    const input = publicationInput(directory, {
      publish: () => {
        publishes += 1;
        throw new Error("npm process crashed");
      },
    });
    await assert.rejects(executeAgentPublication(input), /not recovered/u);
    await assert.rejects(
      executeAgentPublication(input),
      /prior publication attempt/u,
    );
    assert.equal(publishes, 1);
    const exact = snapshot({ canaryTag: version, integrity });
    const reconciled = await executeAgentPublication({
      ...input,
      confirmation: agentCanaryConfirmation(publicationPlan(exact)),
      initialSnapshot: exact,
      observe: () => exact,
    });
    assert.equal(reconciled.state, "already-published-exact");
  });
});

void test("rejects late exact publication when protected latest changed", async () => {
  await withPublicationDirectory(async (directory) => {
    const input = publicationInput(directory, {
      publish: () => {
        throw new Error("npm process crashed");
      },
    });
    await assert.rejects(executeAgentPublication(input), /not recovered/u);
    const exact = snapshot({
      canaryTag: version,
      integrity,
      latestTag: "0.1.1",
    });
    const reconciled = publicationInput(directory, {
      initialSnapshot: exact,
      observe: () => exact,
    });
    await assert.rejects(
      executeAgentPublication(reconciled),
      /protected latest tag changed since/u,
    );
  });
});

void test("rejects a tarball swapped after confirmation before publish", async () => {
  await withPublicationDirectory(async (directory) => {
    let published = false;
    const input = publicationInput(directory, {
      observe: () => {
        writeFileSync(join(directory, artifact.file), Buffer.from("swapped"));
        return missingSnapshot;
      },
      publish: () => {
        published = true;
      },
    });
    await assert.rejects(
      executeAgentPublication(input),
      /tarball changed before publication/u,
    );
    assert.equal(published, false);
    assert.equal(existsSync(join(directory, attemptMarker)), false);
  });
});

void test("leaves unknown publication outcomes unverifiable", async () => {
  await assert.rejects(
    waitForAgentPublication({
      attempts: 2,
      delayMilliseconds: 0,
      expectedIntegrity: integrity,
      expectedLatest: "0.0.9",
      observe: () => missingSnapshot,
      version,
      wait: () => Promise.resolve(),
    }),
    /do not republish blindly/u,
  );
  await assert.rejects(
    waitForAgentPublication({
      attempts: 1,
      delayMilliseconds: 0,
      expectedIntegrity: integrity,
      expectedLatest: "0.0.9",
      observe: () =>
        snapshot({ canaryTag: version, integrity, latestTag: version }),
      version,
      wait: () => Promise.resolve(),
    }),
    /latest tag changed/u,
  );
});
