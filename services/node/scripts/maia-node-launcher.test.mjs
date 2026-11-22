import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  COMPILE_CACHE_ALIAS,
  DEPRECATED_VARIABLES_CANARY_LINE,
  parseMaiaConfig,
} from "@maiaos/agent/config";
import { afterEach, expect, test } from "vitest";

const launcher = fileURLToPath(
  new URL("maia-node-launcher.mjs", import.meta.url),
);
const roots = /** @type {Array<string>} */ ([]);
const bundle =
  'import { getCompileCacheDir } from "node:module"; console.log(getCompileCacheDir() ?? "");\n';

/**
 * The real launcher beside a bundle that prints the cache folder it got, and,
 * the release manifest of a build, with its version, when the caller names one.
 * @param {string} [version]
 */
const stage = (version) => {
  const root = mkdtempSync(join(tmpdir(), "maia-launcher-"));
  roots.push(root);
  copyFileSync(launcher, join(root, "maia-node.mjs"));
  writeFileSync(join(root, "maia-node-main.mjs"), bundle);
  if (version !== undefined) {
    writeFileSync(
      join(root, "maia-node.release.json"),
      JSON.stringify({ application: { version } }),
    );
  }
  const state = join(root, "state");
  mkdirSync(state, { mode: 0o700 });
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  // Where the launcher puts the cache on this platform.
  const cache =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support", "Maia", "compile-cache")
      : join(state, "maia", "compile-cache");
  return { cache, root, state };
};

/** The user's `config.toml`, where the launcher looks for it. @param {{ root: string }} staged @param {string} text */
const writeConfig = ({ root }, text) => {
  const home = join(root, "home", ".maia");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.toml"), text);
};

/** @param {{ root: string; state: string }} staged @param {Record<string, string>} [extra] */
const start = ({ root, state }, extra = {}) => {
  const result = spawnSync(process.execPath, [join(root, "maia-node.mjs")], {
    encoding: "utf8",
    env: {
      ...extra,
      ["HOME"]: join(root, "home"),
      ["PATH"]: process.env.PATH ?? "",
      ["XDG_STATE_HOME"]: state,
    },
  });
  return {
    cache: result.stdout.trim(),
    status: result.status,
    stderr: result.stderr,
  };
};

/** @param {string} directory @returns {number} */
const fileCount = (directory) =>
  readdirSync(directory, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile(),
  ).length;

afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

test("the launcher creates a cache folder private to the user and loads the bundle with it", () => {
  const staged = stage();
  const run = start(staged);
  expect(run).toMatchObject({ status: 0, stderr: "" });
  expect(run.cache.startsWith(staged.cache)).toBe(true);
  expect(statSync(staged.cache).mode & 0o777).toBe(0o700);
});

test("the launcher starts with a cold cache and then a warm one", () => {
  const staged = stage();
  expect(start(staged).cache.startsWith(staged.cache)).toBe(true);
  const cold = fileCount(staged.cache);
  expect(cold).toBeGreaterThan(0);
  expect(start(staged).status).toBe(0);
  expect(fileCount(staged.cache)).toBe(cold);
});

const alias = COMPILE_CACHE_ALIAS.variable;
const warning = `${alias} is deprecated and a later canary ignores it.`;
const lastHonored = `${DEPRECATED_VARIABLES_CANARY_LINE}-canary.${String(COMPILE_CACHE_ALIAS.lastCanary)}`;
const firstIgnored = `${DEPRECATED_VARIABLES_CANARY_LINE}-canary.${String(COMPILE_CACHE_ALIAS.lastCanary + 1)}`;

test("compile_cache = false under [node] starts without creating a cache, and says nothing", () => {
  const staged = stage("1.0.0");
  writeConfig(staged, "[node]\ncompile_cache = false\n");
  const run = start(staged);
  expect(run).toMatchObject({ cache: "", status: 0, stderr: "" });
  expect(() => statSync(staged.cache)).toThrow();
});

// The launcher reads one line; the Node reads the file with the real schema.
// Each valid file turns the cache off in the launcher when the schema reads
// compile_cache as false, and in no other case.
test.each([
  ["a file with no [node] table", ""],
  ["compile_cache = true", "[node]\ncompile_cache = true\n"],
  ["compile_cache = false", "[node]\ncompile_cache = false\n"],
  ["another [node] key only", "[node]\nmax_active_sessions = 4\n"],
  [
    "comments, other tables and a trailing comment",
    '# policy\nschema_version = 1\n\n[log]\nlevel = "info"\n\n[node] # limits\nmax_active_sessions = 4\ncompile_cache = false # no cache\n\n[runtime]\nprofile = "default"\n',
  ],
  [
    "spaces around the key and value",
    "[node]\n  compile_cache   =   false  \n",
  ],
  ["carriage returns", "[node]\r\ncompile_cache = false\r\n"],
  [
    "the table before others",
    '[node]\ncompile_cache = false\n[log]\nlevel = "debug"\n',
  ],
])("the launcher reads %s as the schema does", (_name, text) => {
  const staged = stage("1.0.0");
  writeConfig(staged, text);
  const expected = parseMaiaConfig({ file: "config.toml", text }).node
    .compileCache;
  const run = start(staged);
  expect(run).toMatchObject({ status: 0, stderr: "" });
  expect(run.cache.startsWith(staged.cache)).toBe(expected);
  expect(run.cache === "").toBe(!expected);
});

