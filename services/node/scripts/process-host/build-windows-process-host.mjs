import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { env } from "node:process";
import { fileURLToPath, URL } from "node:url";

const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const sourcePaths = [
  resolve(packageDirectory, "native/process-host/common.c"),
  resolve(packageDirectory, "native/process-host/windows-command-line.c"),
  resolve(packageDirectory, "native/process-host/windows.c"),
];
const provenancePaths = [
  ...sourcePaths,
  resolve(packageDirectory, "native/process-host/protocol.h"),
  resolve(packageDirectory, "native/process-host/windows-command-line.h"),
];
const nativeBuildSchemaVersion = "maia.native-process-host-build/v1";
const sourceRevisionPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const unsafeBatchPathPattern = /["\r\n&|<>^]/u;
const vswhereArguments = [
  "-latest",
  "-products",
  "*",
  "-requires",
  "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
  "-property",
  "installationPath",
];

/**
 * @typedef {{
 *   compilerPath: string,
 *   dependencyToolPath: string,
 *   environment: NodeJS.ProcessEnv,
 *   sdkPath: string,
 *   sdkVersion: string,
 * }} CompilerIdentity
 */

/** @param {string} executable @param {readonly string[]} arguments_ @param {NodeJS.ProcessEnv} environment */
const run = (executable, arguments_, environment) => {
  const result = spawnSync(executable, arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: environment,
    maxBuffer: 4 * 1024 * 1024,
    shell: false,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `Windows process-host build command failed: ${(result.stderr || result.stdout).trim()}`,
      { cause: result.error },
    );
  }
  return result.stdout.trim();
};

