import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, relative, resolve, sep } from "node:path";
import { argv, env } from "node:process";
import { fileURLToPath, URL } from "node:url";

import { resolveSourceRevision } from "./bundle/source-revision.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const sourcePaths = [
  resolve(packageDirectory, "native/process-host/common.c"),
  resolve(packageDirectory, "native/process-host/darwin.c"),
];
const provenancePaths = [
  ...sourcePaths,
  resolve(packageDirectory, "native/process-host/protocol.h"),
];
const nativeBuildSchemaVersion = "maia.native-process-host-build/v1";
const gitPath = "/usr/bin/git";
const otoolPath = "/usr/bin/otool";
const xcrunPath = "/usr/bin/xcrun";

/**
 * @typedef {{ compilerPath: string; sdkPath: string; sdkVersion: string }}
 * CompilerIdentity
 */

/** @param {string} executable @param {readonly string[]} arguments_ */
const run = (executable, arguments_) => {
  const result = spawnSync(executable, arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: { ...env, ["LC_ALL"]: "C" },
    maxBuffer: 1024 * 1024,
    shell: false,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `Native process-host build command failed: ${result.stderr.trim()}`,
      { cause: result.error },
    );
  }
  return result.stdout.trim();
};

const requireDarwinArm64 = () => {
  if (platform() !== "darwin" || arch() !== "arm64") {
    throw new Error(
      "The darwin-arm64 process host must be built on a real darwin-arm64 host.",
    );
  }
};

/** @param {string} path */
const repositoryPath = (path) =>
  relative(repositoryRoot, path).split(sep).join("/");

/** @param {string} path */
const sha256 = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/**
 * @param {{ compilerPath: string; outputPath: string; sdkPath: string;
 * sources: readonly string[] }} input
 */
const compilerFlags = (input) => [
  "-std=c17",
  "-arch",
  "arm64",
  "-isysroot",
  input.sdkPath,
  "-mmacosx-version-min=14.0",
  "-O2",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-Wpedantic",
  "-Wconversion",
  "-Wsign-conversion",
  "-Wformat=2",
  "-Wshadow",
  "-Wstrict-prototypes",
  "-fstack-protector-strong",
  "-fPIE",
  "-Wl,-pie",
  "-Wl,-dead_strip",
  "-Wl,-fatal_warnings",
  ...input.sources,
  "-o",
  input.outputPath,
  // Keep the resolved compiler in the materialized argv record.
  `-DMAIA_BUILD_COMPILER_PATH="${input.compilerPath}"`,
];

const resolveCompiler = () => {
  const compilerPath = run(xcrunPath, ["--find", "clang"]);
  const sdkPath = run(xcrunPath, ["--sdk", "macosx", "--show-sdk-path"]);
  const sdkVersion = run(xcrunPath, ["--sdk", "macosx", "--show-sdk-version"]);
  return { compilerPath, sdkPath, sdkVersion };
};

/** @param {string} resolvedOutput */
const runtimeDependencies = (resolvedOutput) =>
  run(otoolPath, ["-L", resolvedOutput])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/u)[0])
    .filter((dependency) => dependency !== undefined && dependency !== "");

/** @param {readonly string[]} flags @param {string} resolvedOutput */
const portableCompilerFlags = (flags, resolvedOutput) => {
  const workspacePaths = new Map(
    [...provenancePaths, resolvedOutput].map((path) => [
      path,
      repositoryPath(path),
    ]),
  );
  return flags.map((flag) => workspacePaths.get(flag) ?? flag);
};

/** @param {string} path @returns {Promise<readonly [string, string]>} */
const sourceFileDigest = async (path) => [
  repositoryPath(path),
  await sha256(path),
];

/** @returns {Promise<Record<string, string>>} */
const sourceFileDigests = async () =>
  Object.fromEntries(
    await Promise.all(provenancePaths.map((path) => sourceFileDigest(path))),
  );

const sourceRevision = () =>
  resolveSourceRevision(env, () => run(gitPath, ["rev-parse", "HEAD"]));

/** @param {CompilerIdentity} compiler @param {readonly string[]} flags @param {string} resolvedOutput */
const compilerEvidence = (compiler, flags, resolvedOutput) => ({
  flags: portableCompilerFlags(flags, resolvedOutput),
  identity: run(compiler.compilerPath, ["--version"]).split("\n").at(0),
  path: compiler.compilerPath,
  sdkPath: compiler.sdkPath,
  sdkVersion: compiler.sdkVersion,
});

/**
 * @param {string} resolvedOutput
 * @param {CompilerIdentity} compiler
 * @param {readonly string[]} flags
 */
