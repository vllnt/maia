import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

import { nodeBundleFiles } from "../lib/node-bundle-files.mjs";
import { NODE_PACKAGE_EXECUTABLE_FILES } from "../t0/schema.mjs";

import {
  ambientCredentials,
  assertPortableLinks,
  assertPublicMarkdown,
  describeNodeProcessHosts,
  expectedPackedEntryPoints,
  inspectNpmTarball,
  NODE_PROCESS_HOST_FILES,
  NODE_SCREEN_FILES,
  prepareNpmPackages,
  RELEASE_PACKAGES,
  verifyNpmTarballs,
} from "./npm-packages.mjs";

/** @typedef {Record<string, unknown>} JsonObject */
/** @typedef {(packageDirectory: string) => void} TarballConfigure */

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const canaryVersion = "0.1.0-canary.42";
const sdkPackage = "@maiaos/sdk";
const protocolPackage = "@maiaos/protocol";
const nodePackage = "@maiaos/node";
const processHostTargets = ["darwin-arm64", "linux-x64"];
/** @param {(root: string) => void} run */
const withTemporary = (run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-npm-packages-"));
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} path @param {unknown} value */
const writeJson = (path, value) => {
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`, "utf8");
};

/** @param {string} path @returns {JsonObject} */
const readJson = (path) => {
  const parsed = /** @type {unknown} */ (
    JSON.parse(readFileSync(path, "utf8"))
  );
  if (typeof parsed !== "object" || !parsed || Array.isArray(parsed)) {
    throw new TypeError(`${path} is not an object.`);
  }
  return /** @type {JsonObject} */ (parsed);
};

/** @param {string} id */
const packageBinary = (id) => {
  if (id === "@maiaos/agent") {
    return Object.fromEntries([
      ["maia-agent-worker", "./dist/managed-worker/main.js"],
    ]);
  }
  if (id === "@maiaos/node") {
    return Object.fromEntries([
      ["maia-model-proxy", "./dist/bin/maia-model-proxy.mjs"],
      ["maia-node", "./dist/bin/maia-node.mjs"],
    ]);
  }
  return id === "@maiaos/cli"
    ? Object.fromEntries([["maia", "./dist/bin/maia.mjs"]])
    : undefined;
};

/** @typedef {{ modulePath: string; subpath: string }} FixtureModule */

/** @type {ReadonlyArray<FixtureModule>} */
const protocolModules = [
  { modulePath: "agent/definition", subpath: "agent-definition" },
  { modulePath: "executor/index", subpath: "executor" },
  { modulePath: "extension/index", subpath: "extension" },
  { modulePath: "feature/index", subpath: "feature-registry" },
  { modulePath: "local-node/node-profile", subpath: "node-profile" },
  { modulePath: "voice/orchestrator", subpath: "voice-orchestrator" },
  { modulePath: "voice/pi-relay", subpath: "voice-pi-relay" },
  {
    modulePath: "execution/candidate",
    subpath: "execution-candidate",
  },
  {
    modulePath: "invocation-context/candidate",
    subpath: "invocation-context-candidate",
  },
];
/** @type {ReadonlyArray<FixtureModule>} */
const sdkModules = [
  { modulePath: "browser/index", subpath: "browser" },
  { modulePath: "browser/effect", subpath: "browser/effect" },
  { modulePath: "config/index", subpath: "config" },
  { modulePath: "executor/index", subpath: "executor" },
  { modulePath: "node/index", subpath: "node" },
  { modulePath: "node/effect", subpath: "node/effect" },
  { modulePath: "shell/index", subpath: "shell" },
  { modulePath: "shell/effect", subpath: "shell/effect" },
  { modulePath: "voice/orchestrator-contract", subpath: "voice-orchestrator" },
  { modulePath: "voice/pi-relay-contract", subpath: "voice-pi-relay" },
];

/** @type {ReadonlyArray<FixtureModule>} */
const clientCoreModules = [
  { modulePath: "boot/index", subpath: "boot" },
  { modulePath: "cockpit/index", subpath: "cockpit" },
  { modulePath: "commands/index", subpath: "commands" },
  { modulePath: "dictation/index", subpath: "dictation" },
  { modulePath: "id-generator/index", subpath: "id-generator" },
  { modulePath: "interaction/view", subpath: "interaction-view" },
  { modulePath: "interaction/interaction", subpath: "interaction" },
  { modulePath: "navigation/index", subpath: "navigation" },
  { modulePath: "node-registry/index", subpath: "node-registry" },
  { modulePath: "presentation/index", subpath: "presentation" },
  { modulePath: "records/index", subpath: "records" },
  { modulePath: "node-status/index", subpath: "node-status" },
  { modulePath: "terminal/terminal", subpath: "terminal" },
  { modulePath: "terminal/unavailable", subpath: "terminal-unavailable" },
  { modulePath: "single-session/index", subpath: "single-session" },
  { modulePath: "session-attach/index", subpath: "session-attach" },
  { modulePath: "workspace-scope/index", subpath: "workspace-scope" },
  { modulePath: "session-view/index", subpath: "session-view" },
  { modulePath: "status-tone/index", subpath: "status-tone" },
  { modulePath: "markdown/index", subpath: "markdown" },
];

/** @param {string} name */
const namedEntry = (name) => ({
  default: `./dist/${name}.js`,
  import: `./dist/${name}.js`,
  types: `./dist/${name}.d.ts`,
});

/** @param {string} name */
const importEntry = (name) => ({
  import: `./dist/${name}.js`,
  types: `./dist/${name}.d.ts`,
});

/** @param {ReadonlyArray<FixtureModule>} modules @param {(name: string) => Record<string, string>} [entry] */
const moduleExports = (modules, entry = namedEntry) =>
  modules.map(
    ({ modulePath, subpath }) =>
      /** @type {const} */ ([`./${subpath}`, entry(modulePath)]),
  );

/** @param {string} name */
const agentWorkerEntry = (name) => importEntry(`managed-worker/${name}`);

/** @param {string} id */
const packageSubpathExports = (id) => {
  /** @type {Array<readonly [string, Record<string, string> | string]>} */
  const entries = [];
  if (id === "@maiaos/protocol")
    entries.push(...moduleExports(protocolModules));
  if (id === "@maiaos/sdk") entries.push(...moduleExports(sdkModules));
  if (id === "@maiaos/client-core") {
    entries.push(...moduleExports(clientCoreModules, importEntry));
  }
  if (id === "@maiaos/agent") {
    entries.push(
      ["./pi-rpc-extension", "./dist/extensions/question/rpc-extension.js"],
      ["./config", importEntry("config/index")],
      ["./managed-worker", "./dist/managed-worker/main.js"],
      [
        "./managed-worker/operation-channel",
        agentWorkerEntry("operation-channel"),
      ],
      ["./managed-worker/protocol", agentWorkerEntry("protocol")],
    );
  }
  return entries;
};

/** @param {string} id */
const packageExports = (id) =>
  Object.fromEntries([
    [
      ".",
      {
        ...(id === "@maiaos/agent" || id === "@maiaos/client-core"
          ? {}
          : { default: "./dist/index.js" }),
        import: "./dist/index.js",
        types: "./dist/index.d.ts",
      },
    ],
    ...packageSubpathExports(id),
  ]);

/** @param {string} id @param {string} [dependencySpecifier] */
const baseManifest = (id, dependencySpecifier = "workspace:*") => ({
  bin: packageBinary(id),
  dependencies:
    id === "@maiaos/cli"
      ? Object.fromEntries([[sdkPackage, dependencySpecifier]])
      : {},
  engines: { node: "24.24.0" },
  ...(id === nodePackage ? {} : { exports: packageExports(id) }),
  name: id,
  packageManager: "pnpm@11.20.0",
  publishConfig: { access: "public" },
  type: "module",
  version: "0.0.0",
});

/** @param {string} root */
const createRepositoryFixture = (root) => {
  writeJson(join(root, "package.json"), {
    name: "maia-os",
    packageManager: "pnpm@11.20.0",
    private: true,
  });
  RELEASE_PACKAGES.forEach(({ directory, id }) => {
    const packageDirectory = join(root, directory);
    mkdirSync(packageDirectory, { recursive: true });
    writeJson(join(packageDirectory, "package.json"), baseManifest(id));
  });
};

/** @param {string} packageDirectory @param {string} id */
const writeCommonFixtureFiles = (packageDirectory, id) => {
  writeFileSync(join(packageDirectory, "README.md"), `${id}\n`, "utf8");
  writeFileSync(join(packageDirectory, "LICENSE"), "MIT License\n", "utf8");
  const distributionDirectory = join(packageDirectory, "dist");
  mkdirSync(distributionDirectory);
  if (id === nodePackage) return distributionDirectory;
  writeFileSync(
    join(distributionDirectory, "index.js"),
    "export {};\n",
    "utf8",
  );
  writeFileSync(
    join(distributionDirectory, "index.d.ts"),
    "export {};\n",
    "utf8",
  );
  return distributionDirectory;
};

/**
 * The release manifest the Node build writes beside its bundle, as far as
 * verify reads it: the process hosts the build embedded.
 * @param {string} binaryDirectory @param {readonly string[]} targets
 */
const writeNodeReleaseManifest = (binaryDirectory, targets) => {
  writeJson(join(binaryDirectory, "maia-node.release.json"), {
    nativeArtifacts: targets.map((targetTriple) => ({ targetTriple })),
  });
};

/** The panel build the Node's build copies beside its bundle. @param {string} binaryDirectory */
const writePanelFixtureFiles = (binaryDirectory) => {
  const panelDirectory = join(binaryDirectory, "panel");
  mkdirSync(join(panelDirectory, "assets"), { recursive: true });
  writeFileSync(join(panelDirectory, "index.html"), "<!doctype html>\n");
  writeFileSync(join(panelDirectory, "assets/index-abc123.js"), "export {};\n");
  writeFileSync(join(panelDirectory, "assets/index-abc123.css"), "body{}\n");
};

/** @param {string} distributionDirectory */
const writeNodeFixtureFiles = (distributionDirectory) => {
  const binaryDirectory = join(distributionDirectory, "bin");
  mkdirSync(binaryDirectory);
  writePanelFixtureFiles(binaryDirectory);
  ["maia-node.mjs", "maia-model-proxy.mjs"].forEach((name) => {
    const binary = join(binaryDirectory, name);
    writeFileSync(binary, "#!/usr/bin/env node\n", "utf8");
    chmodSync(binary, 0o755);
  });
  writeFileSync(join(binaryDirectory, nodeBundleFiles.main), "export {};\n");
  processHostTargets.forEach((target) => {
    [`maia-process-host-${target}`, `maia-screen-${target}`].forEach((name) => {
      const helper = join(binaryDirectory, name);
      writeFileSync(helper, "helper\n", "utf8");
      chmodSync(helper, 0o755);
    });
  });
  writeNodeReleaseManifest(binaryDirectory, processHostTargets);
  writeCliBundleFiles(binaryDirectory);
};

/** @param {string} distributionDirectory */
const writeAgentFixtureFiles = (distributionDirectory) => {
  writeFixtureModule(distributionDirectory, "config/index");
  const workerDirectory = join(distributionDirectory, "managed-worker");
  mkdirSync(workerDirectory);
  const worker = join(workerDirectory, "main.js");
  writeFileSync(worker, "#!/usr/bin/env node\n", "utf8");
  writeFileSync(join(workerDirectory, "protocol.js"), "export {};\n", "utf8");
  writeFileSync(join(workerDirectory, "protocol.d.ts"), "export {};\n", "utf8");
  writeFileSync(
    join(workerDirectory, "operation-channel.js"),
    "export {};\n",
    "utf8",
  );
  writeFileSync(
    join(workerDirectory, "operation-channel.d.ts"),
    "export {};\n",
    "utf8",
  );
  chmodSync(worker, 0o755);
  const questionDirectory = join(distributionDirectory, "extensions/question");
  mkdirSync(questionDirectory, { recursive: true });
  writeFileSync(
    join(questionDirectory, "rpc-extension.js"),
    "export {};\n",
    "utf8",
  );
};

/**
 * The CLI bundle, notices and SBOM, the same bytes in the CLI package and
 * beside the Node's bundle. @param {string} binaryDirectory
 */
const writeCliBundleFiles = (binaryDirectory) => {
  const cliBinary = join(binaryDirectory, "maia.mjs");
  writeFileSync(cliBinary, "#!/usr/bin/env node\n", "utf8");
  chmodSync(cliBinary, 0o755);
  writeFileSync(join(binaryDirectory, "maia.NOTICES.txt"), "notices\n");
  writeFileSync(join(binaryDirectory, "maia.cdx.json"), "{}\n");
};

/** @param {string} packageDirectory @param {string} distributionDirectory */
const writeCliFixtureFiles = (packageDirectory, distributionDirectory) => {
  const binaryDirectory = join(distributionDirectory, "bin");
  mkdirSync(binaryDirectory);
  writeCliBundleFiles(binaryDirectory);
  ["maia-cli", "maia-node", "maia-orchestration", "maia-sessions"].forEach(
    (name) => {
      const skillDirectory = join(packageDirectory, "guidance", name);
      mkdirSync(skillDirectory, { recursive: true });
      writeFileSync(join(skillDirectory, "SKILL.md"), `${name}\n`, "utf8");
    },
  );
};

/** @param {string} distributionDirectory @param {string} name */
const writeFixtureModule = (distributionDirectory, name) => {
  mkdirSync(dirname(join(distributionDirectory, name)), { recursive: true });
  writeFileSync(
    join(distributionDirectory, `${name}.js`),
    "export {};\n",
    "utf8",
  );
  writeFileSync(
    join(distributionDirectory, `${name}.d.ts`),
    "export {};\n",
    "utf8",
  );
};

/** @param {string} packageDirectory @param {string} id */
const writePackageFixtureFiles = (packageDirectory, id) => {
  const distributionDirectory = writeCommonFixtureFiles(packageDirectory, id);
  if (id === "@maiaos/protocol") {
    protocolModules.forEach(({ modulePath }) => {
      writeFixtureModule(distributionDirectory, modulePath);
    });
  }
  if (id === "@maiaos/sdk") {
    sdkModules.forEach(({ modulePath }) => {
      writeFixtureModule(distributionDirectory, modulePath);
    });
  }
  if (id === "@maiaos/client-core") {
    clientCoreModules.forEach(({ modulePath }) => {
      writeFixtureModule(distributionDirectory, modulePath);
    });
  }
  if (id === "@maiaos/agent") writeAgentFixtureFiles(distributionDirectory);
  if (id === "@maiaos/node") writeNodeFixtureFiles(distributionDirectory);
  if (id === "@maiaos/cli") {
    writeCliFixtureFiles(packageDirectory, distributionDirectory);
  }
};

/** @param {string} directory @param {string} staging @param {string} file */
const writeFixtureTarball = (directory, staging, file) => {
  const environment = Object.fromEntries([
    ...Object.entries(process.env),
    ["COPY_EXTENDED_ATTRIBUTES_DISABLE", "1"],
    ["COPYFILE_DISABLE", "1"],
  ]);
  const result = spawnSync(
    "tar",
    ["--no-xattrs", "-czf", join(directory, file), "package"],
    { cwd: staging, encoding: "utf8", env: environment },
  );
  assert.equal(result.status, 0, result.stderr);
};

/** @param {string} directory @param {string} id @param {{ configure?: TarballConfigure; manifest: JsonObject }} input */
const createTarball = (directory, id, input) => {
  const staging = mkdtempSync(join(tmpdir(), "maia-canary-tarball-"));
  try {
    const packageDirectory = join(staging, "package");
    mkdirSync(packageDirectory);
    writeJson(join(packageDirectory, "package.json"), input.manifest);
    writePackageFixtureFiles(packageDirectory, id);
    input.configure?.(packageDirectory);
    if (typeof input.manifest.version !== "string") {
      throw new TypeError("The fixture manifest needs a version.");
    }
    const file = `${id.slice(1).replace("/", "-")}-${input.manifest.version}.tgz`;
    writeFixtureTarball(directory, staging, file);
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
};

/** @param {Buffer} header */
const tarHeaderName = (header) => {
  const terminator = header.indexOf(0, 0);
  const end = terminator < 0 || terminator > 100 ? 100 : terminator;
  return header.subarray(0, end).toString("utf8");
};

/** @param {Buffer} header */
const tarHeaderBodySize = (header) => {
  const text = header
    .subarray(124, 136)
    .toString("ascii")
    .replaceAll("\0", "")
    .trim();
  return text === "" ? 0 : Number.parseInt(text, 8);
};

/** @param {Buffer} tar @param {string} name @param {number} [offset] */
const findTarHeader = (tar, name, offset = 0) => {
  assert.ok(offset + 512 <= tar.length);
  const header = tar.subarray(offset, offset + 512);
  assert.equal(
    header.every((byte) => byte === 0),
    false,
  );
  if (tarHeaderName(header) === name) return header;
  return findTarHeader(
    tar,
    name,
    offset + 512 + Math.ceil(tarHeaderBodySize(header) / 512) * 512,
  );
};

/** @param {Buffer} header @param {string} path */
const replaceTarHeaderPath = (header, path) => {
  header.fill(0, 0, 100);
  header.write(path, 0, 100, "utf8");
  header.fill(32, 148, 156);
  const checksum = [...header].reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
};

/** @param {string} tarballPath @param {string} from @param {string} to */
const rewriteTarEntryPath = (tarballPath, from, to) => {
  assert.ok(Buffer.byteLength(to, "utf8") <= 100);
  const tar = gunzipSync(readFileSync(tarballPath));
  replaceTarHeaderPath(findTarHeader(tar, from), to);
  writeFileSync(tarballPath, gzipSync(tar));
};

/** @returns {Buffer} */
const emptyPaxHeader = () => {
  const header = Buffer.alloc(512);
  header.write("PaxHeader", 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("00000000000\0", 124, 12, "ascii");
  header[156] = "x".codePointAt(0) ?? 0;
  header.fill(32, 148, 156);
  const checksum = [...header].reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
};

/** @param {string} path */
const writeMetadataFloodTarball = (path) => {
  const header = emptyPaxHeader();
  writeFileSync(
    path,
    gzipSync(
      Buffer.concat([
        ...Array.from({ length: 4097 }, () => header),
        Buffer.alloc(1024),
      ]),
    ),
  );
};

/** @param {string} script @param {unknown} [value] */
const assertRejectedSourceLifecycle = (script, value = "echo unsafe") => {
  withTemporary((root) => {
    createRepositoryFixture(root);
    const cliPath = join(root, "apps/cli/package.json");
    const cli = readJson(cliPath);
    cli.scripts = { [script]: value };
    writeJson(cliPath, cli);
    assert.throws(
      () => prepareNpmPackages({ root, version: canaryVersion }),
      new RegExp(`lifecycle script ${script}`, "u"),
    );
  });
};

const assertLifecycleRejectionIsAtomic = () => {
  withTemporary((root) => {
    createRepositoryFixture(root);
    const cliPath = join(root, "apps/cli/package.json");
    const cli = readJson(cliPath);
    cli.scripts = { postpack: "echo unsafe", prepack: "echo unsafe" };
    writeJson(cliPath, cli);
    assert.throws(
      () => prepareNpmPackages({ root, version: canaryVersion }),
      /lifecycle script (?:postpack|prepack)/u,
    );
    assert.equal(
      readJson(join(root, "packages/protocol/package.json")).version,
      "0.0.0",
    );
  });
};

const assertMetadataEntryBound = () => {
  withTemporary((directory) => {
    const tarball = join(directory, "metadata-flood.tgz");
    writeMetadataFloodTarball(tarball);
    assert.throws(
      () => inspectNpmTarball(tarball),
      /contains too many tar entries/u,
    );
  });
};

void test("publishes the six public packages after their dependencies", () => {
  assert.deepEqual(
    RELEASE_PACKAGES.map(({ id }) => id),
    [
      "@maiaos/protocol",
      "@maiaos/sdk",
      "@maiaos/agent",
      "@maiaos/client-core",
      "@maiaos/cli",
      "@maiaos/node",
    ],
  );
});

void test("prepares the exact Maia package closure at one version", () => {
  withTemporary((root) => {
    createRepositoryFixture(root);
    const prepared = prepareNpmPackages({ root, version: canaryVersion });
    assert.equal(prepared.length, RELEASE_PACKAGES.length);
    RELEASE_PACKAGES.forEach(({ directory, id }) => {
      const manifest = readJson(join(root, directory, "package.json"));
      assert.equal(manifest.name, id);
      assert.equal(manifest.version, canaryVersion);
      const dependencies = manifest.dependencies;
      if (typeof dependencies !== "object" || !dependencies) {
        throw new TypeError("dependencies must be an object.");
      }
      Object.values(dependencies).forEach((specifier) => {
        assert.equal(specifier, canaryVersion);
      });
    });
  });
});

const panelPackage = "@maiaos/panel";

/** @param {string} root @param {string} field @param {Record<string, string>} dependencies */
const addNodeDependencies = (root, field, dependencies) => {
  const nodePath = join(root, "services/node/package.json");
  writeJson(nodePath, { ...readJson(nodePath), [field]: dependencies });
};

void test("drops the build-only panel from the published Node manifest and still pins the rest", () => {
  withTemporary((root) => {
    createRepositoryFixture(root);
    addNodeDependencies(root, "devDependencies", {
      [panelPackage]: "workspace:*",
      [sdkPackage]: "workspace:*",
    });
    prepareNpmPackages({ root, version: canaryVersion });
    assert.deepEqual(
      readJson(join(root, "services/node/package.json")).devDependencies,
      { [sdkPackage]: canaryVersion },
    );
  });
});

void test("drops the panel from the Node's development dependencies alone", () => {
  withTemporary((root) => {
    createRepositoryFixture(root);
    const sdkManifest = join(root, "packages/sdk/package.json");
    writeJson(sdkManifest, {
      ...readJson(sdkManifest),
      devDependencies: { [panelPackage]: "workspace:*" },
    });
    assert.throws(
      () => prepareNpmPackages({ root, version: canaryVersion }),
      /@maiaos\/sdk references unknown package @maiaos\/panel/u,
    );
  });
});

void test("still fails closed when the Node depends on the panel at run time", () => {
  ["dependencies", "optionalDependencies", "peerDependencies"].forEach(
    (field) => {
      withTemporary((root) => {
        createRepositoryFixture(root);
        addNodeDependencies(root, field, { [panelPackage]: "workspace:*" });
        assert.throws(
          () => prepareNpmPackages({ root, version: canaryVersion }),
          /unknown package @maiaos\/panel/u,
          field,
        );
      });
    },
  );
});

void test("prepares a canary version", () => {
  ["0.1.0-canary.192", canaryVersion].forEach((version) => {
    withTemporary((root) => {
      createRepositoryFixture(root);
      const prepared = prepareNpmPackages({ root, version });
      assert.deepEqual(
        prepared.map(({ id }) => id),
        RELEASE_PACKAGES.map(({ id }) => id),
      );
      RELEASE_PACKAGES.forEach(({ directory }) => {
        assert.equal(
          readJson(join(root, directory, "package.json")).version,
          version,
        );
      });
    });
  });
});

void test("refuses to prepare a stable, next or malformed version", () => {
  [
    "0.1.0",
    "0.1.0-rc.1",
    "0.1.0-nightly.20261022.3",
    "0.1.0-canary.0",
    "0.1.0-canary.0192",
    "0.1.0-canary.61321b2.manual.1",
  ].forEach((version) => {
    assert.throws(
      () => prepareNpmPackages({ root: "/unused", version }),
      TypeError,
      version,
    );
  });
});

void test("fails closed for unknown Maia package dependencies", () => {
  withTemporary((root) => {
    createRepositoryFixture(root);
    const cliPath = join(root, "apps/cli/package.json");
    const cli = readJson(cliPath);
    const dependencies = cli.dependencies;
    if (typeof dependencies !== "object" || !dependencies) {
      throw new TypeError("dependencies must be an object.");
    }
    const dependencyRecord = /** @type {JsonObject} */ (dependencies);
    dependencyRecord["@maiaos/unowned"] = "workspace:*";
    writeJson(cliPath, cli);
    assert.throws(
      () => prepareNpmPackages({ root, version: canaryVersion }),
      /unknown package @maiaos\/unowned/u,
    );
    assert.equal(
      readJson(join(root, "packages/protocol/package.json")).version,
      "0.0.0",
    );
  });
});

void test("rejects source lifecycle scripts before rewriting package versions", () => {
  assertLifecycleRejectionIsAtomic();
  assertRejectedSourceLifecycle("postinstall", false);
  [
    "dependencies",
    "postdependencies",
    "postprepare",
    "predependencies",
    "preprepare",
    "publish",
  ].forEach(assertRejectedSourceLifecycle);
});

void test("verifies exact canary tarball manifests", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      createTarball(directory, id, {
        manifest: {
          ...baseManifest(id, canaryVersion),
          version: canaryVersion,
        },
      });
    });
    assert.equal(
      verifyNpmTarballs({ directory, version: canaryVersion }).length,
      RELEASE_PACKAGES.length,
    );
  });
});

void test("refuses to verify stable tarball versions", () => {
  assert.throws(
    () => verifyNpmTarballs({ directory: "/unused", version: "0.1.0" }),
    /D-202/u,
  );
});

void test("verifies exact canary tarballs and inventories each archive", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      createTarball(directory, id, {
        manifest: {
          ...baseManifest(id, canaryVersion),
          version: canaryVersion,
        },
      });
    });
    const verified = verifyNpmTarballs({ directory, version: canaryVersion });
    assert.equal(verified.length, RELEASE_PACKAGES.length);
    verified.forEach(({ archive }) => {
      assert.ok(archive.entryCount >= 4);
      assert.match(archive.inventorySha256, /^[0-9a-f]{64}$/u);
    });
  });
});

void test("uses the bounded in-process tar inspector instead of caller PATH", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      createTarball(directory, id, {
        manifest: {
          ...baseManifest(id, canaryVersion),
          version: canaryVersion,
        },
      });
    });
    const previousPath = process.env.PATH;
    process.env.PATH = directory;
    try {
      assert.equal(
        verifyNpmTarballs({ directory, version: canaryVersion }).length,
        RELEASE_PACKAGES.length,
      );
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });
  assertMetadataEntryBound();
});

/** @param {string} directory @param {(id: string) => TarballConfigure | undefined} [configure] */
const makeCanaryTarballs = (directory, configure) => {
  RELEASE_PACKAGES.forEach(({ id }) => {
    const packageConfigure = configure?.(id);
    createTarball(directory, id, {
      ...(packageConfigure === undefined
        ? {}
        : { configure: packageConfigure }),
      manifest: {
        ...baseManifest(id, canaryVersion),
        version: canaryVersion,
      },
    });
  });
};

void test("rejects symlink archive entries", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/protocol"
        ? (packageDirectory) => {
            symlinkSync("index.js", join(packageDirectory, "dist/link.js"));
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /unsupported tar entry type/u,
    );
  });
});

void test("rejects extra archive entries", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/protocol"
        ? (packageDirectory) => {
            writeFileSync(join(packageDirectory, "secret.txt"), "secret\n");
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /unexpected path package\/secret\.txt/u,
    );
  });
});

void test("rejects an archive without the licence file", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/protocol"
        ? (packageDirectory) => {
            rmSync(join(packageDirectory, "LICENSE"));
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /missing required file package\/LICENSE/u,
    );
  });
});

void test("the six published packages name the licence and carry the repository's licence text", () => {
  const licence = readFileSync(join(repositoryRoot, "LICENSE"), "utf8");
  RELEASE_PACKAGES.forEach(({ directory }) => {
    assert.equal(
      readFileSync(join(repositoryRoot, directory, "LICENSE"), "utf8"),
      licence,
      `${directory}/LICENSE is a copy of the root LICENSE`,
    );
    const manifest = readJson(join(repositoryRoot, directory, "package.json"));
    assert.equal(manifest.license, "MIT", directory);
  });
});

void test("rejects sensitive package README content", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/protocol"
        ? (packageDirectory) => {
            writeFileSync(
              join(packageDirectory, "README.md"),
              "accidental npm_abcdefghijklmnopqrstuvwxyz1234567890\n",
            );
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /package\/README\.md contains an npm access token/u,
    );
  });
});

void test("rejects sensitive packed guidance", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/cli"
        ? (packageDirectory) => {
            writeFileSync(
              join(packageDirectory, "guidance/maia-cli/SKILL.md"),
              "accidental github_pat_abcdefghijklmnopqrstuvwxyz1234567890\n",
            );
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /guidance\/maia-cli\/SKILL\.md contains a GitHub access token/u,
    );
  });
});

/**
 * Packs the canary tarballs with `value` in the protocol package's README
 * and asserts the check names `kind` at line 3, never the value.
 * @param {string} kind @param {string} value @param {string} term
 */
const assertPackedClassRejected = (kind, value, term) => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/protocol"
        ? (packageDirectory) => {
            writeFileSync(
              join(packageDirectory, "README.md"),
              `# Protocol\n\nseen at ${value}\n`,
            );
          }
        : undefined,
    );
    assert.throws(
      () =>
        verifyNpmTarballs({ directory, terms: [term], version: canaryVersion }),
      (error) =>
        error instanceof Error &&
        error.message.endsWith(
          `package/README.md contains a ${kind} (line 3).`,
        ) &&
        !error.message.includes(value),
      kind,
    );
  });
};

