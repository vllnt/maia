import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { parse } from "yaml";

import { repositoryRoot } from "../dev/environment.mjs";

import { shippedPolicy } from "./install-policy.mjs";
import {
  assertBundledCli,
  assertInstalledAgent,
  assertInstalledProcessHost,
  assertInstalledVersions,
  assertInstalledWorker,
  emitInstallProject,
  expectedProcessResourceMode,
  explainDetectFailure,
  explainShutdownFailure,
  INSTALL_PROJECT,
  installedReleasePaths,
  parseLifecycleJson,
  pnpmInstall,
  releaseDependencies,
  runtimeDirectoryFor,
  stageTarballs,
  startInstalledNode,
  tarballSpec,
  verifyAgentsDetect,
  verifyReadyStatus,
  writeInstallProject,
} from "./installed-lifecycle.mjs";
import { RELEASE_PACKAGES, REQUIRED_PNPM_VERSION } from "./npm-packages.mjs";

/**
 * @typedef {{ bin?: Record<string, string>; exports?: Record<string, { import?: string }> }} PackageManifest
 * @typedef {{ files: { lockfile: string; packageJson: string; workspace: string }; format: string; pnpm: string }} InstallProject
 */

/** @param {string} root @param {string} name @param {string} path */
const packageFile = (root, name, path) =>
  join(root, "node_modules", "@maiaos", name, path);

/** @param {string} directory */
const manifest = (directory) =>
  /** @type {PackageManifest} */ (
    parseLifecycleJson(
      readFileSync(join(repositoryRoot, directory, "package.json"), "utf8"),
      directory,
    )
  );

void test("derives only normalized installed package entrypoints", () => {
  const root = join(process.cwd(), "fixture");
  assert.deepEqual(installedReleasePaths(root), {
    cli: packageFile(root, "cli", "dist/bin/maia.mjs"),
    node: packageFile(root, "node", "dist/bin/maia-node.mjs"),
    root,
    sdk: packageFile(root, "sdk", "dist/node/index.js"),
  });
  assert.throws(
    () => installedReleasePaths("relative"),
    /absolute and normalized/u,
  );
});

void test("expects the entrypoints the packages publish", () => {
  const paths = installedReleasePaths("/installed");
  const sdk = manifest("packages/sdk").exports?.["./node"]?.import ?? "";
  const cli = manifest("apps/cli").bin?.maia ?? "";
  const node = manifest("services/node").bin?.["maia-node"] ?? "";
  assert.equal(paths.sdk, packageFile("/installed", "sdk", sdk));
  assert.equal(paths.cli, packageFile("/installed", "cli", cli));
  assert.equal(paths.node, packageFile("/installed", "node", node));
});

void test("accepts bounded object JSON and rejects invalid lifecycle output", () => {
  assert.deepEqual(parseLifecycleJson('{"ok":true}', "fixture"), { ok: true });
  assert.throws(() => parseLifecycleJson("[]", "fixture"), /bounded JSON/u);
  assert.throws(
    () => parseLifecycleJson("not-json", "fixture"),
    /bounded JSON/u,
  );
  assert.throws(
    () => parseLifecycleJson(`{"value":"${"x".repeat(70 * 1024)}"}`, "fixture"),
    /output bound/u,
  );
});

/** @param {string} root @param {string} version @param {string} reported */
const writeInstall = (root, version, reported) => {
  RELEASE_PACKAGES.forEach(({ id }) => {
    const directory = join(root, "node_modules", id);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ name: id, version }),
    );
  });
  const { cli, node } = installedReleasePaths(root);
  [cli, node].forEach((bin) => {
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, `console.log(${JSON.stringify(reported)});\n`);
  });
};

void test("installs every public package at the release version", () => {
  const version = "0.1.0-canary.1";
  assert.deepEqual(
    releaseDependencies({ directory: undefined, version }),
    Object.fromEntries(RELEASE_PACKAGES.map(({ id }) => [id, version])),
  );
});

const agentIndex = "@maiaos/agent/dist/index.js";
const workerMain = "@maiaos/agent/dist/managed-worker/main.js";
const codingAgent = "@earendil-works/pi-coding-agent";
const piAi = "@earendil-works/pi-ai";
const piOauth = `${piAi}/bun-oauth.js`;
const piBedrock = `${piAi}/bedrock-provider.js`;
const piDeclarations = "@earendil-works/pi-codemode/declarations.js";

/**
 * The agent imports an export of a Pi package, as the real one does.
 * @param {string} providers the source of the provider list
 */
const agentSource = (providers) =>
  `import { MCP_TYPESCRIPT_PREAMBLE } from "@earendil-works/pi-codemode/declarations";
export const listMaiaAgentProviders = async () => ${providers};
`;

const workingWorker = `process.stdin.setEncoding("utf8").on("data", (lines) => {
  for (const line of lines.trim().split("\\n")) {
    const { type } = JSON.parse(line);
    if (type === "initialize") process.stdout.write('{"type":"initialized"}\\n');
    if (type === "shutdown") process.stdout.write('{"type":"shutdown.complete"}\\n');
  }
});
`;

/** @param {Record<string, unknown>} fields */
const packageType = (fields) => JSON.stringify({ ...fields, type: "module" });

/**
 * @param {string} name a Pi package, without its scope
 * @param {string} version
 * @param {Record<string, unknown>} [fields]
 */
const piManifest = (name, version, fields = {}) =>
  packageType({ ...fields, name: `@earendil-works/${name}`, version });

/** @param {string} version @param {...string} names Pi packages, without their scope */
const piVersions = (version, ...names) =>
  Object.fromEntries(names.map((name) => [`@earendil-works/${name}`, version]));

