import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, relative, resolve, sep } from "node:path";
import { argv, env } from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  pinnedSourceRevision,
  resolveSourceRevision,
} from "./source-revision.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const nativeDirectory = resolve(packageDirectory, "native/process-host");
const sourcePaths = ["common.c", "sha256.c", "linux.c"].map((name) =>
  resolve(nativeDirectory, name),
);
const provenancePaths = [
  ...sourcePaths,
  resolve(nativeDirectory, "protocol.h"),
  resolve(nativeDirectory, "sha256.h"),
];
const nativeBuildSchemaVersion = "maia.native-process-host-build/v1";
const compilerPath = "/usr/bin/cc";
const readelfPath = "/usr/bin/readelf";
const getconfPath = "/usr/bin/getconf";
const systemHeadersPath = "/usr/include";
const gitPath = "/usr/bin/git";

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

/** The Linux target this machine builds, or undefined off Linux. */
export const linuxProcessHostTarget = () => {
  if (platform() !== "linux") return;
  if (arch() === "x64") return "linux-x64";
  return;
};

const requireLinuxTarget = () => {
  const target = linuxProcessHostTarget();
  if (target === undefined) {
    throw new Error(
      "The Linux process host must be built on a real linux-x64 host.",
    );
  }
  return target;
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
 * Strict warnings plus the hardening the Linux check runner verifies:
 * fortified libc calls, stack protector and clash protection, CET, zeroed
 * locals, PIE, full RELRO with immediate binding and a non-executable stack.
 * @param {{ outputPath: string; sources: readonly string[] }} input
 */
const compilerFlags = (input) => [
  "-std=c17",
  "-O2",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-Wpedantic",
  "-Wconversion",
  "-Wsign-conversion",
  "-Wformat=2",
  "-Wformat-security",
  "-Wshadow",
  "-Wstrict-prototypes",
  "-Wnull-dereference",
  "-Wvla",
  "-Wcast-qual",
  "-D_FORTIFY_SOURCE=3",
  "-fstack-protector-strong",
  "-fstack-clash-protection",
  "-fcf-protection=full",
  "-ftrivial-auto-var-init=zero",
  "-fPIE",
  "-pie",
  "-Wl,-z,relro,-z,now,-z,noexecstack",
  "-Wl,--fatal-warnings",
  ...input.sources,
  "-o",
  input.outputPath,
];

/** Shared libraries the helper loads, from its dynamic section. */
/** @param {string} resolvedOutput */
const runtimeDependencies = (resolvedOutput) =>
  run(readelfPath, ["--dynamic", resolvedOutput])
    .split("\n")
    .filter((line) => line.includes("(NEEDED)"))
    .map((line) => /\[(?<library>[^\]]+)\]/u.exec(line)?.groups?.library)
    .filter((library) => library !== undefined);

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

/**
 * @param {string} resolvedOutput
 * @param {readonly string[]} flags
 * @param {string} targetTriple
 */
const buildMetadata = async (resolvedOutput, flags, targetTriple) => {
  const artifactMetadata = await stat(resolvedOutput);
  return {
    artifact: {
      bytes: artifactMetadata.size,
      path: repositoryPath(resolvedOutput),
      sha256: await sha256(resolvedOutput),
    },
    compiler: {
      flags: portableCompilerFlags(flags, resolvedOutput),
      identity: run(compilerPath, ["--version"]).split("\n").at(0),
      path: compilerPath,
      // Linux has no SDK: the system headers and C library stand in for it.
      sdkPath: systemHeadersPath,
      sdkVersion: run(getconfPath, ["GNU_LIBC_VERSION"]),
    },
    protocolVersion: 3,
    releaseQualified: false,
    runtimeDependencies: runtimeDependencies(resolvedOutput),
    schemaVersion: nativeBuildSchemaVersion,
    signing: { state: "missing_release_signature" },
    source: { files: await sourceFileDigests(), revision: sourceRevision() },
    targetTriple,
  };
};