void test("rejects each class of private data in a packed README, naming the class alone", () => {
  const term = "zeta-fixture-private";
  assertPackedClassRejected(
    "user-home path",
    ["", "home", "fixture-account", "x"].join("/"),
    term,
  );
  assertPackedClassRejected(
    "private address",
    ["10", "20", "30", "40"].join("."),
    term,
  );
  assertPackedClassRejected(
    "private hostname",
    `https://${["db", "internal"].join(".")}/v1`,
    term,
  );
  assertPackedClassRejected("private term", term, term);
});

void test("accepts the six current canary package READMEs", () => {
  RELEASE_PACKAGES.forEach(({ directory, id }) => {
    const readme = readFileSync(
      join(repositoryRoot, directory, "README.md"),
      "utf8",
    );
    assertPublicMarkdown(readme, `${id} README`);
    assertPortableLinks(readme, `${id} README`);
  });
});

void test("rejects a packed README link that resolves in a source checkout alone", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === "@maiaos/node"
        ? (packageDirectory) => {
            writeFileSync(
              join(packageDirectory, "README.md"),
              "# Node\n\nSee [install](../../docs/getting-started/install.mdx).\n",
            );
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /package\/README\.md links to \.\.\/\.\.\/docs\/getting-started\/install\.mdx \(line 3\), which resolves in a source checkout alone/u,
    );
  });
});