test("a compile_cache the schema refuses does not turn the cache off in the launcher", () => {
  const staged = stage("1.0.0");
  writeConfig(staged, '[node]\ncompile_cache = "false"\n');
  expect(() =>
    parseMaiaConfig({
      file: "config.toml",
      text: '[node]\ncompile_cache = "false"\n',
    }),
  ).toThrow();
  expect(start(staged).cache.startsWith(staged.cache)).toBe(true);
});

test("a compile_cache key outside [node] does not turn the cache off", () => {
  const staged = stage("1.0.0");
  writeConfig(staged, "[log]\ncompile_cache = false\n");
  expect(start(staged).cache.startsWith(staged.cache)).toBe(true);
});

test.each([
  ["a source build", "0.0.0"],
  ["the last canary that honors it", lastHonored],
])(
  "%s: MAIA_NODE_COMPILE_CACHE=0 starts without a cache and warns once",
  (_name, version) => {
    const staged = stage(version);
    const run = start(staged, { [alias]: "0" });
    expect(run).toMatchObject({ cache: "", status: 0 });
    expect(run.stderr.trim().split("\n")).toHaveLength(1);
    expect(run.stderr).toContain(warning);
    expect(() => statSync(staged.cache)).toThrow();
  },
);

test("the variable wins over the file, as every moved variable does", () => {
  const staged = stage("0.0.0");
  writeConfig(staged, "[node]\ncompile_cache = false\n");
  const run = start(staged, { [alias]: "1" });
  expect(run.cache.startsWith(staged.cache)).toBe(true);
  expect(run.stderr.trim().split("\n")).toHaveLength(1);
  expect(run.stderr).toContain(warning);
});

test.each([
  ["the first canary that ignores it", firstIgnored],
  ["a later canary", "0.1.0-canary.9999"],
  ["a release", "1.0.0"],
  ["a version that is not a canary of the line", "0.2.0-canary.1"],
  ["a build with no known version", undefined],
])(
  "%s: MAIA_NODE_COMPILE_CACHE=0 is ignored, with no warning",
  (_name, version) => {
    const staged = stage(version);
    const run = start(staged, { [alias]: "0" });
    expect(run).toMatchObject({ status: 0, stderr: "" });
    expect(run.cache.startsWith(staged.cache)).toBe(true);
  },
);

test("a manifest the launcher cannot read counts as no known version", () => {
  const staged = stage();
  writeFileSync(join(staged.root, "maia-node.release.json"), "{");
  const run = start(staged, { [alias]: "0" });
  expect(run).toMatchObject({ status: 0, stderr: "" });
  expect(run.cache.startsWith(staged.cache)).toBe(true);
});

test("the launcher's last canary and line are the ones the alias records", () => {
  const source = readFileSync(launcher, "utf8");
  const literal = /const LAST_CANARY = (\d+);/u.exec(source)?.[1];
  expect(Number(literal)).toBe(COMPILE_CACHE_ALIAS.lastCanary);
  const line = DEPRECATED_VARIABLES_CANARY_LINE.replaceAll(".", String.raw`\.`);
  expect(source).toContain(String.raw`/^${line}-canary\.`);
});

test("the launcher starts without a cache when the folder lets others in, and says so once", () => {
  const staged = stage();
  mkdirSync(staged.cache, { recursive: true });
  chmodSync(staged.cache, 0o755);
  const run = start(staged);
  expect(run).toMatchObject({ cache: "", status: 0 });
  expect(run.stderr.trim().split("\n")).toHaveLength(1);
  expect(run.stderr).toContain("compile cache off");
});

test("the launcher starts without a cache when the folder is a link", () => {
  const staged = stage();
  const target = join(staged.root, "elsewhere");
  mkdirSync(target, { mode: 0o700 });
  mkdirSync(dirname(staged.cache), { mode: 0o700, recursive: true });
  symlinkSync(target, staged.cache);
  const run = start(staged);
  expect(run).toMatchObject({ cache: "", status: 0 });
  expect(run.stderr).toContain("compile cache off");
});

// Root can write to a 0500 folder, so the case has nothing to refuse.
test.skipIf(process.getuid?.() === 0)(
  "the launcher says why an owner-only folder it cannot write is off, and still starts",
  () => {
    const staged = stage();
    mkdirSync(staged.cache, { recursive: true });
    chmodSync(staged.cache, 0o500);
    const run = start(staged);
    chmodSync(staged.cache, 0o700);
    expect(run).toMatchObject({ cache: "", status: 0 });
    expect(run.stderr.trim().split("\n")).toHaveLength(1);
    expect(run.stderr).toContain("compile cache off");
  },
);

/** @param {{ root: string; state: string }} staged @returns {Promise<{ status: number | null; stdout: string }>} */
const startWithBrokenStderr = ({ root, state }) =>
  new Promise((resolve) => {
    // The preload blocks on stdin, so the launcher writes after the parent
    // has closed its end of stderr and then ended stdin.
    const wait =
      "data:text/javascript,import{readFileSync}from'node:fs';readFileSync(0)";
    const child = spawn(
      process.execPath,
      ["--import", wait, join(root, "maia-node.mjs")],
      {
        env: {
          ["HOME"]: join(root, "home"),
          ["PATH"]: process.env.PATH ?? "",
          ["XDG_STATE_HOME"]: state,
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.once("close", () => {
      child.stdin.end();
    });
    child.stderr.destroy();
    child.once("close", (status) => {
      resolve({ status, stdout });
    });
  });

test("the launcher starts when its stderr pipe is broken", async () => {
  const staged = stage();
  mkdirSync(staged.cache, { recursive: true });
  chmodSync(staged.cache, 0o755);
  const run = await startWithBrokenStderr(staged);
  expect(run).toEqual({ status: 0, stdout: "\n" });
});
