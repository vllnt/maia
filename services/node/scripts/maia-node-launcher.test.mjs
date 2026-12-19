import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { parseMaiaConfig } from "@maiaos/agent/config";
import { afterEach, expect, test } from "vitest";

const launcher = fileURLToPath(
  new URL("maia-node-launcher.mjs", import.meta.url),
);
const roots = /** @type {Array<string>} */ ([]);
const bundle =
  'import { getCompileCacheDir } from "node:module"; console.log(getCompileCacheDir() ?? "");\n';

/** The real launcher beside a bundle that prints the cache folder it got. */
const stage = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-launcher-"));
  roots.push(root);
  copyFileSync(launcher, join(root, "maia-node.mjs"));
  writeFileSync(join(root, "maia-node-main.mjs"), bundle);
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

/** @param {{ root: string; state: string }} staged @param {Record<string, string>} [extra] @param {ReadonlyArray<string>} [arguments_] */
const start = ({ root, state }, extra = {}, arguments_ = []) => {
  const result = spawnSync(
    process.execPath,
    [join(root, "maia-node.mjs"), ...arguments_],
    {
      encoding: "utf8",
      env: {
        ...extra,
        ["HOME"]: join(root, "home"),
        ["PATH"]: process.env.PATH ?? "",
        ["XDG_STATE_HOME"]: state,
      },
    },
  );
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

test("compile_cache = false under [node] starts without creating a cache, and says nothing", () => {
  const staged = stage();
  writeConfig(staged, "[node]\ncompile_cache = false\n");
  const run = start(staged);
  expect(run).toMatchObject({ cache: "", status: 0, stderr: "" });
  expect(() => statSync(staged.cache)).toThrow();
});

test("runtime.root moves the cache into that folder, as the Node keeps every file there", () => {
  const staged = stage();
  const root = join(staged.root, "runtime-root");
  writeConfig(
    staged,
    `[runtime]\nroot = ${JSON.stringify(root)} # one folder\n`,
  );
  const run = start(staged);
  expect(run).toMatchObject({ status: 0, stderr: "" });
  expect(run.cache.startsWith(join(root, "compile-cache"))).toBe(true);
  expect(() => statSync(staged.cache)).toThrow();
});

test("a named profile's own runtime.root moves the cache, and one without a file keeps the home's", () => {
  const staged = stage();
  const shared = join(staged.root, "shared-root");
  const own = join(staged.root, "own-root");
  writeConfig(staged, `[runtime]\nroot = ${JSON.stringify(shared)}\n`);
  const profile = join(staged.root, "home", ".maia", "profiles", "b");
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, "config.toml"),
    `[runtime]\nroot = ${JSON.stringify(own)}\n`,
  );
  const ownCache = join(own, "compile-cache");
  expect(start(staged, {}, ["--profile", "b"]).cache).toMatch(
    new RegExp(`^${ownCache}`, "u"),
  );
  expect(start(staged, { ["MAIA_PROFILE"]: "b" }).cache).toMatch(
    new RegExp(`^${ownCache}`, "u"),
  );
  expect(start(staged, {}, ["--profile", "c"]).cache).toMatch(
    new RegExp(`^${join(shared, "compile-cache")}`, "u"),
  );
  // remote install's --profile names the remote target, not this process.
  expect(
    start(staged, {}, ["remote", "install", "--local", "--profile", "b"]).cache,
  ).toMatch(new RegExp(`^${join(shared, "compile-cache")}`, "u"));
});

test.each([
  ["a relative runtime.root", '[runtime]\nroot = "relative/root"\n'],
  ["a root key outside [runtime]", '[log]\nroot = "/srv/elsewhere"\n'],
])("%s leaves the cache in the state folder", (_name, text) => {
  const staged = stage();
  writeConfig(staged, text);
  expect(start(staged).cache.startsWith(staged.cache)).toBe(true);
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
    '# policy\nschema_version = 1\n\n[log]\nlevel = "info"\n\n[node] # limits\nmax_active_sessions = 4\ncompile_cache = false # no cache\n\n[runtime]\nroot = "/srv/maia"\n',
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
  const staged = stage();
  writeConfig(staged, text);
  const expected = parseMaiaConfig({ file: "config.toml", text }).node
    .compileCache;
  const run = start(staged);
  expect(run).toMatchObject({ status: 0, stderr: "" });
  expect(run.cache.startsWith(staged.cache)).toBe(expected);
  expect(run.cache === "").toBe(!expected);
});

test("a compile_cache the schema refuses does not turn the cache off in the launcher", () => {
  const staged = stage();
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
  const staged = stage();
  writeConfig(staged, "[log]\ncompile_cache = false\n");
  expect(start(staged).cache.startsWith(staged.cache)).toBe(true);
});

test("the variable that turned the cache off up to canary 65 is ignored, with no warning", () => {
  const staged = stage();
  const run = start(staged, { ["MAIA_NODE_COMPILE_CACHE"]: "0" });
  expect(run).toMatchObject({ status: 0, stderr: "" });
  expect(run.cache.startsWith(staged.cache)).toBe(true);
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