void test("accepts a README link that is absolute or an anchor, and skips fenced and inline code", () => {
  const portable = [
    "[site](https://maia-os.vllnt.com/en/docs)",
    "[mail](mailto:security@example.com)",
    "[below](#links)",
    "[ref]: https://github.com/vllnt/maia",
    '<a href="https://github.com/vllnt/maia">repo</a>',
    "```md\n[local](./docs/index.mdx)\n```",
    "```md\n```text\n[local](./docs/index.mdx)\n```",
    "Write `[guide](./x.md)` in local docs only.",
    "Call `handlers[key](value)` here.",
    'Avoid `<a href="./x.md">` in a package README.',
    "Quote ``a `[b](./c)` d`` whole.",
    "[note]`code`(not-a-link)",
    "`code`[ref]: ./x.md",
    "<https://example.com/?src=local>",
    "See https://example.com/?utm_source=x&src=readme for details.",
    "<a data-href=./x.md>x</a>",
    '<a data-href="./x.md">x</a>',
    '<img data-src="./x.png">',
    "<img data-src=./x.png>",
    "Use src=local for testing.",
  ].join("\n\n");
  assertPortableLinks(portable, "portable");
});

/**
 * README inputs that link inside a source checkout alone, with the target and
 * the line the error names once a two-line title precedes them.
 * @type {ReadonlyArray<readonly [string, string, number]>}
 */