/** @param {...string} names public subpaths, each served from `<name>.js` */
const subpaths = (...names) =>
  Object.fromEntries(names.map((name) => [`./${name}`, `./${name}.js`]));

/**
 * What an install holds, as paths under `node_modules`: the agent with its Pi
 * pins, pi-coding-agent, and the Pi packages they resolve.
 * @type {ReadonlyArray<readonly [string, string]>}
 */
const workingInstall = [
  [
    "@maiaos/agent/package.json",
    packageType({
      dependencies: piVersions(
        "1.0.0",
        "pi-ai",
        "pi-codemode",
        "pi-coding-agent",
      ),
      main: "dist/index.js",
    }),
  ],
  [agentIndex, agentSource('[{ id: "p" }]')],
  [workerMain, workingWorker],
  [
    `${codingAgent}/package.json`,
    piManifest("pi-coding-agent", "1.0.0", {
      dependencies: piVersions("^1.0.0", "pi-ai", "pi-codemode"),
    }),
  ],
  [
    `${piAi}/package.json`,
    piManifest("pi-ai", "1.0.0", {
      exports: subpaths("bun-oauth", "bedrock-provider"),
    }),
  ],
  [
    piOauth,
    'import "./anthropic.js";\nexport const registerBunOAuthFlows = () => {};\n',
  ],
  [`${piAi}/anthropic.js`, "export {};\n"],
  [piBedrock, "export const bedrockProviderModule = { stream() {} };\n"],
  [
    "@earendil-works/pi-codemode/package.json",
    piManifest("pi-codemode", "1.0.0", { exports: subpaths("declarations") }),
  ],
  [piDeclarations, 'export const MCP_TYPESCRIPT_PREAMBLE = "";\n'],
];

/** @param {ReadonlyArray<readonly [string, string]>} replacements files that differ from `workingInstall` */
const agentInstall = (replacements) => {
  const root = mkdtempSync(join(tmpdir(), "maia-agent-install-"));
  new Map([...workingInstall, ...replacements]).forEach((content, path) => {
    const file = join(root, "node_modules", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  });
  return root;
};

/**
 * @param {(root: string) => unknown} check
 * @param {ReadonlyArray<readonly [string, string]>} replacements files that differ from `workingInstall`
 * @param {RegExp} [message] the failure it must report; omitted when the install works
 */
const checkInstall = async (check, replacements, message) => {
  const root = agentInstall(replacements);
  try {
    const run = async () => {
      await check(root);
    };
    await (message === undefined
      ? assert.doesNotReject(run)
      : assert.rejects(run, message));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("fails an install whose agent does not load or lists no provider", async () => {
  await checkInstall(assertInstalledAgent, []);
  await checkInstall(
    assertInstalledAgent,
    [[piDeclarations, 'export const MCP_PREAMBLE = "";\n']],
    /did not run[^]*does not provide an export named 'MCP_TYPESCRIPT_PREAMBLE'/u,
  );
  await checkInstall(
    assertInstalledAgent,
    [[agentIndex, agentSource("[]")]],
    /lists no model providers/u,
  );
});

void test("fails an install whose Pi is not one copy at the agent's pins", async () => {
  const nested = `${codingAgent}/node_modules/${piAi}/package.json`;
  const ownCopy = /pi-coding-agent resolves its own @earendil-works\/pi-ai\./u;
  await checkInstall(
    assertInstalledAgent,
    [[nested, piManifest("pi-ai", "1.3.0")]],
    ownCopy,
  );
  await checkInstall(
    assertInstalledAgent,
    [[nested, piManifest("pi-ai", "1.0.0")]],
    ownCopy,
  );
  await checkInstall(
    assertInstalledAgent,
    [[`${piAi}/package.json`, piManifest("pi-ai", "1.3.0")]],
    /@earendil-works\/pi-ai is 1\.3\.0\./u,
  );
});

void test("fails an install missing a Pi sign-in or Bedrock module", async () => {
  await checkInstall(
    assertInstalledAgent,
    [[piOauth, 'import "./github-copilot.js";\n']],
    /did not run[^]*github-copilot\.js/u,
  );
  await checkInstall(
    assertInstalledAgent,
    [[piBedrock, 'import "./bedrock-stream.js";\n']],
    /did not run[^]*bedrock-stream\.js/u,
  );
});

void test("fails an install whose worker does not initialize or shut down", async () => {
  await checkInstall(assertInstalledWorker, []);
  await checkInstall(
    assertInstalledWorker,
    [[workerMain, 'console.error("boom");\nprocess.exit(1);\n']],
    /exited before replying[^]*boom/u,
  );
  await checkInstall(
    assertInstalledWorker,
    [
      [
        workerMain,
        workingWorker.replace("shutdown.complete", "shutdown.refused"),
      ],
    ],
    /without completing/u,
  );
});

/**
 * pnpm with its own home and none of the caller's configuration.
 * @param {string} work @param {string} cwd @param {ReadonlyArray<string>} arguments_
 */
const pnpm = (work, cwd, arguments_) => {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^p?npm_config_/iu.test(name),
    ),
  );
  const result = spawnSync("pnpm", arguments_, {
    cwd,
    encoding: "utf8",
    env: {
      ...environment,
      ["HOME"]: join(work, "home"),
      ["XDG_CACHE_HOME"]: join(work, "home", "cache"),
      ["XDG_CONFIG_HOME"]: join(work, "home", "config"),
      ["XDG_DATA_HOME"]: join(work, "home", "data"),
    },
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
};

/** @param {string} cwd */
const pnpmVersion = (cwd) =>
  spawnSync("pnpm", ["--version"], { cwd, encoding: "utf8" }).stdout.trim();

/**
 * Packs a fixture `@maiaos/<name>` into `work` and returns its tarball.
 * @param {string} work @param {string} name @param {Record<string, string>} dependencies
 */
const packFixture = (work, name, dependencies) => {
  const source = join(work, name);
  mkdirSync(source);
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ dependencies, name: `@maiaos/${name}`, version: "1.0.0" }),
  );
  pnpm(work, source, ["pack", "--pack-destination", work]);
  return join(work, `maiaos-${name}-1.0.0.tgz`);
};