const buildMetadata = async (resolvedOutput, compiler, flags) => {
  const artifactMetadata = await stat(resolvedOutput);
  return {
    artifact: {
      bytes: artifactMetadata.size,
      path: repositoryPath(resolvedOutput),
      sha256: await sha256(resolvedOutput),
    },
    compiler: compilerEvidence(compiler, flags, resolvedOutput),
    protocolVersion: 3,
    releaseQualified: false,
    runtimeDependencies: runtimeDependencies(resolvedOutput),
    schemaVersion: nativeBuildSchemaVersion,
    signing: {
      state: "missing_release_signature",
    },
    source: {
      files: await sourceFileDigests(),
      revision: sourceRevision(),
    },
    targetTriple: "darwin-arm64",
  };
};

/** @param {string} outputPath */
export const buildDarwinProcessHost = async (outputPath) => {
  requireDarwinArm64();
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { mode: 0o700, recursive: true });
  const compiler = resolveCompiler();
  const flags = compilerFlags({
    compilerPath: compiler.compilerPath,
    outputPath: resolvedOutput,
    sdkPath: compiler.sdkPath,
    sources: sourcePaths,
  });
  run(compiler.compilerPath, flags);
  await chmod(resolvedOutput, 0o700);
  const metadata = await buildMetadata(resolvedOutput, compiler, flags);
  await writeFile(
    `${resolvedOutput}.build.json`,
    `${JSON.stringify(metadata, undefined, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  return metadata;
};

/** @param {string} outputPath */
export const buildDarwinProcessHostFixture = async (outputPath) => {
  requireDarwinArm64();
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { mode: 0o700, recursive: true });
  const compiler = resolveCompiler();
  const flags = compilerFlags({
    compilerPath: compiler.compilerPath,
    outputPath: resolvedOutput,
    sdkPath: compiler.sdkPath,
    sources: [
      resolve(packageDirectory, "native/process-host/testing/darwin-target.c"),
    ],
  });
  run(compiler.compilerPath, flags);
  await chmod(resolvedOutput, 0o700);
  return {
    path: resolvedOutput,
    sha256: await sha256(resolvedOutput),
  };
};

/**
 * @param {string} outputPath
 * @param {readonly string[]} sources Paths under native/process-host.
 */
const buildDarwinCTest = async (outputPath, sources) => {
  requireDarwinArm64();
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { mode: 0o700, recursive: true });
  const compiler = resolveCompiler();
  const flags = compilerFlags({
    compilerPath: compiler.compilerPath,
    outputPath: resolvedOutput,
    sdkPath: compiler.sdkPath,
    sources: sources.map((source) =>
      resolve(packageDirectory, "native/process-host", source),
    ),
  });
  run(compiler.compilerPath, flags);
  await chmod(resolvedOutput, 0o700);
  return {
    path: resolvedOutput,
    sha256: await sha256(resolvedOutput),
  };
};

/** @param {string} outputPath */
export const buildDarwinOutboundQueueFixture = (outputPath) =>
  buildDarwinCTest(outputPath, ["common.c", "testing/outbound-queue-test.c"]);

/**
 * The host test includes common.c and darwin.c itself, to script their I/O.
 * @param {string} outputPath
 */
export const buildDarwinHostTestFixture = (outputPath) =>
  buildDarwinCTest(outputPath, ["testing/darwin-host-test.c"]);

const isMain =
  argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(argv[1]);
if (isMain) {
  const outputArgumentIndex = argv.indexOf("--output");
  if (outputArgumentIndex >= 0) {
    const output = argv[outputArgumentIndex + 1];
    if (output === undefined) throw new Error("--output requires a path.");
    await buildDarwinProcessHost(output);
  }
  const fixtureOutputArgumentIndex = argv.indexOf("--fixture-output");
  if (fixtureOutputArgumentIndex >= 0) {
    const output = argv[fixtureOutputArgumentIndex + 1];
    if (output === undefined) {
      throw new Error("--fixture-output requires a path.");
    }
    await buildDarwinProcessHostFixture(output);
  }
  const queueFixtureOutputArgumentIndex = argv.indexOf(
    "--queue-fixture-output",
  );
  if (queueFixtureOutputArgumentIndex >= 0) {
    const output = argv[queueFixtureOutputArgumentIndex + 1];
    if (output === undefined) {
      throw new Error("--queue-fixture-output requires a path.");
    }
    await buildDarwinOutboundQueueFixture(output);
  }
  const hostTestOutputArgumentIndex = argv.indexOf("--host-test-output");
  if (hostTestOutputArgumentIndex >= 0) {
    const output = argv[hostTestOutputArgumentIndex + 1];
    if (output === undefined) {
      throw new Error("--host-test-output requires a path.");
    }
    await buildDarwinHostTestFixture(output);
  }
}
