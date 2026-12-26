import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { URL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

import {
  collectNativeArtifacts,
  verifyReleaseManifest,
} from "./native-release-artifacts.mjs";
import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "./standalone-executable.mjs";
import { parsePayloadSizes } from "./standalone-payload.mjs";

/** @param {string} content */
const sha256 = (content) => createHash("sha256").update(content).digest("hex");

/** @param {string} path */
const sha256File = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/** @param {string} root @param {string} artifactPath @param {Record<string, unknown>} artifact */
const refreshArtifactIdentity = (root, artifactPath, artifact) =>
  artifact.path === artifactPath
    ? {
        ...artifact,
        bytes: statSync(join(root, artifactPath)).size,
        sha256: sha256File(join(root, artifactPath)),
      }
    : artifact;

/** @param {string} dependencyVersion */
const makeProject = (dependencyVersion) => {
  const root = mkdtempSync(join(tmpdir(), "maia-executable-test-"));
  const dependency = join(root, "node_modules", "alias");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(dependency, { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "@maiaos/tool-test", version: "0.0.0" })}\n`,
  );
  writeFileSync(
    join(root, "src", "bin.ts"),
    'import { answer } from "alias";\nprocess.stdout.write(String(answer));\n',
  );
  writeFileSync(
    join(dependency, "package.json"),
    `${JSON.stringify({
      license: "MIT",
      main: "index.js",
      name: "@maiaos/tool-test",
      type: "module",
      version: dependencyVersion,
    })}\n`,
  );
  writeFileSync(join(dependency, "index.js"), "export const answer = 42;\n");
  writeFileSync(join(dependency, "LICENSE"), "MIT test license\n");
  return root;
};

/** @typedef {Partial<import("./standalone-executable.mjs").StandaloneExecutableInput>} BuildOverrides */
/** @typedef {Readonly<{ artifactPath: string; buildMetadataPath: string; missingReleaseEvidence: ReadonlyArray<string>; runtimeNotice: string }>} NativeArtifactFixture */
/** @typedef {(metadata: Record<string, unknown>) => Record<string, unknown>} MetadataUpdate */

const missingMacosReleaseEvidence = [
  "macos-application-signature",
  "macos-hardened-runtime-helper-signature",
  "macos-notarization",
  "macos-stapling",
  "protected-install-boundary",
];

/** @param {string} root @param {BuildOverrides} [overrides] */
const buildProject = (root, overrides = {}) =>
  buildStandaloneExecutable({
    artifactName: "tool-test",
    displayName: "Tool Test",
    embeddedVersionIdentifier: "TOOL_TEST_VERSION",
    entryPoint: "src/bin.ts",
    generatorPath: "scripts/lib/release/standalone-executable.test.mjs",
    packageDirectory: root,
    repositoryRoot: root,
    ...overrides,
  });

/** @param {string} artifactBody @param {string} sourceBody @param {1 | 2 | 3} [protocolVersion] */
const nativeBuildMetadata = (
  artifactBody,
  sourceBody,
  protocolVersion = 1,
) => ({
  artifact: {
    bytes: Buffer.byteLength(artifactBody),
    path: "dist/bin/maia-process-host-darwin-arm64",
    sha256: sha256(artifactBody),
  },
  compiler: {
    flags: ["-std=c17", "native/process-host/common.c"],
    identity: "Test clang 1.0",
    path: "/usr/bin/clang",
    sdkPath: "/Test.sdk",
    sdkVersion: "1.0",
  },
  protocolVersion,
  releaseQualified: false,
  runtimeDependencies: ["/usr/lib/libSystem.B.dylib"],
  schemaVersion: "maia.native-process-host-build/v1",
  signing: { state: "missing_release_signature" },
  source: {
    files: Object.fromEntries([
      ["native/process-host/common.c", sha256(sourceBody)],
    ]),
    revision: "a".repeat(40),
  },
  targetTriple: "darwin-arm64",
});

/** @param {string} artifactBody @param {string} sourceBody */
const windowsNativeBuildMetadata = (artifactBody, sourceBody) => {
  const metadata = nativeBuildMetadata(artifactBody, sourceBody);
  return {
    ...metadata,
    artifact: {
      ...metadata.artifact,
      path: "dist/bin/maia-process-host-win32-x64.exe",
    },
    runtimeDependencies: ["KERNEL32.dll"],
    targetTriple: "win32-x64",
  };
};

/** @param {string} root @param {ReadonlyArray<string>} [missingReleaseEvidence] @param {1 | 2 | 3} [protocolVersion] @returns {NativeArtifactFixture} */
const makeNativeArtifact = (
  root,
  missingReleaseEvidence = ["macos-hardened-runtime-helper-signature"],
  protocolVersion = 1,
) => {
  const output = join(root, "dist", "bin");
  const sourceDirectory = join(root, "native", "process-host");
  const artifactPath = join(output, "maia-process-host-darwin-arm64");
  const buildMetadataPath = `${artifactPath}.build.json`;
  const artifactBody = "native artifact fixture\n";
  const sourceBody = "int main(void) { return 0; }\n";
  mkdirSync(output, { recursive: true });
  mkdirSync(sourceDirectory, { recursive: true });
  writeFileSync(artifactPath, artifactBody);
  writeFileSync(join(sourceDirectory, "common.c"), sourceBody);
  writeFileSync(
    buildMetadataPath,
    `${JSON.stringify(
      nativeBuildMetadata(artifactBody, sourceBody, protocolVersion),
    )}\n`,
  );
  return {
    artifactPath,
    buildMetadataPath,
    missingReleaseEvidence,
    runtimeNotice: "No third-party compiler runtime is bundled.",
  };
};

/** @param {string} root @param {1 | 2 | 3} protocolVersion @param {ReadonlyArray<string>} [missingReleaseEvidence] */
const buildNativeRelease = async (
  root,
  protocolVersion,
  missingReleaseEvidence = ["macos-hardened-runtime-helper-signature"],
) => {
  const nativeArtifact = makeNativeArtifact(
    root,
    missingReleaseEvidence,
    protocolVersion,
  );
  await buildProject(root, {
    nativeArtifacts: [nativeArtifact],
    releaseManifestName: "tool-test.release.json",
  });
  return nativeArtifact;
};

/** @param {string} root @param {NativeArtifactFixture} nativeArtifact */
const collectNativeArtifact = (root, nativeArtifact) =>
  collectNativeArtifacts({
    nativeArtifacts: [nativeArtifact],
    outputDirectory: join(root, "dist", "bin"),
    repositoryRoot: root,
  });

/** @param {NativeArtifactFixture} nativeArtifact @param {MetadataUpdate} update */
const updateNativeBuildMetadata = (nativeArtifact, update) => {
  const metadata = /** @type {Record<string, unknown>} */ (
    JSON.parse(readFileSync(nativeArtifact.buildMetadataPath, "utf8"))
  );
  writeFileSync(
    nativeArtifact.buildMetadataPath,
    `${JSON.stringify(update(metadata))}\n`,
  );
};

/** @param {number} protocolVersion */
const assertUnsupportedProtocolVersion = (protocolVersion) => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    updateNativeBuildMetadata(nativeArtifact, (metadata) => ({
      ...metadata,
      protocolVersion,
    }));
    assert.throws(
      () => collectNativeArtifact(root, nativeArtifact),
      /Native protocol version is invalid/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @type {MetadataUpdate} */
const mixNativeMetadataLayouts = (metadata) => ({
  ...metadata,
  legacyProtocolVersion: 1,
  protocolVersion: 3,
});

/** @type {MetadataUpdate} */
const removeV2CompilerField = (metadata) => {
  const compiler = /** @type {Record<string, unknown>} */ (metadata.compiler);
  const { sdkVersion: _sdkVersion, ...incompleteCompiler } = compiler;
  return {
    ...metadata,
    compiler: incompleteCompiler,
    protocolVersion: 3,
  };
};

/** @type {MetadataUpdate} */
const removeV1SourceField = (metadata) => {
  const source = /** @type {Record<string, unknown>} */ (metadata.source);
  const { revision: _revision, ...incompleteSource } = source;
  return {
    ...metadata,
    protocolVersion: 1,
    source: incompleteSource,
  };
};

/** @param {MetadataUpdate} update */
const assertRejectedMetadataLayout = (update) => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    updateNativeBuildMetadata(nativeArtifact, update);
    assert.throws(() => collectNativeArtifact(root, nativeArtifact));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root */
const makeWindowsNativeArtifact = (root) => {
  const sourceDirectory = join(root, "native", "process-host");
  const artifactPath = join(
    root,
    "dist",
    "bin",
    "maia-process-host-win32-x64.exe",
  );
  const buildMetadataPath = `${artifactPath}.build.json`;
  const artifactBody = "windows native artifact fixture\n";
  const sourceBody = "int main(void) { return 0; }\n";
  mkdirSync(join(root, "dist", "bin"), { recursive: true });
  mkdirSync(sourceDirectory, { recursive: true });
  writeFileSync(artifactPath, artifactBody);
  writeFileSync(join(sourceDirectory, "common.c"), sourceBody);
  writeFileSync(
    buildMetadataPath,
    `${JSON.stringify(windowsNativeBuildMetadata(artifactBody, sourceBody))}\n`,
  );
  return {
    artifactPath,
    buildMetadataPath,
    missingReleaseEvidence: ["windows-helper-authenticode-signature"],
    runtimeNotice: "The Windows candidate remains unqualified.",
  };
};

/** @param {string} root */
const makeLinuxNativeArtifact = (root) => {
  const sourceDirectory = join(root, "native", "process-host");
  const artifactPath = join(root, "dist", "bin", "maia-process-host-linux-x64");
  const buildMetadataPath = `${artifactPath}.build.json`;
  const artifactBody = "linux native artifact fixture\n";
  const sourceBody = "int main(void) { return 0; }\n";
  const metadata = nativeBuildMetadata(artifactBody, sourceBody, 3);
  mkdirSync(join(root, "dist", "bin"), { recursive: true });
  mkdirSync(sourceDirectory, { recursive: true });
  writeFileSync(artifactPath, artifactBody);
  writeFileSync(join(sourceDirectory, "common.c"), sourceBody);
  writeFileSync(
    buildMetadataPath,
    `${JSON.stringify({
      ...metadata,
      artifact: {
        ...metadata.artifact,
        path: "dist/bin/maia-process-host-linux-x64",
      },
      runtimeDependencies: ["libc.so.6"],
      targetTriple: "linux-x64",
    })}\n`,
  );
  return {
    artifactPath,
    buildMetadataPath,
    missingReleaseEvidence: ["linux-helper-release-signature"],
    runtimeNotice: "Only the system C library is linked.",
  };
};

/** @param {string} output */
const readNativeComponent = (output) => {
  const sbom = /** @type {Record<string, unknown>} */ (
    JSON.parse(readFileSync(join(output, "tool-test.cdx.json"), "utf8"))
  );
  return /** @type {Array<Record<string, unknown>>} */ (sbom.components).find(
    (component) => component.name === "maia-process-host-darwin-arm64",
  );
};

/** @param {{ nativeArtifacts: readonly Readonly<{ artifact: { role: string }; buildMetadata: { role: string }; protocolVersion: number; signingState: string; sourceRevision: string; targetTriple: string }>[] }} manifest */
const assertVerifiedNativeIdentity = (manifest) => {
  const [nativeArtifact] = manifest.nativeArtifacts;
  assert.equal(nativeArtifact?.artifact.role, "native-helper");
  assert.equal(nativeArtifact?.buildMetadata.role, "native-build-metadata");
  assert.ok(
    nativeArtifact?.protocolVersion === 1 ||
      nativeArtifact?.protocolVersion === 2 ||
      nativeArtifact?.protocolVersion === 3,
  );
  assert.equal(nativeArtifact?.signingState, "missing_release_signature");
  assert.equal(nativeArtifact?.sourceRevision, "a".repeat(40));
  assert.equal(nativeArtifact?.targetTriple, "darwin-arm64");
};

/** @param {string} root @param {ReadonlyArray<string>} [missingReleaseEvidence] */
const assertNativeReleaseEvidence = (
  root,
  missingReleaseEvidence = ["macos-hardened-runtime-helper-signature"],
) => {
  const output = join(root, "dist", "bin");
  const nativeComponent = readNativeComponent(output);
  assert.equal(nativeComponent?.type, "file");
  assert.deepEqual(nativeComponent?.hashes, [
    { alg: "SHA-256", content: sha256("native artifact fixture\n") },
  ]);
  assert.match(
    readFileSync(join(output, "tool-test.NOTICES.txt"), "utf8"),
    /Native artifact notices[\s\S]*missing_release_signature[\s\S]*libSystem/u,
  );
  const manifest = verifyReleaseManifest(
    join(output, "tool-test.release.json"),
    root,
  );
  assert.equal(manifest.artifactCount, 7);
  assert.ok(manifest.boundArtifactBytes > 0);
  assert.deepEqual(manifest.missingReleaseEvidence, missingReleaseEvidence);
  assert.equal(manifest.nativeArtifactCount, 1);
  assertVerifiedNativeIdentity(manifest);
  assert.equal(manifest.releaseQualified, false);
};

/** @param {string} root @param {string} artifactPath */
const refreshManifestArtifact = (root, artifactPath) => {
  const manifestPath = join(root, "dist", "bin", "tool-test.release.json");
  const manifest = /** @type {Record<string, unknown>} */ (
    JSON.parse(readFileSync(manifestPath, "utf8"))
  );
  const artifacts = /** @type {Array<Record<string, unknown>>} */ (
    manifest.artifacts
  ).map((artifact) => refreshArtifactIdentity(root, artifactPath, artifact));
  const boundArtifactBytes = artifacts.reduce(
    (total, artifact) => total + Number(artifact.bytes),
    0,
  );
  writeFileSync(
    manifestPath,
    `${JSON.stringify({
      ...manifest,
      artifacts,
      footprint: {
        .../** @type {Record<string, unknown>} */ (manifest.footprint),
        boundArtifactBytes,
      },
    })}\n`,
  );
};

/** @param {string} root @param {NativeArtifactFixture} nativeArtifact @param {MetadataUpdate} update */
const updateBoundNativeBuildMetadata = (root, nativeArtifact, update) => {
  updateNativeBuildMetadata(nativeArtifact, update);
  refreshManifestArtifact(
    root,
    "dist/bin/maia-process-host-darwin-arm64.build.json",
  );
};

/** @param {string} root @param {(properties: Array<Record<string, unknown>>) => Array<Record<string, unknown>>} update */
const updateBoundNativeSbomProperties = (root, update) => {
  const sbomPath = join(root, "dist", "bin", "tool-test.cdx.json");
  const sbom = /** @type {Record<string, unknown>} */ (
    JSON.parse(readFileSync(sbomPath, "utf8"))
  );
  const components = /** @type {Array<Record<string, unknown>>} */ (
    sbom.components
  ).map((component) => {
    if (component.name !== "maia-process-host-darwin-arm64") return component;
    return {
      ...component,
      properties: update(
        /** @type {Array<Record<string, unknown>>} */ (component.properties),
      ),
    };
  });
  writeFileSync(sbomPath, `${JSON.stringify({ ...sbom, components })}\n`);
  refreshManifestArtifact(root, "dist/bin/tool-test.cdx.json");
};

/** @param {string} root */
const verifyBuiltReleaseManifest = (root) =>
  verifyReleaseManifest(
    join(root, "dist", "bin", "tool-test.release.json"),
    root,
  );

/** @param {1 | 2 | 3} protocolVersion @param {MetadataUpdate} update */
const assertRejectedBoundNativeMetadata = async (protocolVersion, update) => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = await buildNativeRelease(root, protocolVersion);
    updateBoundNativeBuildMetadata(root, nativeArtifact, update);
    assert.throws(
      () => verifyBuiltReleaseManifest(root),
      /native build metadata binding is invalid/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root @param {string} digest */
const replaceSbomRootDigest = (root, digest) => {
  const sbomPath = join(root, "dist", "bin", "tool-test.cdx.json");
  const sbom = /** @type {Record<string, unknown>} */ (
    JSON.parse(readFileSync(sbomPath, "utf8"))
  );
  const metadata = /** @type {Record<string, unknown>} */ (sbom.metadata);
  const component = /** @type {Record<string, unknown>} */ (metadata.component);
  writeFileSync(
    sbomPath,
    `${JSON.stringify({
      ...sbom,
      metadata: {
        ...metadata,
        component: {
          ...component,
          hashes: [{ alg: "SHA-256", content: digest }],
        },
      },
    })}\n`,
  );
  refreshManifestArtifact(root, "dist/bin/tool-test.cdx.json");
};

/** @param {string} root */
const preparePiNotices = (root) => {
  const dependency = join(root, "node_modules/alias");
  writeFileSync(
    join(dependency, "package.json"),
    JSON.stringify({
      license: "MIT",
      main: "index.js",
      name: "@earendil-works/pi-coding-agent",
      version: "1.0.0",
    }),
  );
  rmSync(join(dependency, "LICENSE"));
  cpSync(
    new URL("../../release/notices", import.meta.url),
    join(root, "scripts/release/notices"),
    { recursive: true },
  );
};

void test("retains exact Pi license and provenance in generated notices", async () => {
  const root = makeProject("1.0.0");
  try {
    preparePiNotices(root);
    await buildProject(root);
    const notices = readFileSync(
      join(root, "dist/bin/tool-test.NOTICES.txt"),
      "utf8",
    );
    assert.ok(
      notices.includes(
        readFileSync(
          join(root, "scripts/release/notices/pi/1.0.0/LICENSE"),
          "utf8",
        ).trim(),
      ),
    );
    assert.match(
      notices,
      /npm gitHead and tag commit: a13d35a742c6ef8462812a28fbe1d8c8b7431c32/u,
    );
    assert.match(notices, /scripts\/release\/notices\/pi\/1\.0\.0\/LICENSE/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("compressed payload remains a standalone executable", async () => {
  const root = makeProject("1.0.0");
  try {
    await buildProject(root, { compressPayload: true });
    const executable = join(root, "dist", "bin", "tool-test.mjs");
    const result = spawnSync(process.execPath, [executable], {
      cwd: tmpdir(),
      encoding: "utf8",
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "42");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a compressed build records the loader and payload sizes the gate counts", async () => {
  const root = makeProject("1.0.0");
  try {
    await buildProject(root, { compressPayload: true });
    const executable = readFileSync(join(root, "dist", "bin", "tool-test.mjs"));
    const sizes = parsePayloadSizes(
      readFileSync(
        join(root, "dist", "bin", "tool-test.payload.meta.json"),
        "utf8",
      ),
    );
    assert.notEqual(typeof sizes, "string");
    const text = executable.toString("utf8");
    const encoded = /B\.from\("([^"]+)","base64"\)/u.exec(text)?.[1] ?? "";
    const payload = Buffer.from(encoded, "base64");
    assert.deepEqual(sizes, {
      fileBytes: executable.byteLength,
      loaderBytes: executable.byteLength - encoded.length,
      payloadBytes: payload.byteLength,
      sha256: createHash("sha256").update(executable).digest("hex"),
    });
    assert.equal(
      brotliDecompressSync(payload).toString("utf8").includes("42"),
      true,
    );
    assert.ok(payload.byteLength < encoded.length);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a plain build records no payload sizes", async () => {
  const root = makeProject("1.0.0");
  try {
    await buildProject(root, {});
    assert.equal(
      existsSync(join(root, "dist", "bin", "tool-test.payload.meta.json")),
      false,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("compressed external imports resolve from the executable, not cwd or data URL", async () => {
  const root = makeProject("1.0.0");
  try {
    writeFileSync(
      join(root, "src", "bin.ts"),
      'import { answer } from "alias"; const later = await import("alias"); process.stdout.write(String(answer + later.answer));\n',
    );
    await buildProject(root, { compressPayload: true, external: ["alias"] });
    const result = spawnSync(
      process.execPath,
      [join(root, "dist/bin/tool-test.mjs")],
      {
        cwd: tmpdir(),
        encoding: "utf8",
        maxBuffer: 65_536,
        timeout: 5000,
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "84");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("retains an aliased component that shares the root package name", async () => {
  const root = makeProject("1.0.0");
  try {
    await buildProject(root);
    const sbom =
      /** @type {{ components: Array<{ name: string; version: string }> }} */ (
        JSON.parse(
          readFileSync(join(root, "dist", "bin", "tool-test.cdx.json"), "utf8"),
        )
      );
    assert.equal(
      sbom.components.some(
        (component) =>
          component.name === "@maiaos/tool-test" &&
          component.version === "1.0.0",
      ),
      true,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects a bundled component that collides with the root identity", async () => {
  const root = makeProject("0.0.0");
  try {
    await assert.rejects(buildProject(root), /ambiguous component identities/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * A third-party package another bundler put into the package, as the Node's
 * build ships the panel's. Returns the path of its one source file.
 * @param {string} root @param {boolean} withNotice
 */
const addBundledPackage = (root, withNotice) => {
  const directory = join(root, "node_modules", "panel-lib");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify({ license: "MIT", name: "panel-lib", version: "2.0.0" })}\n`,
  );
  writeFileSync(join(directory, "index.js"), "export {};\n");
  if (withNotice) {
    writeFileSync(join(directory, "LICENSE"), "Panel library license\n");
  }
  return join(directory, "index.js");
};