void test("pins every release package, and their links, to its tarball", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-pin-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const protocol = packFixture(work, "protocol", {});
  const sdk = packFixture(work, "sdk", { ["@maiaos/protocol"]: "1.0.0" });
  const root = join(work, "project");
  writeInstallProject(root, {
    ["@maiaos/protocol"]: `file:${protocol}`,
    ["@maiaos/sdk"]: `file:${sdk}`,
  });
  pnpm(work, root, ["install", "--offline", "--ignore-scripts"]);
  const installedSdk = realpathSync(packageFile(root, "sdk", "."));
  assert.ok(
    existsSync(join(dirname(installedSdk), "protocol", "package.json")),
  );
});

void test("installs one package alone with every release package still pinned to its tarball", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-alone-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const protocol = packFixture(work, "protocol", {});
  const sdk = packFixture(work, "sdk", { ["@maiaos/protocol"]: "1.0.0" });
  const root = join(work, "project");
  writeInstallProject(
    root,
    { ["@maiaos/sdk"]: `file:${sdk}` },
    {
      overrides: {
        ["@maiaos/protocol"]: `file:${protocol}`,
        ["@maiaos/sdk"]: `file:${sdk}`,
      },
    },
  );
  pnpm(work, root, ["install", "--offline", "--ignore-scripts"]);
  assert.ok(existsSync(packageFile(root, "sdk", "package.json")));
  assert.equal(existsSync(packageFile(root, "protocol", ".")), false);
  const installedSdk = realpathSync(packageFile(root, "sdk", "."));
  assert.ok(
    existsSync(join(dirname(installedSdk), "protocol", "package.json")),
  );
});

/**
 * A stand-in for the bundled CLI that answers the three probes as the real
 * one does with no Node, after `prefix`.
 */
const bundledCliSource = (prefix = "", version = "0.1.0-canary.3") => `${prefix}
const [command, ...rest] = process.argv.slice(2);
if (command === "--version") {
  console.log(${JSON.stringify(version)});
} else if (command === "mcp" && rest.includes("--worker")) {
  console.error("context.show failed (node_unavailable: no Node)");
  process.exitCode = 1;
} else if (command === "mcp") {
  process.stdin.resume();
  process.stdin.on("end", () => {
    process.stdout.write('{"jsonrpc":"2.0","id":1,"result":{}}\\n{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\\n');
  });
}
`;

void test("runs the Node's bundled CLI: version, MCP handshake and worker MCP up to its Node", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-bundled-cli-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const cli = join(work, "maia.mjs");
  const version = "0.1.0-canary.3";
  writeFileSync(cli, bundledCliSource());
  assertBundledCli(cli, version, work);
  writeFileSync(cli, bundledCliSource("", "0.1.0-canary.2"));
  assert.throws(() => {
    assertBundledCli(cli, version, work);
  }, /reported 0\.1\.0-canary\.2, not 0\.1\.0-canary\.3/u);
  writeFileSync(
    cli,
    bundledCliSource().replace('"id":2,"result":{"tools":[]}', ""),
  );
  assert.throws(() => {
    assertBundledCli(cli, version, work);
  }, /did not complete an MCP handshake/u);
  writeFileSync(cli, bundledCliSource().replace("process.exitCode = 1;", ""));
  assert.throws(() => {
    assertBundledCli(cli, version, work);
  }, /worker MCP did not reach its Node request/u);
});

void test("fails a bundled CLI that statically imports a package the Node does not install", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-bundled-cli-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const cli = join(work, "maia.mjs");
  writeFileSync(cli, bundledCliSource('import "@earendil-works/pi-tui";'));
  assert.throws(() => {
    assertBundledCli(cli, "0.1.0-canary.3", work);
  }, /reported , not 0\.1\.0-canary\.3[^]*Cannot find package '@earendil-works\/pi-tui'/u);
});

void test("names the release's pnpm in packageManager, so a newer pnpm runs it", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-pnpm-pin-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const root = join(work, "project");
  writeInstallProject(root, { ["@maiaos/protocol"]: "file:/protocol.tgz" });
  assert.ok(
    readFileSync(join(root, "package.json"), "utf8").includes(
      `"packageManager":"pnpm@${REQUIRED_PNPM_VERSION}"`,
    ),
  );
});

void test("installs by clone or copy, never a hard link the Node refuses", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-import-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const root = join(work, "project");
  writeInstallProject(root, { ["@maiaos/protocol"]: "file:/protocol.tgz" });
  assert.match(
    readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
    /^packageImportMethod: clone-or-copy$/mu,
  );
});

/**
 * The allowBuilds entries a shipped install keeps: the refusals alone.
 * @param {unknown} allowBuilds
 */
const refusals = (allowBuilds) =>
  Object.fromEntries(
    Object.entries(/** @type {Record<string, unknown>} */ (allowBuilds)).filter(
      ([, allowed]) => allowed === false,
    ),
  );

/**
 * @param {string} root a project's folder
 * @returns {Record<string, unknown>}
 */