const checkoutOnlyLinks = [
  ["[guide](./AGENTS.md)", "./AGENTS.md", 3],
  ["[docs]: docs/index.mdx", "docs/index.mdx", 3],
  ['<img src="assets/logo.png">', "assets/logo.png", 3],
  ["[spaced]( <../README.md> )", "../README.md", 3],
  ["```sh\na\nb\n```\n\n[after](./LICENSE)", "./LICENSE", 8],
  ["<a href=./x.md>x</a>", "./x.md", 3],
  ["<a HREF='./x.md'>x</a>", "./x.md", 3],
  ['<IMG SRC="./logo.png">', "./logo.png", 3],
  [`<a href="./it's.md">x</a>`, "./it's.md", 3],
  ["`[a](./b)`\n\n[after](./LICENSE)", "./LICENSE", 5],
  ["``` `a` ```\n\n[between](./x.md)\n\n``` `b` ```", "./x.md", 5],
  ["[`@maiaos/node`]: ../../docs/install.mdx", "../../docs/install.mdx", 3],
  ['<a title="t"\n  href = "./x.md">x</a>', "./x.md", 4],
  ['<img alt="a" src="https://example.com/a.png" href="./x.md">', "./x.md", 3],
  ["Text `open\r\n\r\n[local](./x.md)\r\n\r\nUse `code` here.", "./x.md", 5],
];

