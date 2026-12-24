import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "./process.mjs";
import {
  dropGitEnvironment,
  useThrowawayMaiaHome,
} from "./test-environment.mjs";

const preload = fileURLToPath(new URL("test-environment.mjs", import.meta.url));
const helper = new URL("temporary-directory.mjs", import.meta.url).href;
const stagedFiles = new URL(
  "../hooks/staged-files/staged-files.mjs",
  import.meta.url,
);

/** A repository with one staged file. @param {string} root @param {string} name */
const repositoryWithStagedFile = (root, name) => {
  mkdirSync(root);
  initializeFixtureRepository(root);
  writeFileSync(join(root, name), `${name}\n`);
  runIsolatedGit({ arguments: ["add", name], cwd: root });
  return root;
};

/**
 * A test that reads its own fixture's index through the pre-commit hook's
 * staged-file reader, as the hook tests do, and reports its MAIA_HOME.
 */
const sentinel = `
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import process from "node:process";
import test from "node:test";
import { readStagedFiles } from ${JSON.stringify(stagedFiles.href)};
test("reads the fixture's own index", () => {
  console.log("MAIA_HOME=" + process.env.MAIA_HOME);
  const root = process.env.MAIA_SENTINEL_FIXTURE ?? "";
  assert.deepEqual(readStagedFiles(root).map(({ path }) => path), ["fixture.txt"]);
  assert.deepEqual(Object.keys(process.env).filter((name) => name.startsWith("GIT_")), []);
});
`;

/** @param {string} base @param {ReadonlyArray<string>} preloadArguments */
const runSentinel = (base, preloadArguments) => {
  const hook = join(base, "hook");
  return runCommand({
    arguments: [...preloadArguments, "--test", join(base, "sentinel.test.mjs")],
    command: process.execPath,
    cwd: base,
    environment: {
      // What Git exports to a hook in another repository.
      ["GIT_DIR"]: join(hook, ".git"),
      ["GIT_INDEX_FILE"]: join(hook, ".git", "index"),
      ["GIT_PREFIX"]: "",
      ["MAIA_HOME"]: join(base, "real-home"),
      ["MAIA_SENTINEL_FIXTURE"]: join(base, "fixture"),
      ["NODE_TEST_CONTEXT"]: undefined,
    },
    maximumBufferBytes: 1024 * 1024,
    timeoutMilliseconds: 30_000,
  });
};

void test("a test run inside a Git hook acts on its own fixture and a throwaway MAIA_HOME", (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-test-environment-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  repositoryWithStagedFile(join(base, "hook"), "hook.txt");
  repositoryWithStagedFile(join(base, "fixture"), "fixture.txt");
  writeFileSync(join(base, "sentinel.test.mjs"), sentinel);

  const leaking = runSentinel(base, []);
  assert.notEqual(leaking.status, 0, "the sentinel must see the leak");
  assert.match(leaking.stdout + leaking.stderr, /hook\.txt/u);
  assert.match(leaking.stdout, /MAIA_HOME=.*real-home/u);

  const isolated = runSentinel(base, ["--import", preload]);
  const output = isolated.stdout + isolated.stderr;
  assert.equal(isolated.status, 0, output);
  const home = /MAIA_HOME=(\S+)/u.exec(output)?.[1] ?? "";
  assert.match(home, /maia-test-home-/u);
  assert.equal(
    existsSync(home),
    false,
    "the throwaway home is removed at exit",
  );
});

void test("drops every GIT_ variable and keeps the rest", () => {
  /** @type {NodeJS.ProcessEnv} */
  const environment = {
    ["GIT_AUTHOR_NAME"]: "hook author",
    ["GIT_CONFIG_KEY_0"]: "core.hooksPath",
    ["GIT_DIR"]: "/elsewhere/.git",
    ["GIT_INDEX_FILE"]: "/elsewhere/.git/index",
    ["PATH"]: "/bin",
  };
  dropGitEnvironment(environment);
  assert.deepEqual(environment, { ["PATH"]: "/bin" });
});

void test("gives each process a new MAIA_HOME and removes it", () => {
  /** @type {NodeJS.ProcessEnv} */
  const environment = { ["MAIA_HOME"]: "/Users/someone/.maia" };
  const home = useThrowawayMaiaHome(environment);
  assert.equal(environment.MAIA_HOME, home.path);
  assert.ok(home.path.startsWith(tmpdir()));
  assert.equal(existsSync(home.path), true);
  home.remove();
  assert.equal(existsSync(home.path), false);
  assert.match(process.env.MAIA_HOME ?? "", /maia-test-home-/u);
});

/**
 * Runs a script in a process that preloads the environment and reports its
 * TMPDIR on the first line of stdout.
 * @param {string} body
 */
const runPreloaded = (body) =>
  runCommand({
    arguments: [
      "--import",
      preload,
      "-e",
      `const fs = require("node:fs"); const os = require("node:os");
       const path = require("node:path");
       console.log(process.env.TMPDIR);
       ${body}`,
    ],
    command: process.execPath,
    cwd: tmpdir(),
    maximumBufferBytes: 1024 * 1024,
    timeoutMilliseconds: 30_000,
  });

void test("a process that leaves an entry in TMPDIR fails, names it and leaves no directory", () => {
  const leaking = runPreloaded(
    `fs.mkdtempSync(path.join(os.tmpdir(), "leaked-folder-"));`,
  );
  assert.equal(leaking.status, 1);
  assert.match(
    leaking.stderr,
    /left 1 entries in TMPDIR: leaked-folder-[A-Za-z0-9]{6}\n/u,
  );
  const directory = leaking.stdout.split("\n")[0] ?? "";
  assert.match(directory, /maia-test-tmp-/u);
  assert.equal(existsSync(directory), false, "the leak does not outlive it");
});

void test("a process that removes what it makes in TMPDIR passes, and the shared caches are not a leak", () => {
  const clean = runPreloaded(
    `fs.rmSync(fs.mkdtempSync(path.join(os.tmpdir(), "made-")), { recursive: true });
     for (const cache of ["jiti", "node-compile-cache"])
       fs.mkdirSync(path.join(os.tmpdir(), cache));`,
  );
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stderr, "");
  assert.equal(existsSync(clean.stdout.split("\n")[0] ?? ""), false);
});

void test("a folder made with makeTemporaryDirectory is not a leak: its removal is registered", () => {
  const owned = runPreloaded(
    `import(${JSON.stringify(helper)}).then(({ makeTemporaryDirectory }) => {
       makeTemporaryDirectory(path.join(os.tmpdir(), "owned-"));
     });`,
  );
  assert.equal(owned.status, 0, owned.stderr);
  assert.equal(owned.stderr, "");
  assert.equal(existsSync(owned.stdout.split("\n")[0] ?? ""), false);
});

void test("removes the throwaway MAIA_HOME when SIGTERM ends a test process mid-run", async () => {
  const child = spawn(
    process.execPath,
    [
      "--import",
      preload,
      "-e",
      "process.stdout.write(process.env.MAIA_HOME + '\\n'); setInterval(() => {}, 1000);",
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const [chunk] = await once(child.stdout, "data");
  const home = String(chunk).trim();
  assert.match(home, /maia-test-home-/u);
  assert.equal(existsSync(home), true);
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
  assert.equal(existsSync(home), false, "a killed run leaves no MAIA_HOME");
});