/** @param {string} outputPath @param {readonly string[]} sources */
const compile = async (outputPath, sources) => {
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { mode: 0o700, recursive: true });
  const flags = compilerFlags({ outputPath: resolvedOutput, sources });
  run(compilerPath, flags);
  await chmod(resolvedOutput, 0o700);
  return { flags, resolvedOutput };
};

/** @param {string} outputPath */
export const buildLinuxProcessHost = async (outputPath) => {
  const targetTriple = requireLinuxTarget();
  const { flags, resolvedOutput } = await compile(outputPath, sourcePaths);
  const metadata = await buildMetadata(resolvedOutput, flags, targetTriple);
  await writeFile(
    `${resolvedOutput}.build.json`,
    `${JSON.stringify(metadata, undefined, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  return metadata;
};

/**
 * @typedef {Readonly<{
 *   artifact: Readonly<{ path: string; sha256: string }>;
 *   protocolVersion: number;
 *   source?: Readonly<{ revision?: string }>;
 *   targetTriple: string;
 * }>} PrebuiltMetadata
 */

/**
 * @param {PrebuiltMetadata} metadata
 * @param {string} sourcePath
 * @param {string} resolvedOutput
 */
const assertPrebuiltIdentity = async (metadata, sourcePath, resolvedOutput) => {
  if (
    metadata.targetTriple !== "linux-x64" ||
    metadata.protocolVersion !== 3 ||
    metadata.artifact.path !== repositoryPath(resolvedOutput) ||
    metadata.artifact.sha256 !== (await sha256(sourcePath))
  ) {
    throw new Error(
      "The prebuilt Linux process host does not match its build metadata or output path.",
    );
  }
  const pinned = pinnedSourceRevision(env);
  if (pinned !== undefined && metadata.source?.revision !== pinned) {
    throw new Error(
      `The prebuilt Linux process host was not built from the pinned release revision ${pinned}.`,
    );
  }
};

/**
 * Places a helper compiled on a linux-x64 host (`--output` at the same
 * repository path) so another machine can bundle a linux-x64 Node for a
 * remote install. The binary must match the digest in its build metadata, and
 * a release that pins `MAIA_SOURCE_REVISION` rejects a helper that another
 * commit produced; the bundle step then checks the sources against the
 * metadata too.
 * @param {string} sourcePath @param {string} outputPath
 * @returns {Promise<PrebuiltMetadata>}
 */
export const placePrebuiltLinuxProcessHost = async (sourcePath, outputPath) => {
  const resolvedOutput = resolve(outputPath);
  /** @type {PrebuiltMetadata} */
  const metadata = JSON.parse(
    await readFile(`${sourcePath}.build.json`, "utf8"),
  );
  await assertPrebuiltIdentity(metadata, sourcePath, resolvedOutput);
  await mkdir(dirname(resolvedOutput), { mode: 0o700, recursive: true });
  await copyFile(sourcePath, resolvedOutput);
  await chmod(resolvedOutput, 0o700);
  await copyFile(`${sourcePath}.build.json`, `${resolvedOutput}.build.json`);
  return metadata;
};

/** The POSIX test target the helper launches in integration tests. */
/** @param {string} outputPath */
export const buildLinuxProcessHostFixture = async (outputPath) => {
  requireLinuxTarget();
  const { resolvedOutput } = await compile(outputPath, [
    resolve(nativeDirectory, "testing/darwin-target.c"),
  ]);
  return { path: resolvedOutput, sha256: await sha256(resolvedOutput) };
};

const isMain =
  argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(argv[1]);
if (isMain) {
  const outputArgumentIndex = argv.indexOf("--output");
  if (outputArgumentIndex >= 0) {
    const output = argv[outputArgumentIndex + 1];
    if (output === undefined) throw new Error("--output requires a path.");
    await buildLinuxProcessHost(output);
  }
  const fixtureArgumentIndex = argv.indexOf("--fixture-output");
  if (fixtureArgumentIndex >= 0) {
    const output = argv[fixtureArgumentIndex + 1];
    if (output === undefined) {
      throw new Error("--fixture-output requires a path.");
    }
    await buildLinuxProcessHostFixture(output);
  }
}