const readWorkspace = (root) => {
  const workspace = /** @type {unknown} */ (
    parse(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"))
  );
  return /** @type {Record<string, unknown>} */ (workspace);
};

void test("the shipped install keeps every override, allowBuilds and release-age exemption of the repository", (context) => {
  // The install resolves without a lockfile and ships the lockfile it got:
  // canary.458 shipped tar 7.5.24, undici 8.10.2, minimatch 10.2.6 and
  // cross-spawn 7.0.6, each a release the repository overrides.
  const work = mkdtempSync(join(tmpdir(), "maia-policy-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const root = join(work, "project");
  const pins = { ["@maiaos/protocol"]: "file:/protocol.tgz" };
  writeInstallProject(root, pins);
  const written = readWorkspace(root);
  const repository = readWorkspace(repositoryRoot);
  const overrides = /** @type {Record<string, string>} */ (written.overrides);
  Object.entries(
    /** @type {Record<string, string>} */ (repository.overrides),
  ).forEach(([id, spec]) => {
    assert.equal(overrides[id], spec, `the shipped install drops ${id}`);
  });
  assert.equal(overrides["tar@<8.0.2"], "8.0.2");
  assert.equal(overrides["@google/genai>ws"], "8.23.0");
  assert.equal(overrides["@maiaos/protocol"], "file:/protocol.tgz");
  assert.deepEqual(written.allowBuilds, refusals(repository.allowBuilds));
  // Development tools' exemptions stay home; Maia's own packages join.
  const developmentOnly = new Set(["scriptc", "@scriptc/*", "@vllnt/*"]);
  assert.deepEqual(written.minimumReleaseAgeExclude, [
    .../** @type {ReadonlyArray<string>} */ (
      repository.minimumReleaseAgeExclude
    ).filter((pattern) => !developmentOnly.has(pattern)),
    "@maiaos/*",
  ]);
  // The owner's call: no release age on the shipped install.
  assert.equal(written.minimumReleaseAge, undefined);
});

void test("installs under umask 022 whatever the runner's umask is", async (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-umask-"));
  const recorded = join(work, "umask.txt");
  const bin = join(work, "bin");
  mkdirSync(bin);
  // A stand-in pnpm that records its own umask.
  writeFileSync(join(bin, "pnpm"), `#!/bin/sh\numask > "${recorded}"\n`, {
    mode: 0o755,
  });
  const path = process.env.PATH;
  const previous = process.umask(0o002);
  process.env.PATH = `${bin}:${path ?? ""}`;
  context.after(() => {
    process.umask(previous);
    process.env.PATH = path;
    rmSync(work, { force: true, recursive: true });
  });
  await pnpmInstall(work, 0);
  // The Node refuses a worker package that group or others can write.
  assert.equal(readFileSync(recorded, "utf8").trim(), "0022");
  assert.equal(process.umask(0o002), 0o002);
});

void test("restores the umask when the install cannot start", async (context) => {
  const previous = process.umask(0o002);
  context.after(() => {
    process.umask(previous);
  });
  await assert.rejects(pnpmInstall("a\0b", 0));
  assert.equal(process.umask(0o002), 0o002);
});

/**
 * @typedef {{ directory: string; specs: Record<string, string> }} ArtifactFixture
 */

/**
 * Packs the two fixture packages into an artifacts folder, as the build job
 * leaves its tarballs, and names the specs that point at them.
 * @param {string} work
 * @returns {ArtifactFixture}
 */
const artifactFixture = (work) => {
  const directory = join(work, "artifacts");
  mkdirSync(directory);
  [
    packFixture(work, "protocol", {}),
    packFixture(work, "sdk", { ["@maiaos/protocol"]: "1.0.0" }),
  ].forEach((tarball) => {
    copyFileSync(tarball, join(directory, basename(tarball)));
  });
  const specs = Object.fromEntries(
    ["protocol", "sdk"].map((name) => [
      `@maiaos/${name}`,
      tarballSpec(`maiaos-${name}-1.0.0.tgz`),
    ]),
  );
  return { directory, specs };
};

/**
 * @param {string} path
 * @param {ArtifactFixture} fixture
 */
const stagedProject = (path, fixture) => {
  writeInstallProject(path, fixture.specs);
  stageTarballs(path, fixture.directory);
};

/** @param {ArtifactFixture} fixture */
const emittedProject = (fixture) =>
  /** @type {InstallProject} */ (
    parseLifecycleJson(
      readFileSync(join(fixture.directory, INSTALL_PROJECT), "utf8"),
      INSTALL_PROJECT,
    )
  );

/**
 * Installs the fixture on a path other than the one that wrote the project,
 * from the three files the project asset carries, frozen, and returns the
 * project root.
 * @param {string} work
 * @param {ArtifactFixture} fixture
 */
const installFrozenElsewhere = (work, fixture) => {
  const project = join(work, "elsewhere", "project");
  const { files } = emittedProject(fixture);
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "package.json"), files.packageJson);
  writeFileSync(join(project, "pnpm-workspace.yaml"), files.workspace);
  writeFileSync(join(project, "pnpm-lock.yaml"), files.lockfile);
  stageTarballs(project, fixture.directory);
  pnpm(work, project, [
    "install",
    "--frozen-lockfile",
    "--offline",
    "--ignore-scripts",
  ]);
  return project;
};

/** @param {string} work @param {string} lockfile */
const assertPortableLockfile = (work, lockfile) => {
  assert.match(lockfile, /file:tarballs\/maiaos-sdk-1\.0\.0\.tgz/u);
  assert.match(lockfile, /integrity: sha512-/u);
  assert.equal(lockfile.includes(work), false, "no absolute path");
};

void test("emits one install project that freezes the same tree elsewhere under the pnpm that tested it", (context) => {
  const work = mkdtempSync(join(tmpdir(), "maia-lock-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const fixture = artifactFixture(work);
  const first = join(work, "first");
  stagedProject(first, fixture);
  pnpm(work, first, ["install", "--offline", "--ignore-scripts"]);
  emitInstallProject(first, fixture.directory);
  const emitted = emittedProject(fixture);
  assert.equal(emitted.format, "maia.release-project/v1");
  assert.equal(emitted.pnpm, pnpmVersion(first));
  assert.equal(
    emitted.files.packageJson,
    readFileSync(join(first, "package.json"), "utf8"),
  );
  assert.equal(
    emitted.files.workspace,
    readFileSync(join(first, "pnpm-workspace.yaml"), "utf8"),
  );
  assertPortableLockfile(work, emitted.files.lockfile);
  const project = installFrozenElsewhere(work, fixture);
  const installedSdk = realpathSync(packageFile(project, "sdk", "."));
  assert.ok(
    existsSync(join(dirname(installedSdk), "protocol", "package.json")),
  );
});

/**
 * Packs a plain package into `directory` as `<name>-2.0.0.tgz`.
 * @param {string} work @param {string} directory @param {string} name
 */
const packLeaf = (work, directory, name) => {
  const source = join(work, `${name}-source`);
  mkdirSync(source);
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ name, version: "2.0.0" }),
  );
  pnpm(work, source, ["pack", "--pack-destination", directory]);
};