void test("names a README link that resolves in a source checkout alone, and its line", () => {
  checkoutOnlyLinks.forEach(([markdown, target, line]) => {
    assert.throws(
      () => {
        assertPortableLinks(`# Title\n\n${markdown}\n`, "local");
      },
      (error) =>
        error instanceof Error &&
        error.message.startsWith(
          `local links to ${target} (line ${String(line)})`,
        ),
      markdown,
    );
  });
});

void test("rejects common public Markdown credential forms", () => {
  [
    ["xoxb", "1234567890", "secretvalue"].join("-"),
    `AIza${"a".repeat(35)}`,
    `sk_live_${"a".repeat(24)}`,
    "/Users/alice",
    "/Users/Alice Smith",
    "C:\\Users\\alice",
    "-----BEGIN DSA PRIVATE KEY-----",
    "-----BEGIN ENCRYPTED PRIVATE KEY-----",
  ].forEach((credential) => {
    assert.throws(() => {
      assertPublicMarkdown(`accidental ${credential}\n`, "fixture");
    }, /fixture contains/u);
  });
});

/** @param {string} file @param {(helper: string) => void} change @param {RegExp} message */
const assertNodeArchiveRejected = (file, change, message) => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === nodePackage
        ? (packageDirectory) => {
            change(join(packageDirectory, "dist/bin", file));
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      message,
    );
  });
};