void test("puts the packages another bundler put into the package in the notices and the SBOM", async () => {
  const root = makeProject("1.0.0");
  try {
    await buildProject(root, {
      bundledInputs: [addBundledPackage(root, true)],
    });
    const output = join(root, "dist", "bin");
    assert.match(
      readFileSync(join(output, "tool-test.NOTICES.txt"), "utf8"),
      /panel-lib 2\.0\.0[\s\S]*Panel library license/u,
    );
    const sbom =
      /** @type {{ components: Array<{ name: string; properties: Array<{ value: string }>; version: string }> }} */ (
        JSON.parse(readFileSync(join(output, "tool-test.cdx.json"), "utf8"))
      );
    const component = sbom.components.find(({ name }) => name === "panel-lib");
    assert.equal(component?.version, "2.0.0");
    assert.equal(
      component?.properties.some(({ value }) => value === "third-party"),
      true,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects a package another bundler put into the package without a notice", async () => {
  const root = makeProject("1.0.0");
  try {
    await assert.rejects(
      buildProject(root, { bundledInputs: [addBundledPackage(root, false)] }),
      /panel-lib does not ship a license or notice file/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("binds a canary override without relabeling third-party components", async () => {
  const root = makeProject("1.0.0");
  try {
    const packageVersionOverride = "0.1.0-canary.42";
    await buildProject(root, { packageVersionOverride });
    const sbom =
      /** @type {{ components: Array<{ name: string; version: string }>; metadata: { component: { version: string } } }} */ (
        JSON.parse(
          readFileSync(join(root, "dist", "bin", "tool-test.cdx.json"), "utf8"),
        )
      );
    assert.equal(sbom.metadata.component.version, packageVersionOverride);
    assert.equal(
      sbom.components.some(
        (component) =>
          component.name === "@maiaos/tool-test" &&
          component.version === "1.0.0",
      ),
      true,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("binds an exact release version override", async () => {
  const root = makeProject("1.0.0");
  try {
    const version = "0.1.0-canary.1";
    await buildProject(root, { packageVersionOverride: version });
    const sbom =
      /** @type {{ metadata: { component: { version: string } } }} */ (
        JSON.parse(
          readFileSync(join(root, "dist", "bin", "tool-test.cdx.json"), "utf8"),
        )
      );
    assert.equal(sbom.metadata.component.version, version);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects an unbounded package-version override", async () => {
  const root = makeProject("1.0.0");
  try {
    await assert.rejects(
      buildProject(root, { packageVersionOverride: "0.2.0" }),
      /D-202/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("embeds a canary release version and nothing else", () => {
  ["0.1.0-canary.192"].forEach((version) => {
    assert.equal(
      npmPackageVersionOverrideFromEnvironment({
        ["MAIA_RELEASE_VERSION"]: version,
      }),
      version,
    );
  });
  [
    "0.1.0",
    "0.1.0-rc.1",
    "0.1.0-nightly.20261023.1",
    "0.1.0-canary.0",
    "0.1.0-canary.01",
    "0.1.0-canary.61321b2.42.1",
  ].forEach((version) => {
    assert.throws(
      () =>
        npmPackageVersionOverrideFromEnvironment({
          ["MAIA_RELEASE_VERSION"]: version,
        }),
      TypeError,
      version,
    );
  });
  assert.equal(npmPackageVersionOverrideFromEnvironment({}), undefined);
});

void test("requires an exact manifest Node version when embedding its identity", async () => {
  const root = makeProject("1.0.0");
  try {
    const buildWithRuntime = () =>
      buildProject(root, {
        embeddedNodeVersionIdentifier: "TOOL_TEST_NODE_VERSION",
      });
    await assert.rejects(buildWithRuntime(), /exact embedded Node version/u);
    writeFileSync(
      join(root, "package.json"),
      `${JSON.stringify({
        engines: { node: ">=24.19.0" },
        name: "@maiaos/tool-test",
        version: "0.0.0",
      })}\n`,
    );
    await assert.rejects(buildWithRuntime(), /exact embedded Node version/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} output */
const assertLauncherManifest = (output) => {
  const manifest =
    /** @type {{ application: { path: string }, artifacts: Array<{ path: string; role: string }> }} */ (
      JSON.parse(readFileSync(join(output, "tool-test.release.json"), "utf8"))
    );
  assert.equal(manifest.application.path, "dist/bin/tool-test.mjs");
  assert.deepEqual(
    manifest.artifacts.filter(({ role }) => role === "application-main"),
    [
      {
        bytes: statSync(join(output, "tool-test-main.mjs")).size,
        path: "dist/bin/tool-test-main.mjs",
        role: "application-main",
        sha256: sha256File(join(output, "tool-test-main.mjs")),
      },
    ],
  );
};

void test("a launcher starts the bundle and the manifest binds both files", async () => {
  const root = makeProject("1.0.0");
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(
      join(root, "scripts", "launcher.mjs"),
      'await import("./tool-test-main.mjs");\n',
    );
    await buildProject(root, {
      launcher: "scripts/launcher.mjs",
      releaseManifestName: "tool-test.release.json",
    });
    const output = join(root, "dist", "bin");
    const result = spawnSync(
      process.execPath,
      [join(output, "tool-test.mjs")],
      {
        cwd: tmpdir(),
        encoding: "utf8",
      },
    );
    assert.equal(result.stdout, "42");
    assertLauncherManifest(output);
    verifyReleaseManifest(join(output, "tool-test.release.json"), root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} root the panel build at dist/bin/panel, as a Node build places it */
const writePanelBuild = (root) => {
  const panel = join(root, "dist", "bin", "panel");
  mkdirSync(join(panel, "assets"), { recursive: true });
  writeFileSync(join(panel, "index.html"), "<!doctype html>");
  writeFileSync(join(panel, "assets", "index-abc123.js"), "export {};");
  writeFileSync(join(panel, "assets", "index-abc123.css"), "body{}");
};

/**
 * The artifacts a built release manifest lists.
 * @param {string} root
 */
const listedArtifacts = (root) => {
  const manifest =
    /** @type {{ artifacts: Array<{ bytes: number; path: string; role: string; sha256: string }> }} */ (
      JSON.parse(
        readFileSync(
          join(root, "dist", "bin", "tool-test.release.json"),
          "utf8",
        ),
      )
    );
  return manifest.artifacts;
};

void test("the manifest binds each file of the panel build under the panel role, and the verifier accepts it", async () => {
  const root = makeProject("1.0.0");
  try {
    writePanelBuild(root);
    await buildProject(root, {
      panelDirectory: "dist/bin/panel",
      releaseManifestName: "tool-test.release.json",
    });
    const output = join(root, "dist", "bin");
    const panel = listedArtifacts(root).filter(({ role }) => role === "panel");
    assert.deepEqual(
      panel.map(({ path }) => path),
      [
        "dist/bin/panel/assets/index-abc123.css",
        "dist/bin/panel/assets/index-abc123.js",
        "dist/bin/panel/index.html",
      ],
    );
    panel.forEach((artifact) => {
      assert.equal(artifact.sha256, sha256File(join(root, artifact.path)));
    });
    // 3 panel files beside the bundle, source map, metafile, notices and SBOM.
    assert.equal(
      verifyReleaseManifest(join(output, "tool-test.release.json"), root)
        .artifactCount,
      8,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a manifest built without a panel lists none and still verifies", async () => {
  const root = makeProject("1.0.0");
  try {
    writePanelBuild(root);
    await buildProject(root, { releaseManifestName: "tool-test.release.json" });
    const output = join(root, "dist", "bin");
    assert.deepEqual(
      listedArtifacts(root).filter(({ role }) => role === "panel"),
      [],
    );
    verifyReleaseManifest(join(output, "tool-test.release.json"), root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("the verifier refuses a panel file whose bytes changed after the manifest was written", async () => {
  const root = makeProject("1.0.0");
  try {
    writePanelBuild(root);
    await buildProject(root, {
      panelDirectory: "dist/bin/panel",
      releaseManifestName: "tool-test.release.json",
    });
    writeFileSync(
      join(root, "dist", "bin", "panel", "assets", "index-abc123.js"),
      "export default 1;",
    );
    assert.throws(
      () => verifyBuiltReleaseManifest(root),
      /artifact identity is stale/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("binds one native helper into SBOM, notices, and the root release manifest", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    await buildProject(root, {
      nativeArtifacts: [nativeArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    assertNativeReleaseEvidence(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} output */
const readNativeComponentNames = (output) => {
  const sbom =
    /** @type {{ components: Array<{ name: string; type: string }> }} */ (
      JSON.parse(readFileSync(join(output, "tool-test.cdx.json"), "utf8"))
    );
  return sbom.components
    .filter(({ type }) => type === "file")
    .map(({ name }) => name);
};

/** @param {string} root */
const assertDarwinAndLinuxEvidence = (root) => {
  const output = join(root, "dist", "bin");
  const manifest = verifyBuiltReleaseManifest(root);
  assert.equal(manifest.nativeArtifactCount, 2);
  assert.deepEqual(
    manifest.nativeArtifacts.map(({ targetTriple }) => targetTriple),
    ["darwin-arm64", "linux-x64"],
  );
  assert.equal(manifest.artifactCount, 9);
  assert.deepEqual(manifest.missingReleaseEvidence, [
    "linux-helper-release-signature",
    "macos-hardened-runtime-helper-signature",
  ]);
  assert.deepEqual(readNativeComponentNames(output), [
    "maia-process-host-darwin-arm64",
    "maia-process-host-linux-x64",
  ]);
  assert.match(
    readFileSync(join(output, "tool-test.NOTICES.txt"), "utf8"),
    /Artifact: dist\/bin\/maia-process-host-darwin-arm64\nTarget: darwin-arm64\n[\s\S]*libSystem[\s\S]*Artifact: dist\/bin\/maia-process-host-linux-x64\nTarget: linux-x64\n[\s\S]*libc\.so\.6/u,
  );
};

void test("binds a darwin and a linux helper into one sorted manifest, SBOM and notices", async () => {
  const root = makeProject("1.0.0");
  try {
    // Linux first: the release sorts by target, not by the order given.
    const linuxArtifact = makeLinuxNativeArtifact(root);
    const darwinArtifact = makeNativeArtifact(
      root,
      ["macos-hardened-runtime-helper-signature"],
      3,
    );
    await buildProject(root, {
      nativeArtifacts: [linuxArtifact, darwinArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    assertDarwinAndLinuxEvidence(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {2 | 3} protocolVersion */
const assertProtocolRelease = async (protocolVersion) => {
  const root = makeProject("1.0.0");
  try {
    await buildNativeRelease(
      root,
      protocolVersion,
      missingMacosReleaseEvidence,
    );
    assertNativeReleaseEvidence(root, missingMacosReleaseEvidence);
    assert.equal(
      verifyBuiltReleaseManifest(root).nativeArtifacts[0]?.protocolVersion,
      protocolVersion,
    );
    const nativeComponent = readNativeComponent(join(root, "dist", "bin"));
    assert.ok(nativeComponent);
    const properties = /** @type {Array<Record<string, unknown>>} */ (
      nativeComponent.properties
    );
    const protocolProperties = properties.filter(
      ({ name }) => name === "maia:protocol-version",
    );
    assert.deepEqual(protocolProperties, [
      { name: "maia:protocol-version", value: String(protocolVersion) },
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("accepts an exact protocol-v2 native helper release manifest", () =>
  assertProtocolRelease(2));

// The Node's process-host builds write protocol 3 (services/node/scripts).
void test("accepts an exact protocol-v3 native helper release manifest", () =>
  assertProtocolRelease(3));

void test("rejects unsupported native helper protocol versions", () => {
  [0, 4].forEach(assertUnsupportedProtocolVersion);
});

void test("rejects mixed and incomplete native helper metadata layouts", () => {
  [
    mixNativeMetadataLayouts,
    removeV2CompilerField,
    removeV1SourceField,
  ].forEach(assertRejectedMetadataLayout);
});

void test("rejects unsupported, mixed, and incomplete protocol metadata during release verification", async () => {
  /** @type {ReadonlyArray<readonly [1 | 2 | 3, MetadataUpdate]>} */
  const cases = [
    [
      2,
      (metadata) => ({
        ...metadata,
        protocolVersion: 4,
      }),
    ],
    [2, mixNativeMetadataLayouts],
    [2, removeV2CompilerField],
    [1, removeV1SourceField],
  ];
  await Promise.all(
    cases.map(([protocolVersion, update]) =>
      assertRejectedBoundNativeMetadata(protocolVersion, update),
    ),
  );
});

void test("rejects mismatched or mixed SBOM protocol identities", async () => {
  const root = makeProject("1.0.0");
  try {
    await buildNativeRelease(root, 2);
    updateBoundNativeSbomProperties(root, (properties) =>
      properties.map((property) =>
        property.name === "maia:protocol-version"
          ? { ...property, value: "1" }
          : property,
      ),
    );
    assert.throws(
      () => verifyBuiltReleaseManifest(root),
      /native SBOM component is incomplete/u,
    );

    updateBoundNativeSbomProperties(root, (properties) => [
      ...properties,
      { name: "maia:protocol-version", value: "2" },
    ]);
    assert.throws(
      () => verifyBuiltReleaseManifest(root),
      /native SBOM component is incomplete/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("binds the required .exe suffix for a Windows native helper", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeWindowsNativeArtifact(root);
    await buildProject(root, {
      nativeArtifacts: [nativeArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    const manifest = verifyReleaseManifest(
      join(root, "dist", "bin", "tool-test.release.json"),
      root,
    );
    assert.equal(manifest.nativeArtifactCount, 1);
    assert.deepEqual(manifest.missingReleaseEvidence, [
      "windows-helper-authenticode-signature",
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects stale native artifact evidence before bundling", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    writeFileSync(nativeArtifact.artifactPath, "replaced artifact\n");
    await assert.rejects(
      buildProject(root, { nativeArtifacts: [nativeArtifact] }),
      /does not match the artifact/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("never promotes an unqualified helper without missing release evidence", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root, []);
    await assert.rejects(
      buildProject(root, { nativeArtifacts: [nativeArtifact] }),
      /qualification evidence is inconsistent/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects a symlinked native artifact before bundling", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    rmSync(nativeArtifact.artifactPath);
    symlinkSync(
      join(root, "native", "process-host", "common.c"),
      nativeArtifact.artifactPath,
    );
    await assert.rejects(
      buildProject(root, { nativeArtifacts: [nativeArtifact] }),
      /Native artifact is invalid/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects an internally consistent manifest whose SBOM omits the helper", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    await buildProject(root, {
      nativeArtifacts: [nativeArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    const sbomPath = join(root, "dist", "bin", "tool-test.cdx.json");
    const sbom = /** @type {Record<string, unknown>} */ (
      JSON.parse(readFileSync(sbomPath, "utf8"))
    );
    const components = /** @type {Array<Record<string, unknown>>} */ (
      sbom.components
    ).filter(({ name }) => name !== "maia-process-host-darwin-arm64");
    writeFileSync(sbomPath, `${JSON.stringify({ ...sbom, components })}\n`);
    refreshManifestArtifact(root, "dist/bin/tool-test.cdx.json");
    assert.throws(
      () =>
        verifyReleaseManifest(
          join(root, "dist", "bin", "tool-test.release.json"),
          root,
        ),
      /native SBOM component set is incomplete/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects an SBOM rooted in a different application digest", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    await buildProject(root, {
      nativeArtifacts: [nativeArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    replaceSbomRootDigest(root, "b".repeat(64));
    assert.throws(
      () =>
        verifyReleaseManifest(
          join(root, "dist", "bin", "tool-test.release.json"),
          root,
        ),
      /release SBOM root identity is invalid/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects recomputed metadata that claims native release qualification", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    await buildProject(root, {
      nativeArtifacts: [nativeArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    const metadata = /** @type {Record<string, unknown>} */ (
      JSON.parse(readFileSync(nativeArtifact.buildMetadataPath, "utf8"))
    );
    writeFileSync(
      nativeArtifact.buildMetadataPath,
      `${JSON.stringify({ ...metadata, releaseQualified: true })}\n`,
    );
    refreshManifestArtifact(
      root,
      "dist/bin/maia-process-host-darwin-arm64.build.json",
    );
    const manifestPath = join(root, "dist", "bin", "tool-test.release.json");
    assert.throws(
      () => verifyReleaseManifest(manifestPath, root),
      /native build metadata binding is invalid/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects a recomputed v1 manifest that claims release qualification", async () => {
  const root = makeProject("1.0.0");
  try {
    const nativeArtifact = makeNativeArtifact(root);
    await buildProject(root, {
      nativeArtifacts: [nativeArtifact],
      releaseManifestName: "tool-test.release.json",
    });
    const manifestPath = join(root, "dist", "bin", "tool-test.release.json");
    const manifest = /** @type {Record<string, unknown>} */ (
      JSON.parse(readFileSync(manifestPath, "utf8"))
    );
    writeFileSync(
      manifestPath,
      `${JSON.stringify({
        ...manifest,
        release: { missingEvidence: [], qualified: true },
      })}\n`,
    );
    assert.throws(
      () => verifyReleaseManifest(manifestPath, root),
      /release manifest qualification is invalid/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
