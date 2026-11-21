import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";
import { brotliCompressSync } from "node:zlib";

import {
  isTestSwitch,
  scanArtifact,
  scanArtifacts,
  scanText,
} from "./test-switch-scan.mjs";

const scanScript = fileURLToPath(
  new URL("test-switch-scan.mjs", import.meta.url),
);

/** @param {string} bundle a bundle in the compressed standalone executable format */
const compressed = (bundle) =>
  `#!/usr/bin/env node\nimport{brotliDecompressSync as d}from"node:zlib";const u=d(B.from("${brotliCompressSync(bundle).toString("base64")}","base64"));\n`;

/** @param {Record<string, string>} files @param {string} name the tarball name */
const packTarball = (files, name) => {
  const root = mkdtempSync(join(tmpdir(), "maia-scan-test-"));
  const packageRoot = join(root, "staging", "package");
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    `${JSON.stringify({ name: "@maiaos/scan-test", version: "0.0.0" })}\n`,
  );
  Object.entries(files).forEach(([path, body]) => {
    mkdirSync(dirname(join(packageRoot, path)), { recursive: true });
    writeFileSync(join(packageRoot, path), body);
  });
  // The inspector refuses a group-writable entry, whatever the umask is.
  spawnSync("chmod", ["-R", "u=rwX,go=rX", packageRoot]);
  const result = spawnSync(
    "tar",
    ["--no-xattrs", "-czf", join(root, name), "package"],
    {
      cwd: join(root, "staging"),
      encoding: "utf8",
      env: { ...process.env, ["COPYFILE_DISABLE"]: "1" },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return root;
};

/** @param {ReadonlyArray<string>} options */
const runScan = (options) =>
  spawnSync(process.execPath, [scanScript, ...options], {
    encoding: "utf8",
    env: { ...process.env },
  });

void test("names a test switch by a TEST, FIXTURE or LIVE word and nothing else", () => {
  [
    "MAIA_TEST_MODE",
    "MAIA_NODE_TEST_CODEX_DRIVER",
    "MAIA_CLI_TEST_RUNTIME_ROOT",
    "MAIA_LIFECYCLE_PIPE_FIXTURE",
    "MAIA_LIVE_PROVIDER",
  ].forEach((name) => {
    assert.equal(isTestSwitch(name), true, name);
  });
  [
    "MAIA_LATEST_CHANNEL",
    "MAIA_CONTEST",
    "MAIA_ATTEST_KEY",
    "MAIA_RELEASE_VERSION",
    "MAIA_HOME",
    "HOME",
  ].forEach((name) => {
    assert.equal(isTestSwitch(name), false, name);
  });
});

const reads = [
  "const a = process.env.MAIA_HOME;",
  'const b = process.env["MAIA_NODE_TEST_DRIVER"];',
  'const c = Config.string("MAIA_CLI_TEST_ROOT");',
  "const d = process.env.PATH;",
].join("\n");

void test("lists member, bracket and quoted reads, and flags the test switches among them", () => {
  assert.deepEqual(scanText(reads), {
    environment: [
      "MAIA_CLI_TEST_ROOT",
      "MAIA_HOME",
      "MAIA_NODE_TEST_DRIVER",
      "PATH",
    ],
    testSwitches: ["MAIA_CLI_TEST_ROOT", "MAIA_NODE_TEST_DRIVER"],
  });
  assert.deepEqual(scanText("const answer = 42;"), {
    environment: [],
    testSwitches: [],
  });
});

void test("flags a test switch that code only names, so a hook that forwards or unsets one fails too", () => {
  assert.deepEqual(scanText("unset MAIA_NODE_TEST_RUNTIME_ROOT"), {
    environment: [],
    testSwitches: ["MAIA_NODE_TEST_RUNTIME_ROOT"],
  });
});

void test("scans the payload a compressed executable inflates, not its loader", () => {
  const hook = "process.env.MAIA_NODE_TEST_HOOK";
  assert.deepEqual(
    scanArtifact({
      body: compressed(`export const hook = ${hook};`),
      label: "maia.mjs",
    }).testSwitches,
    ["MAIA_NODE_TEST_HOOK"],
  );
  assert.deepEqual(
    scanArtifact({
      body: compressed("export const answer = 42;"),
      label: "maia.mjs",
    }),
    { environment: [], label: "maia.mjs", testSwitches: [] },
  );
});

void test("fails closed on a compressed executable whose payload cannot be read", () => {
  assert.throws(
    () =>
      scanArtifact({
        body: '#!/usr/bin/env node\nimport{brotliDecompressSync as d}from"node:zlib";\n',
        label: "bin/maia.mjs",
      }),
    /bin\/maia\.mjs: The compressed executable has an unreadable payload\./u,
  );
});

void test("skips files that hold no code", () => {
  const body = Buffer.from("MAIA_NODE_TEST_HOOK");
  ["a.d.ts", "a.json", "a.js.map", "README.md", "NOTICES.txt"].forEach(
    (label) => {
      assert.deepEqual(scanArtifact({ body, label }).testSwitches, [], label);
    },
  );
  assert.deepEqual(scanArtifact({ body, label: "a.mjs" }).testSwitches, [
    "MAIA_NODE_TEST_HOOK",
  ]);
});

void test("collects each test switch with the file that reads it", () => {
  const { files, testSwitches } = scanArtifacts([
    { body: "process.env.MAIA_HOME", label: "clean.js" },
    { body: "process.env.MAIA_NODE_TEST_HOOK", label: "dirty.js" },
  ]);
  assert.equal(files.length, 2);
  assert.deepEqual(testSwitches, [
    { label: "dirty.js", name: "MAIA_NODE_TEST_HOOK" },
  ]);
});

void test("passes tarballs that hold no test switch and lists what they read", () => {
  const directory = packTarball(
    { ["dist/index.js"]: "export const home = process.env.MAIA_HOME;\n" },
    "clean-0.0.0.tgz",
  );
  try {
    const result = runScan(["--directory", directory]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /clean-0\.0\.0\.tgz:package\/dist\/index\.js: MAIA_HOME/u,
    );
    assert.match(
      result.stdout,
      /2 files scanned, 1 read the environment, 0 test-switch reads\./u,
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

void test("a planted test-switch read fails the scan and names the file", () => {
  const directory = packTarball(
    {
      ["dist/bin/maia.mjs"]: compressed(
        "export const planted = process.env.MAIA_NODE_TEST_PLANTED;",
      ),
    },
    "planted-0.0.0.tgz",
  );
  try {
    const result = runScan(["--directory", directory]);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /Test switch MAIA_NODE_TEST_PLANTED in planted-0\.0\.0\.tgz:package\/dist\/bin\/maia\.mjs: /u,
    );
    assert.match(result.stdout, /1 test-switch reads\./u);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

void test("scans a loose build output, and refuses to scan nothing", () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-scan-loose-"));
  try {
    writeFileSync(join(directory, "app.js"), "process.env.MAIA_LIVE_KEY\n");
    const result = runScan(["--path", directory]);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      new RegExp(`Test switch MAIA_LIVE_KEY in ${directory}/app\\.js`, "u"),
    );
    assert.notEqual(runScan([]).status, 0);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