processHostTargets
  .flatMap((target) => [`maia-process-host-${target}`, `maia-screen-${target}`])
  .forEach((file) => {
    void test(`rejects a non-executable ${file}`, () => {
      assertNodeArchiveRejected(
        file,
        (helper) => {
          chmodSync(helper, 0o644);
        },
        new RegExp(`${file} is not mode 755`, "u"),
      );
    });
  });

["maia-process-host-linux-x64", "maia-screen-linux-x64"].forEach((file) => {
  void test(`rejects a Node archive without ${file}`, () => {
    assertNodeArchiveRejected(
      file,
      (helper) => {
        rmSync(helper);
      },
      new RegExp(`missing required file package/dist/bin/${file}\\.$`, "u"),
    );
  });
});

void test("rejects a Node archive with the darwin-arm64 process host but without its screen sidecar", () => {
  assertNodeArchiveRejected(
    "maia-screen-darwin-arm64",
    (helper) => {
      rmSync(helper);
    },
    /missing required file package\/dist\/bin\/maia-screen-darwin-arm64/u,
  );
});

/** The Node package as a release carries it: these hosts packed and listed, no others. @param {readonly string[]} targets */
const carryingOnly = (targets) => (/** @type {string} */ packageDirectory) => {
  const binaryDirectory = join(packageDirectory, "dist/bin");
  processHostTargets
    .filter((target) => !targets.includes(target))
    .forEach((target) => {
      rmSync(join(binaryDirectory, `maia-process-host-${target}`));
      rmSync(join(binaryDirectory, `maia-screen-${target}`));
    });
  writeNodeReleaseManifest(binaryDirectory, targets);
};

/** @param {string} id */
const linuxOnlyNode = (id) =>
  id === nodePackage ? carryingOnly(["linux-x64"]) : undefined;

/** @param {string} directory */
const verifiedNode = (directory) => {
  const node = verifyNpmTarballs({ directory, version: canaryVersion }).find(
    ({ id }) => id === nodePackage,
  );
  assert.ok(node);
  return node;
};

/** @param {(packageDirectory: string) => void} configure @param {RegExp} message */
const assertNodeConfigurationRejected = (configure, message) => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === nodePackage ? configure : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      message,
    );
  });
};

void test("accepts the local panel build inside the Node archive", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory);
    const { entries } = inspectNpmTarball(
      join(directory, `maiaos-node-${canaryVersion}.tgz`),
    );
    assert.deepEqual(
      entries
        .filter(({ path }) => path.startsWith("package/dist/bin/panel/"))
        .map(({ path }) => path)
        .filter((path) => path.includes("."))
        .toSorted(),
      [
        "package/dist/bin/panel/assets/index-abc123.css",
        "package/dist/bin/panel/assets/index-abc123.js",
        "package/dist/bin/panel/index.html",
      ],
    );
    assert.equal(verifiedNode(directory).id, nodePackage);
  });
});

void test("rejects a Node archive without the local panel page", () => {
  assertNodeConfigurationRejected((packageDirectory) => {
    rmSync(join(packageDirectory, "dist/bin/panel"), {
      force: true,
      recursive: true,
    });
  }, /missing required file package\/dist\/bin\/panel\/index\.html/u);
});

void test("rejects a packed Node manifest that kept the build-only panel", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      createTarball(directory, id, {
        manifest: {
          ...baseManifest(id, canaryVersion),
          ...(id === nodePackage
            ? { devDependencies: { [panelPackage]: canaryVersion } }
            : {}),
          version: canaryVersion,
        },
      });
    });
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /references unknown package @maiaos\/panel/u,
    );
  });
});

void test("accepts a Node archive with both process hosts and records them", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory);
    const { processHosts } = /** @type {{ processHosts?: string[] }} */ (
      verifiedNode(directory)
    );
    assert.deepEqual(processHosts, ["darwin-arm64", "linux-x64"]);
    assert.equal(
      describeNodeProcessHosts(processHosts ?? []),
      "@maiaos/node carries process hosts: darwin-arm64, linux-x64",
    );
  });
});

void test("accepts a Node archive with the linux-x64 process host alone and says why", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, linuxOnlyNode);
    const { processHosts } = /** @type {{ processHosts?: string[] }} */ (
      verifiedNode(directory)
    );
    assert.deepEqual(processHosts, ["linux-x64"]);
    assert.equal(
      describeNodeProcessHosts(processHosts ?? []),
      "@maiaos/node carries process hosts: linux-x64 (darwin-arm64 not built: no macOS runner configured)",
    );
  });
});