const requireWindowsX64 = () => {
  if (platform() !== "win32" || arch() !== "x64") {
    throw new Error(
      "The win32-x64 process host must be built on a real win32-x64 host.",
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

/** @param {string} path @returns {Promise<readonly [string, string]>} */
const sourceFileDigest = async (path) => [
  repositoryPath(path),
  await sha256(path),
];

const sourceFileDigests = async () =>
  Object.fromEntries(
    await Promise.all(provenancePaths.map((path) => sourceFileDigest(path))),
  );

/** @param {string} output @returns {NodeJS.ProcessEnv} */
const parseEnvironment = (output) => {
  /** @type {Array<readonly [string, string]>} */
  const entries = output.split(/\r?\n/u).flatMap((line) => {
    const separator = line.indexOf("=");
    return separator > 0
      ? /** @type {Array<readonly [string, string]>} */ ([
          [line.slice(0, separator), line.slice(separator + 1)],
        ])
      : [];
  });
  return Object.fromEntries(entries);
};

/** @param {string} executable @param {NodeJS.ProcessEnv} environment */
const resolveFromPath = (executable, environment) => {
  const where = join(
    environment.SystemRoot ?? "C:\\Windows",
    "System32",
    "where.exe",
  );
  const path = run(where, [executable], environment)
    .split(/\r?\n/u)
    .find((entry) => entry !== "");
  if (path === undefined) {
    throw new Error(`The Windows ${executable} tool is unavailable.`);
  }
  return path;
};

const visualStudioInstallation = () => {
  const programFiles = env["ProgramFiles(x86)"];
  if (programFiles === undefined || unsafeBatchPathPattern.test(programFiles)) {
    throw new Error("The Visual Studio installer path is unavailable.");
  }
  const vswhere = join(
    programFiles,
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  const installationPath = run(vswhere, vswhereArguments, env);
  if (
    installationPath === "" ||
    unsafeBatchPathPattern.test(installationPath)
  ) {
    throw new Error("A trusted Visual Studio C17 toolchain is unavailable.");
  }
  return installationPath;
};

/** @param {string} installationPath */
const activateCompilerEnvironment = (installationPath) => {
  const developerCommand = join(
    installationPath,
    "Common7",
    "Tools",
    "VsDevCmd.bat",
  );
  const commandInterpreter =
    env.ComSpec ?? join(env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
  const activated = run(
    commandInterpreter,
    [
      "/d",
      "/s",
      "/c",
      `call "${developerCommand}" -no_logo -arch=x64 -host_arch=x64 >nul && set`,
    ],
    env,
  );
  return parseEnvironment(activated);
};

/** @param {NodeJS.ProcessEnv} environment */
const windowsSdkIdentity = (environment) => {
  const sdkPath = environment.WindowsSdkDir;
  const sdkVersion = environment.WindowsSDKVersion?.replace(/[\\/]$/u, "");
  if (sdkPath === undefined || sdkVersion === undefined || sdkVersion === "") {
    throw new Error("The Windows SDK identity is unavailable.");
  }
  return { sdkPath, sdkVersion };
};

/** @returns {CompilerIdentity} */
const resolveCompiler = () => {
  const environment = activateCompilerEnvironment(visualStudioInstallation());
  const compilerPath = resolveFromPath("cl.exe", environment);
  const dependencyToolPath = resolveFromPath("dumpbin.exe", environment);
  const { sdkPath, sdkVersion } = windowsSdkIdentity(environment);
  return {
    compilerPath,
    dependencyToolPath,
    environment,
    sdkPath,
    sdkVersion,
  };
};

/** @param {string} objectDirectory @param {string} outputPath */
const compilerFlags = (objectDirectory, outputPath) => [
  "/nologo",
  "/std:c17",
  "/O2",
  "/W4",
  "/WX",
  "/sdl",
  "/GS",
  "/guard:cf",
  "/MT",
  "/Brepro",
  "/DUNICODE",
  "/D_UNICODE",
  `/Fo${objectDirectory}${sep}`,
  ...sourcePaths,
  `/Fe${outputPath}`,
  "/link",
  "/DYNAMICBASE",
  "/NXCOMPAT",
  "/HIGHENTROPYVA",
  "/GUARD:CF",
  "/CETCOMPAT",
  "/INCREMENTAL:NO",
  "/OPT:REF",
  "/OPT:ICF",
  "bcrypt.lib",
  "psapi.lib",
];

/** @typedef {{ libraries: readonly string[], objectDirectory: string, outputPath: string, sources: readonly string[] }} FixtureCompilerInput */
/** @typedef {{ compiler: CompilerIdentity, libraries: readonly string[], outputPath: string, sources: readonly string[] }} FixtureBuildInput */

const hardenedFixtureLinkerFlags = [
  "/DYNAMICBASE",
  "/NXCOMPAT",
  "/HIGHENTROPYVA",
  "/GUARD:CF",
  "/CETCOMPAT",
  "/INCREMENTAL:NO",
  "/OPT:REF",
  "/OPT:ICF",
];

/** @param {FixtureCompilerInput} input */
const fixtureCompilerFlags = (input) => [
  "/nologo",
  "/std:c17",
  "/O2",
  "/W4",
  "/WX",
  "/sdl",
  "/GS",
  "/guard:cf",
  "/MT",
  "/Brepro",
  "/DUNICODE",
  "/D_UNICODE",
  `/Fo${input.objectDirectory}${sep}`,
  ...input.sources,
  `/Fe${input.outputPath}`,
  "/link",
  ...hardenedFixtureLinkerFlags,
  ...input.libraries,
];

/** @param {FixtureBuildInput} input */
const buildFixture = async (input) => {
  const objectDirectory = `${input.outputPath}.objects`;
  await rm(objectDirectory, { force: true, recursive: true });
  await mkdir(objectDirectory, { recursive: true });
  try {
    run(
      input.compiler.compilerPath,
      fixtureCompilerFlags({ ...input, objectDirectory }),
      input.compiler.environment,
    );
  } finally {
    await rm(objectDirectory, { force: true, recursive: true });
  }
};

/** @param {readonly string[]} flags @param {string} outputPath @param {string} objectDirectory */
const portableCompilerFlags = (flags, outputPath, objectDirectory) => {
  const workspacePaths = new Map(
    [...provenancePaths, outputPath].map((path) => [
      path,
      repositoryPath(path),
    ]),
  );
  return flags.map((flag) => {
    if (flag === `/Fo${objectDirectory}${sep}`) {
      return `/Fo${repositoryPath(objectDirectory)}/`;
    }
    if (flag === `/Fe${outputPath}`) {
      return `/Fe${repositoryPath(outputPath)}`;
    }
    return workspacePaths.get(flag) ?? flag;
  });
};

/** @param {string} outputPath @param {CompilerIdentity} compiler */
const runtimeDependencies = (outputPath, compiler) => {
  const output = run(
    compiler.dependencyToolPath,
    ["/nologo", "/dependents", outputPath],
    compiler.environment,
  );
  return [
    ...new Set(
      output
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => /^[A-Za-z0-9_.-]+\.dll$/iu.test(line)),
    ),
  ].toSorted((left, right) => left.localeCompare(right, "en"));
};

/** @param {NodeJS.ProcessEnv} environment */
const sourceRevision = (environment) => {
  const revision =
    env.GITHUB_SHA !== undefined && sourceRevisionPattern.test(env.GITHUB_SHA)
      ? env.GITHUB_SHA
      : run(
          resolveFromPath("git.exe", environment),
          ["rev-parse", "HEAD"],
          environment,
        );
  if (!sourceRevisionPattern.test(revision)) {
    throw new Error("The native process-host source revision is invalid.");
  }
  return revision;
};

/** @param {string} outputPath @param {string} objectDirectory @param {CompilerIdentity} compiler */
const compileProcessHost = async (outputPath, objectDirectory, compiler) => {
  await rm(objectDirectory, { force: true, recursive: true });
  await mkdir(objectDirectory, { recursive: true });
  const flags = compilerFlags(objectDirectory, outputPath);
  try {
    run(compiler.compilerPath, flags, compiler.environment);
  } finally {
    await rm(objectDirectory, { force: true, recursive: true });
  }
  return flags;
};

/** @param {CompilerIdentity} compiler */
const compilerIdentity = (compiler) => {
  const output = run(
    compiler.compilerPath,
    ["/nologo", "/?"],
    compiler.environment,
  );
  return (
    output.split(/\r?\n/u).find((line) => line.trim() !== "") ??
    "Microsoft C/C++ compiler"
  );
};

/** @param {{ compiler: CompilerIdentity; flags: readonly string[]; objectDirectory: string; outputPath: string }} input */
const buildCompilerEvidence = (input) => ({
  flags: portableCompilerFlags(
    input.flags,
    input.outputPath,
    input.objectDirectory,
  ),
  identity: compilerIdentity(input.compiler),
  path: input.compiler.compilerPath,
  sdkPath: input.compiler.sdkPath,
  sdkVersion: input.compiler.sdkVersion,
});

/** @param {CompilerIdentity} compiler */
const buildSourceEvidence = async (compiler) => ({
  files: await sourceFileDigests(),
  revision: sourceRevision(compiler.environment),
});

/** @param {{ compiler: CompilerIdentity; flags: readonly string[]; objectDirectory: string; outputPath: string }} input */
const processHostBuildMetadata = async (input) => {
  const artifactMetadata = await stat(input.outputPath);
  return {
    artifact: {
      bytes: artifactMetadata.size,
      path: repositoryPath(input.outputPath),
      sha256: await sha256(input.outputPath),
    },
    compiler: buildCompilerEvidence(input),
    protocolVersion: 3,
    releaseQualified: false,
    runtimeDependencies: runtimeDependencies(input.outputPath, input.compiler),
    schemaVersion: nativeBuildSchemaVersion,
    signing: { state: "missing_release_signature" },
    source: await buildSourceEvidence(input.compiler),
    targetTriple: "win32-x64",
  };
};

/** @param {string} outputPath */
export const buildWindowsProcessHost = async (outputPath) => {
  requireWindowsX64();
  const resolvedOutput = resolve(outputPath);
  const objectDirectory = `${resolvedOutput}.objects`;
  await mkdir(dirname(resolvedOutput), { recursive: true });
  const compiler = resolveCompiler();
  const flags = await compileProcessHost(
    resolvedOutput,
    objectDirectory,
    compiler,
  );
  const metadata = await processHostBuildMetadata({
    compiler,
    flags,
    objectDirectory,
    outputPath: resolvedOutput,
  });
  await writeFile(
    `${resolvedOutput}.build.json`,
    `${JSON.stringify(metadata, undefined, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  return metadata;
};

/** @param {string} outputPath */
export const buildWindowsProcessHostFixture = async (outputPath) => {
  requireWindowsX64();
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { recursive: true });
  const compiler = resolveCompiler();
  await buildFixture({
    compiler,
    libraries: [],
    outputPath: resolvedOutput,
    sources: [
      resolve(packageDirectory, "native/process-host/testing/windows-target.c"),
    ],
  });
  return { path: resolvedOutput, sha256: await sha256(resolvedOutput) };
};

/** @param {string} outputPath */
export const buildWindowsCommandLineFixture = async (outputPath) => {
  requireWindowsX64();
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { recursive: true });
  const compiler = resolveCompiler();
  await buildFixture({
    compiler,
    libraries: ["bcrypt.lib"],
    outputPath: resolvedOutput,
    sources: [
      resolve(packageDirectory, "native/process-host/common.c"),
      resolve(packageDirectory, "native/process-host/windows-command-line.c"),
      resolve(
        packageDirectory,
        "native/process-host/testing/windows-command-line-test.c",
      ),
    ],
  });
  run(resolvedOutput, [], compiler.environment);
  return { path: resolvedOutput, sha256: await sha256(resolvedOutput) };
};