/** @param {string} from a scoped package's real path @param {string} name */
const siblingVersion = (from, name) => {
  const path = join(dirname(dirname(from)), name, "package.json");
  return /** @type {{ version?: string }} */ (
    parseLifecycleJson(readFileSync(path, "utf8"), path)
  ).version;
};

/**
 * The release fixtures, with protocol on leaf 1.0.0 and sdk on twig 1.0.0,
 * beside leaf and twig 2.0.0 and no 1.0.0 of either.
 * @param {string} work
 */
const selectorFixture = (work) => {
  const directory = join(work, "artifacts");
  mkdirSync(directory);
  packLeaf(work, directory, "leaf");
  packLeaf(work, directory, "twig");
  [
    packFixture(work, "protocol", { leaf: "1.0.0" }),
    packFixture(work, "sdk", { ["@maiaos/protocol"]: "1.0.0", twig: "1.0.0" }),
  ].forEach((tarball) => {
    copyFileSync(tarball, join(directory, basename(tarball)));
  });
  return {
    directory,
    specs: {
      ["@maiaos/protocol"]: tarballSpec("maiaos-protocol-1.0.0.tgz"),
      ["@maiaos/sdk"]: tarballSpec("maiaos-sdk-1.0.0.tgz"),
    },
  };
};

void test("a shipped override by range or by parent reaches the frozen install", (context) => {
  // canary.458 shipped the releases the repository overrides by range
  // (tar@<8.0.2) and by parent (@google/genai>ws). Here neither leaf@1.0.0
  // nor twig@1.0.0 exists, so the offline install needs both overrides.
  const work = mkdtempSync(join(tmpdir(), "maia-selectors-"));
  context.after(() => {
    rmSync(work, { force: true, recursive: true });
  });
  const fixture = selectorFixture(work);
  const first = join(work, "first");
  writeInstallProject(first, fixture.specs, {
    policy: shippedPolicy({
      overrides: {
        ["@maiaos/sdk>twig"]: tarballSpec("twig-2.0.0.tgz"),
        ["leaf@<2.0.0"]: tarballSpec("leaf-2.0.0.tgz"),
      },
    }),
  });
  stageTarballs(first, fixture.directory);
  pnpm(work, first, ["install", "--offline", "--ignore-scripts"]);
  emitInstallProject(first, fixture.directory);
  const project = installFrozenElsewhere(work, fixture);
  const protocol = realpathSync(packageFile(project, "protocol", "."));
  const sdk = realpathSync(packageFile(project, "sdk", "."));
  assert.equal(siblingVersion(protocol, "leaf"), "2.0.0");
  assert.equal(siblingVersion(sdk, "twig"), "2.0.0");
});

void test("checks every installed package and the maia it runs", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-installed-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const version = "0.1.0-canary.3";
  writeInstall(root, version, version);
  assertInstalledVersions(root, version);
  writeInstall(root, version, "0.1.0-canary.9");
  assert.throws(() => {
    assertInstalledVersions(root, version);
  }, /maia reported 0\.1\.0-canary\.9/u);
  writeInstall(root, "0.1.0-canary.9", version);
  assert.throws(() => {
    assertInstalledVersions(root, version);
  }, /@maiaos\/protocol installed 0\.1\.0-canary\.9/u);
});

const darwinArm64 = { architecture: "arm64", platform: "darwin" };
const linuxX64 = { architecture: "x64", platform: "linux" };

/**
 * What `maia status --json` prints for a Node, with the fields the check reads.
 * @param {Record<string, unknown>} result
 */
const statusOutput = (result) => ({
  status: 0,
  stderr: "",
  stdout: JSON.stringify({ ok: true, result }),
});

/**
 * @param {string} [mode]
 * @param {Record<string, string>} [reason] The pressure and next step.
 */
const readyStatus = (mode, reason = {}) =>
  statusOutput({
    lifecycle: "ready",
    processResources: { capability: { mode }, ...reason },
  });

const oldKernelReason = {
  nextStep: "upgrade_kernel",
  pressure: "landlock_scoped_unavailable",
};

/**
 * @param {{ status: number; stderr: string; stdout: string }} result
 * @param {{ architecture: string; platform: string }} runtime
 * @param {RegExp} pattern
 */
const assertRejected = (result, runtime, pattern) => {
  assert.throws(() => {
    verifyReadyStatus(result, runtime, 8);
  }, pattern);
};

void test("expects the process-resource mode each platform's host provides", () => {
  assert.equal(expectedProcessResourceMode(darwinArm64), "macos_cooperative");
  assert.equal(expectedProcessResourceMode(linuxX64), "hard_containment");
});