void test("rejects a Node archive without the darwin-arm64 process host when its release manifest lists it", () => {
  assertNodeConfigurationRejected((packageDirectory) => {
    rmSync(join(packageDirectory, "dist/bin/maia-process-host-darwin-arm64"));
  }, /carries process hosts linux-x64 but its release manifest lists darwin-arm64, linux-x64/u);
});

void test("rejects a Node archive that carries a process host its release manifest does not list", () => {
  assertNodeConfigurationRejected((packageDirectory) => {
    writeNodeReleaseManifest(join(packageDirectory, "dist/bin"), ["linux-x64"]);
  }, /carries process hosts darwin-arm64, linux-x64 but its release manifest lists linux-x64/u);
});

void test("rejects a Node archive that carries a screen sidecar without its target's process host", () => {
  assertNodeConfigurationRejected((packageDirectory) => {
    carryingOnly(["linux-x64"])(packageDirectory);
    const sidecar = join(packageDirectory, "dist/bin/maia-screen-darwin-arm64");
    writeFileSync(sidecar, "helper\n", "utf8");
    chmodSync(sidecar, 0o755);
  }, /carries screen sidecars darwin-arm64, linux-x64 but process hosts linux-x64/u);
});

void test("rejects a Node archive without its release manifest", () => {
  assertNodeConfigurationRejected((packageDirectory) => {
    rmSync(join(packageDirectory, "dist/bin/maia-node.release.json"));
  }, /missing required file package\/dist\/bin\/maia-node\.release\.json/u);
});

/** @param {string} directory */
const runVerifyCli = (directory) =>
  spawnSync(
    process.execPath,
    [
      join(repositoryRoot, "scripts/release/npm-packages.mjs"),
      "verify",
      "--directory",
      directory,
      "--version",
      canaryVersion,
    ],
    { encoding: "utf8" },
  );

void test("prints the process hosts the Node archive carries and keeps the result on stdout", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, linuxOnlyNode);
    const result = runVerifyCli(directory);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stderr,
      "@maiaos/node carries process hosts: linux-x64 (darwin-arm64 not built: no macOS runner configured)\n",
    );
    const verified =
      /** @type {{ packages: Array<{ id: string; processHosts?: string[] }> }} */ (
        JSON.parse(result.stdout)
      );
    assert.deepEqual(
      verified.packages.find(({ id }) => id === nodePackage)?.processHosts,
      ["linux-x64"],
    );
  });
});

/** The environment without the npm and pnpm settings the test runner inherits. */
const environmentWithoutNpmConfig = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^p?npm_config_/iu.test(name),
    ),
  );

/**
 * Packs a Node package whose build placed the linux-x64 host and screen
 * sidecar alone and the panel build, under the real `files` and `publishConfig`, and returns the
 * mode of every packed file by path.
 * @param {string} root
 */
const packNodeWithLinuxHost = (root) => {
  const source = join(root, "node");
  const output = join(root, "packed");
  mkdirSync(join(source, "dist/bin"), { recursive: true });
  ["maia-process-host-linux-x64", "maia-screen-linux-x64"].forEach((name) => {
    const helper = join(source, "dist/bin", name);
    writeFileSync(helper, "helper\n");
    chmodSync(helper, 0o700);
  });
  writePanelFixtureFiles(join(source, "dist/bin"));
  const { files, publishConfig } = readJson(
    join(repositoryRoot, "services/node/package.json"),
  );
  writeJson(join(source, "package.json"), {
    files,
    name: "@maiaos/node",
    packageManager: "pnpm@11.20.0",
    publishConfig,
    version: "1.0.0",
  });
  const result = spawnSync("pnpm", ["pack", "--pack-destination", output], {
    cwd: source,
    encoding: "utf8",
    env: environmentWithoutNpmConfig(),
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const { entries } = inspectNpmTarball(join(output, "maiaos-node-1.0.0.tgz"));
  return Object.fromEntries(entries.map(({ mode, path }) => [path, mode]));
};

void test("packs the Node package with the hosts the build placed, though it lists both, and the panel build", () => {
  withTemporary((root) => {
    const modes = packNodeWithLinuxHost(root);
    assert.equal(modes["package/dist/bin/maia-process-host-linux-x64"], 0o755);
    assert.equal(modes["package/dist/bin/maia-screen-linux-x64"], 0o755);
    assert.equal(
      "package/dist/bin/maia-process-host-darwin-arm64" in modes,
      false,
    );
    assert.equal("package/dist/bin/maia-screen-darwin-arm64" in modes, false);
    assert.equal(modes["package/dist/bin/panel/index.html"], 0o644);
    assert.equal(modes["package/dist/bin/panel/assets/index-abc123.js"], 0o644);
  });
});

void test("rejects a Node archive without the bundle the launcher loads", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === nodePackage
        ? (packageDirectory) => {
            rmSync(join(packageDirectory, "dist/bin", nodeBundleFiles.main));
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /missing required file package\/dist\/bin\/maia-node-main\.mjs/u,
    );
  });
});

void test("lists every packed process host and screen sidecar as an executable file of the Node package", () => {
  const manifest = readJson(join(repositoryRoot, "services/node/package.json"));
  assert.deepEqual(
    manifest.publishConfig,
    {
      access: "public",
      executableFiles: [...NODE_PROCESS_HOST_FILES, ...NODE_SCREEN_FILES],
    },
    "services/node/package.json publishConfig",
  );
  assert.deepEqual(
    NODE_PROCESS_HOST_FILES,
    processHostTargets.map((target) => `dist/bin/maia-process-host-${target}`),
  );
  assert.deepEqual(
    NODE_SCREEN_FILES,
    processHostTargets.map((target) => `dist/bin/maia-screen-${target}`),
  );
  assert.deepEqual(
    [...NODE_PACKAGE_EXECUTABLE_FILES],
    [...NODE_PROCESS_HOST_FILES, ...NODE_SCREEN_FILES],
  );
});

void test("rejects library files in the executable-only Node archive", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === nodePackage
        ? (packageDirectory) => {
            writeFileSync(
              join(packageDirectory, "dist/index.js"),
              "export {};\n",
            );
          }
        : undefined,
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /unexpected path package\/dist\/index\.js/u,
    );
  });
});

void test("rejects a library export in the Node manifest", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      const manifest = /** @type {JsonObject} */ ({
        ...baseManifest(id, canaryVersion),
        version: canaryVersion,
      });
      if (id === nodePackage) manifest.exports = packageExports(id);
      createTarball(directory, id, { manifest });
    });
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /maiaos-node-0\.1\.0-canary\.42\.tgz has the wrong exports or bin contract/u,
    );
  });
});