void test("refuses a platform with no process host", () => {
  [
    { architecture: "x64", platform: "darwin" },
    { architecture: "arm64", platform: "linux" },
    { architecture: "x64", platform: "win32" },
  ].forEach((runtime) => {
    assert.throws(
      () => expectedProcessResourceMode(runtime),
      new RegExp(
        `no process host for ${runtime.platform}-${runtime.architecture}`,
        "u",
      ),
    );
    assertRejected(
      readyStatus("hard_containment"),
      runtime,
      /no process host/u,
    );
  });
});

void test("refuses a machine the installed Node carries no process host for, before it starts", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-installed-host-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const paths = installedReleasePaths(root);
  const binaries = dirname(paths.node);
  mkdirSync(binaries, { recursive: true });
  writeFileSync(join(binaries, "maia-process-host-linux-x64"), "helper\n");
  // A release built without a macOS runner: the Linux lifecycle runs, macOS
  // names the missing host.
  assertInstalledProcessHost(paths, linuxX64);
  assert.throws(() => {
    assertInstalledProcessHost(paths, darwinArm64);
  }, /carries no process host for darwin-arm64.*ships the linux-x64 host only/u);
  writeFileSync(join(binaries, "maia-process-host-darwin-arm64"), "helper\n");
  assertInstalledProcessHost(paths, darwinArm64);
  assertInstalledProcessHost(paths, linuxX64);
});

void test("accepts a ready status whose mode is the platform's", () => {
  verifyReadyStatus(readyStatus("macos_cooperative"), darwinArm64);
  verifyReadyStatus(readyStatus("hard_containment"), linuxX64, 8);
});

void test("rejects a ready status with another platform's mode", () => {
  assertRejected(
    readyStatus("hard_containment"),
    darwinArm64,
    /mode hard_containment, not macos_cooperative/u,
  );
  assertRejected(
    readyStatus("macos_cooperative"),
    linuxX64,
    /mode macos_cooperative, not hard_containment/u,
  );
});

void test("rejects a ready status whose process resources are unavailable", () => {
  [darwinArm64, linuxX64].forEach((runtime) => {
    assertRejected(
      readyStatus("unavailable"),
      runtime,
      /mode unavailable, not (?:macos_cooperative|hard_containment)/u,
    );
  });
});

void test("rejects a ready status that reports no mode", () => {
  assertRejected(
    readyStatus(),
    linuxX64,
    /mode undefined, not hard_containment/u,
  );
  assertRejected(
    statusOutput({ lifecycle: "ready" }),
    linuxX64,
    /process resources must be an object/u,
  );
  assertRejected(
    statusOutput({ lifecycle: "ready", processResources: {} }),
    linuxX64,
    /capability must be an object/u,
  );
});

/**
 * Starts a stand-in `maia-node` that runs `source`, and returns the message
 * of the error its readiness fails with.
 * @param {import("node:test").TestContext} context @param {string} source
 */
const readinessFailure = async (context, source) => {
  const root = mkdtempSync(join(tmpdir(), "maia-early-exit-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const node = join(root, "maia-node.mjs");
  writeFileSync(node, source);
  const running = startInstalledNode({ cli: "", node, root, sdk: "" });
  context.after(() => {
    running.child.stdout?.destroy();
    running.child.stderr?.destroy();
  });
  try {
    await running.ready;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  throw new Error("readiness must fail");
};

const refusal = JSON.stringify({
  error: {
    code: "configuration_invalid",
    message: "The vouch policy refuses /usr/bin/git: 3 hard links.",
  },
  ok: false,
});

void test("says why the Node exited before it was ready", async (context) => {
  const message = await readinessFailure(
    context,
    `process.stderr.write(${JSON.stringify(`${refusal}\n`)});\nprocess.exitCode = 70;\n`,
  );
  assert.match(message, /exited before readiness \(70, null\)/u);
  assert.ok(message.includes(refusal), message);
});

void test("keeps the end of a long stderr, where the cause is", async (context) => {
  const message = await readinessFailure(
    context,
    `process.stderr.write("early noise\\n".repeat(20_000));\nprocess.stderr.write(${JSON.stringify(`${refusal}\n`)});\nprocess.exitCode = 70;\n`,
  );
  assert.ok(message.includes(refusal), "the final record is kept");
  assert.ok(message.length < 8 * 1024, `${String(message.length)} characters`);
});

void test("reports the exit while a descendant still holds the pipes", async (context) => {
  const started = Date.now();
  const message = await readinessFailure(
    context,
    `import { spawn } from "node:child_process";\nspawn(process.execPath, ["-e", "setTimeout(() => {}, 6000)"], { stdio: "inherit" }).unref();\nprocess.stderr.write(${JSON.stringify(`${refusal}\n`)});\nprocess.exitCode = 70;\n`,
  );
  assert.match(message, /exited before readiness \(70, null\)/u);
  assert.ok(message.includes(refusal), message);
  assert.ok(
    Date.now() - started < 4000,
    "the report does not wait for the pipes",
  );
});

void test("shows the record a Node printed instead of readiness", async (context) => {
  const message = await readinessFailure(
    context,
    `process.stdout.write(${JSON.stringify(`${refusal}\n`)});\n`,
  );
  assert.match(message, /did not report ready/u);
  assert.ok(message.includes(refusal), message);
});

void test("rejects a status that is not a ready, authenticated node", () => {
  const notReady = statusOutput({
    lifecycle: "draining",
    processResources: { capability: { mode: "hard_containment" } },
  });
  const failed = { ...readyStatus("hard_containment"), status: 1 };
  assertRejected(notReady, linuxX64, /did not authenticate to the ready node/u);
  assertRejected(failed, linuxX64, /did not authenticate to the ready node/u);
});

/** @param {number} status @param {object} user */
const detectResult = (status, user) => ({
  status,
  stderr: "",
  stdout: JSON.stringify({
    ok: status === 0,
    result: { command: "agents.detect", result: { scopes: { user } } },
  }),
});

void test("expects the Skills scope listed where the Node contains processes", () => {
  verifyAgentsDetect(detectResult(0, { status: "ok" }), linuxX64, 6);
  verifyAgentsDetect(detectResult(0, { status: "ok" }), linuxX64, 7);
  assert.throws(() => {
    verifyAgentsDetect(
      detectResult(70, { reason: "failed", status: "unavailable" }),
      linuxX64,
      6,
    );
  }, /not ok undefined/u);
});

void test("expects the Skills scope failed on a Linux kernel below the scoped Landlock ABI", () => {
  verifyAgentsDetect(
    detectResult(70, { reason: "failed", status: "unavailable" }),
    linuxX64,
    5,
  );
  verifyAgentsDetect(
    detectResult(70, { reason: "failed", status: "unavailable" }),
    linuxX64,
    0,
  );
  assert.throws(() => {
    verifyAgentsDetect(detectResult(0, { status: "ok" }), linuxX64, 5);
  }, /not unavailable failed/u);
  assert.throws(() => {
    verifyAgentsDetect(
      detectResult(70, { reason: "unsupported", status: "unavailable" }),
      linuxX64,
      5,
    );
  }, /not unavailable failed/u);
});

void test("refuses a Linux check that has no Landlock ABI", () => {
  assert.throws(() => {
    verifyAgentsDetect(detectResult(0, { status: "ok" }), linuxX64);
  }, /needs the Landlock ABI/u);
});

void test("expects the Skills scope unsupported where the Node cannot contain them", () => {
  verifyAgentsDetect(
    detectResult(70, { reason: "unsupported", status: "unavailable" }),
    darwinArm64,
  );
  assert.throws(() => {
    verifyAgentsDetect(detectResult(0, { status: "ok" }), darwinArm64);
  }, /not unavailable unsupported/u);
});

void test("expects an unavailable mode on a Linux kernel below the scoped Landlock ABI", () => {
  verifyReadyStatus(readyStatus("unavailable", oldKernelReason), linuxX64, 5);
  verifyReadyStatus(readyStatus("hard_containment"), linuxX64, 6);
  assert.throws(() => {
    verifyReadyStatus(readyStatus("unavailable"), linuxX64, 5);
  }, /not landlock_scoped_unavailable with upgrade_kernel/u);
  assert.throws(() => {
    verifyReadyStatus(
      readyStatus("unavailable", {
        nextStep: "run_node_in_delegated_cgroup",
        pressure: "cgroup_delegation_unavailable",
      }),
      linuxX64,
      5,
    );
  }, /cgroup_delegation_unavailable with next step run_node_in_delegated_cgroup/u);
  assert.throws(() => {
    verifyReadyStatus(readyStatus("hard_containment"), linuxX64, 5);
  }, /mode hard_containment, not unavailable/u);
  assert.throws(() => {
    verifyReadyStatus(readyStatus("unavailable"), linuxX64, 6);
  }, /mode unavailable, not hard_containment/u);
  assert.throws(() => {
    verifyReadyStatus(readyStatus("hard_containment"), linuxX64);
  }, /needs the Landlock ABI/u);
  verifyReadyStatus(readyStatus("macos_cooperative"), darwinArm64);
});

/** @param {string} spans @param {string} [folder] */
const nodeEvents = (spans, folder = "/x/observability") => ({ folder, spans });

/** A synthetic token body of distinct characters, so any leaked piece shows. */
const tokenBody = "Zq3Kx9Lm2Pv7Rt5Wy8Bn4Hc6Jd1Fg0SaEu27";

/** @param {string} output @param {string} body */
const assertNoPieceOf = (output, body) => {
  Array.from({ length: body.length - 5 }, (_, start) =>
    body.slice(start, start + 6),
  ).forEach((piece) => {
    assert.ok(!output.includes(piece), `${piece} reached the output`);
  });
};

void test("names the CLI output and the Node events in a failed agents detect", () => {
  const error = explainDetectFailure(
    new Error("mismatch"),
    { status: 70, stderr: "cli-stderr-text", stdout: "cli-stdout-text" },
    nodeEvents("node-event-text"),
  );
  assert.match(
    error.message,
    /mismatch[\s\S]*cli-stderr-text[\s\S]*cli-stdout-text[\s\S]*node-event-text/u,
  );
});

void test("withholds a secret line before the output bound can cut its token in half", () => {
  const limit = 32 * 1024;
  const kept = 20;
  const token = ["ghp", tokenBody].join("_");
  const after = `${"y".repeat(limit - 1 - kept - 10)}\nlast line`;
  const stdout = `TOKEN=${token}\n${after}`;
  // A plain cut of the raw text keeps the last `limit` characters: the end of
  // the token, with no `ghp_` for a scan to recognize.
  const plain = stdout.slice(-limit);
  assert.ok(plain.startsWith(tokenBody.slice(-kept)));
  assert.doesNotMatch(plain, /ghp_/u);
  const error = explainDetectFailure(
    new Error("mismatch"),
    { stdout },
    nodeEvents("no failed span"),
  );
  assertNoPieceOf(error.message, tokenBody);
  assert.doesNotMatch(error.message, /ghp_/u);
  assert.match(error.message, /last line/u);
});

void test("keeps a long safe span whole rather than cutting it", () => {
  const span = `{"name":"spawn","outcome":"failure","note":"${"s".repeat(5000)}"}`;
  const error = explainDetectFailure(
    new Error("mismatch"),
    {},
    nodeEvents(span),
  );
  assert.ok(error.message.includes(span));
});

void test("carries no raw cause that Node would print unredacted", () => {
  const token = ["ghp", "c".repeat(36)].join("_");
  const error = explainDetectFailure(
    new Error(`bad ${token}`),
    {},
    nodeEvents("events"),
  );
  assert.equal(error.cause, undefined);
  assert.doesNotMatch(error.message, /ghp_/u);
  assert.doesNotMatch(String(error.stack), /ghp_/u);
});

void test("names the events folder when the Node wrote none", () => {
  const error = explainDetectFailure(
    new Error("spawn failed"),
    {},
    nodeEvents("events: not found", "/x"),
  );
  assert.match(error.message, /spawn failed[\s\S]*events folder: \/x/u);
});

void test("names the events folder even when the failed spans overrun the output bound", () => {
  const spans = Array.from(
    { length: 40 },
    (_, index) =>
      `{"outcome":"failure","span":${String(index)},"note":"${"s".repeat(2000)}"}`,
  );
  const error = explainDetectFailure(
    new Error("spawn failed"),
    {},
    nodeEvents(spans.join("\n"), "/x/observability"),
  );
  assert.ok(error.message.length > 16 * 1024, "spans fill the bound");
  assert.ok(!error.message.includes(spans[0] ?? ""), "the oldest span is cut");
  assert.ok(error.message.includes(spans.at(-1) ?? ""), "the last span stays");
  assert.match(
    error.message,
    /^spawn failed\nevents folder: \/x\/observability\n/u,
  );
});

void test("redacts a secret in the Node's stderr when its shutdown fails", () => {
  const token = ["ghp", tokenBody].join("_");
  const error = explainShutdownFailure(
    `${"noise\n".repeat(2000)}TOKEN=${token}\nfinal cause`,
  );
  assert.match(error.message, /^maia-node shutdown failed:/u);
  assert.match(error.message, /final cause/u);
  assert.match(error.message, /withheld/u);
  assert.doesNotMatch(error.message, /ghp_/u);
  assertNoPieceOf(error.message, tokenBody);
  assert.ok(error.message.length < 8 * 1024, "the stderr stays bounded");
});

/**
 * Runs `run` with XDG_RUNTIME_DIR set to `value`, or unset, then restores it.
 * @template T
 * @param {string | undefined} value @param {() => T} run
 * @returns {T}
 */
const withInheritedRuntime = (value, run) => {
  const before = process.env.XDG_RUNTIME_DIR;
  if (value === undefined) delete process.env.XDG_RUNTIME_DIR;
  else process.env.XDG_RUNTIME_DIR = value;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = before;
  }
};

/**
 * A folder under the real home, where no ancestor is sticky as /tmp is.
 * @param {import("node:test").TestContext} context
 */
const folderUnderHome = (context) => {
  const folder = mkdtempSync(join(homedir(), "maia-xdg-"));
  context.after(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  return folder;
};

void test("keeps the runtime directory short and private under the inherited one on Linux", (context) => {
  if (process.platform !== "linux") {
    context.skip("Linux only");
    return;
  }
  const inherited = folderUnderHome(context);
  const longHome = join(inherited, "h".repeat(60));
  mkdirSync(longHome);
  const runtime = withInheritedRuntime(inherited, () =>
    runtimeDirectoryFor(longHome),
  );
  assert.equal(dirname(runtime), realpathSync(inherited));
  assert.ok(runtime.length <= inherited.length + 12);
  assert.equal(statSync(runtime).mode & 0o777, 0o700);
  assert.equal(
    withInheritedRuntime(undefined, () => runtimeDirectoryFor(longHome)),
    join(longHome, "runtime"),
  );
});

/**
 * Inherited runtime directories that cannot serve, each with its reason.
 * @param {string} root a folder under the real home
 * @returns {Array<[string, string]>}
 */
const unusableRuntimeDirectories = (root) => {
  const sticky = join(root, "sticky");
  mkdirSync(join(sticky, "inner"), { recursive: true });
  chmodSync(sticky, 0o1777);
  const file = join(root, "file");
  writeFileSync(file, "");
  const readOnly = join(root, "read-only");
  mkdirSync(readOnly, { mode: 0o500 });
  return [
    ["a file", file],
    ["a relative path", "run/user"],
    ["a sticky directory", sticky],
    ["a directory under a sticky one", join(sticky, "inner")],
    ["an absent directory", join(root, "absent")],
    // Root can write to any directory, so this case needs another user.
    ...(process.getuid?.() === 0
      ? []
      : /** @type {Array<[string, string]>} */ ([
          ["a read-only directory", readOnly],
        ])),
  ];
};

void test("falls back to the home's runtime folder when the inherited directory cannot serve", (context) => {
  if (process.platform !== "linux") {
    context.skip("Linux only");
    return;
  }
  const root = folderUnderHome(context);
  unusableRuntimeDirectories(root).forEach(([reason, inherited], index) => {
    const home = join(root, `home-${String(index)}`);
    mkdirSync(home);
    assert.equal(
      withInheritedRuntime(inherited, () => runtimeDirectoryFor(home)),
      join(home, "runtime"),
      reason,
    );
  });
  assert.deepEqual(readdirSync(join(root, "sticky")), ["inner"]);
  assert.deepEqual(readdirSync(join(root, "sticky", "inner")), []);
});

void test("keeps the control socket path short under a system unit's home with no inherited runtime directory", (context) => {
  if (process.platform !== "linux") {
    context.skip("Linux only");
    return;
  }
  const home = join(folderUnderHome(context), "home");
  mkdirSync(home);
  const runtime = withInheritedRuntime(undefined, () =>
    runtimeDirectoryFor(home),
  );
  const socket = join(runtime, "maia", "0123456789abcdef", "control.sock");
  const length =
    "/home/runner/maia-install-abc123".length + socket.length - home.length;
  assert.ok(length < 90, `${String(length)} bytes`);
});