/** @param {(manifest: JsonObject) => void} change @param {RegExp} expected */
const rejectsSdkManifest = (change, expected) => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      const manifest = /** @type {JsonObject} */ ({
        ...baseManifest(id, canaryVersion),
        version: canaryVersion,
      });
      if (id === sdkPackage) change(manifest);
      createTarball(directory, id, { manifest });
    });
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      expected,
    );
  });
};

void test("rejects a packed publishConfig that reconfigures npm", () => {
  rejectsSdkManifest((manifest) => {
    manifest.publishConfig = Object.fromEntries([
      ["access", "public"],
      ["https-proxy", "http://127.0.0.1:9"],
    ]);
  }, /publishConfig declares public access and executable files, nothing else/u);
});

void test("rejects a packed manifest that names its own dist-tag", () => {
  rejectsSdkManifest((manifest) => {
    manifest.tag = "latest";
  }, /declares a dist-tag of its own/u);
});

void test("rejects traversal archive entries", () => {
  withTemporary((directory) => {
    makeCanaryTarballs(directory);
    const tarballPath = join(directory, `maiaos-protocol-${canaryVersion}.tgz`);
    rewriteTarEntryPath(
      tarballPath,
      "package/dist/index.js",
      "package/../escape.js",
    );
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /unsafe archive path/u,
    );
  });
});

void test("rejects unknown Maia dependencies in packed manifests", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      const manifest = /** @type {JsonObject} */ ({
        ...baseManifest(id, canaryVersion),
        version: canaryVersion,
      });
      if (id === sdkPackage) {
        manifest.dependencies = Object.fromEntries([
          ["@maiaos/unowned", canaryVersion],
        ]);
      }
      createTarball(directory, id, { manifest });
    });
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /unknown package @maiaos\/unowned/u,
    );
  });
});

void test("rejects a tarball symlink", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      createTarball(directory, id, {
        manifest: {
          ...baseManifest(id, canaryVersion),
          version: canaryVersion,
        },
      });
    });
    const file = `maiaos-protocol-${canaryVersion}.tgz`;
    renameSync(join(directory, file), join(directory, `${file}.real`));
    symlinkSync(`${file}.real`, join(directory, file));
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /bounded regular file/u,
    );
  });
});

void test("rejects string lifecycle scripts and local dependency references", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      const manifest = /** @type {JsonObject} */ ({
        ...baseManifest(id, canaryVersion),
        version: canaryVersion,
      });
      if (id === "@maiaos/cli") manifest.scripts = { postpack: "echo unsafe" };
      if (id === sdkPackage) {
        manifest.dependencies = Object.fromEntries([
          [protocolPackage, "workspace:*"],
        ]);
      }
      createTarball(directory, id, { manifest });
    });
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /lifecycle script postpack|local dependency @maiaos\/protocol/u,
    );
  });
});

void test("rejects lifecycle keys with non-string values", () => {
  withTemporary((directory) => {
    RELEASE_PACKAGES.forEach(({ id }) => {
      const manifest = /** @type {JsonObject} */ ({
        ...baseManifest(id, canaryVersion),
        version: canaryVersion,
      });
      if (id === "@maiaos/cli") manifest.scripts = { preprepare: false };
      createTarball(directory, id, { manifest });
    });
    assert.throws(
      () => verifyNpmTarballs({ directory, version: canaryVersion }),
      /lifecycle script preprepare/u,
    );
  });
});

void test("expects the export and bin contracts the canary package manifests declare", () => {
  RELEASE_PACKAGES.forEach(({ directory, id }) => {
    const manifest = /** @type {JsonObject} */ (
      JSON.parse(
        readFileSync(join(repositoryRoot, directory, "package.json"), "utf8"),
      )
    );
    const expected = expectedPackedEntryPoints(id);
    assert.deepEqual(manifest.exports, expected.exports, `${id} exports`);
    assert.deepEqual(manifest.bin, expected.bin, `${id} bin`);
  });
});

void test("finds every npm credential in an environment", () => {
  assert.deepEqual(
    ambientCredentials({
      ["HOME"]: "/home/runner",
      ["NODE_AUTH_TOKEN"]: "x",
      ["npm_config_//registry.npmjs.org/:_password"]: "x",
      ["npm_config__authToken"]: "x",
      ["NPM_CONFIG_REGISTRY"]: "https://registry.npmjs.org/",
      ["NPM_TOKEN"]: "x",
    }),
    [
      "NODE_AUTH_TOKEN",
      "npm_config_//registry.npmjs.org/:_password",
      "npm_config__authToken",
      "NPM_TOKEN",
    ],
  );
});

/**
 * Adds `@maiaos/cli` at the release version to one dependency field of the
 * packed Node manifest. @param {string} field
 */
const nodeDependingOnCli =
  (field) => (/** @type {string} */ packageDirectory) => {
    const path = join(packageDirectory, "package.json");
    const manifest = readJson(path);
    writeJson(path, {
      ...manifest,
      [field]: { ["@maiaos/cli"]: canaryVersion },
    });
  };

void test("rejects a Node that depends on the CLI at run time, and allows it as a development dependency", () => {
  ["dependencies", "optionalDependencies", "peerDependencies"].forEach(
    (field) => {
      assertNodeConfigurationRejected(
        nodeDependingOnCli(field),
        new RegExp(`lists @maiaos/cli in ${field}`, "u"),
      );
    },
  );
  withTemporary((directory) => {
    makeCanaryTarballs(directory, (id) =>
      id === nodePackage ? nodeDependingOnCli("devDependencies") : undefined,
    );
    assert.equal(
      verifyNpmTarballs({ directory, version: canaryVersion }).length,
      RELEASE_PACKAGES.length,
    );
  });
});

void test("rejects a Node without the CLI bundle of the same release beside its own", () => {
  ["maia.mjs", "maia.NOTICES.txt", "maia.cdx.json"].forEach((name) => {
    assertNodeConfigurationRejected(
      (packageDirectory) => {
        rmSync(join(packageDirectory, "dist/bin", name));
      },
      new RegExp(
        `missing required file package/dist/bin/${name.replaceAll(".", "\\.")}`,
        "u",
      ),
    );
    assertNodeConfigurationRejected(
      (packageDirectory) => {
        writeFileSync(join(packageDirectory, "dist/bin", name), "older\n");
      },
      new RegExp(
        `@maiaos/node dist/bin/${name.replaceAll(".", "\\.")} differs from the @maiaos/cli one`,
        "u",
      ),
    );
  });
});
