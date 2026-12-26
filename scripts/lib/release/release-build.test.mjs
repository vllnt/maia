import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { scanArtifact } from "../../release/test-switch-scan.mjs";

import {
  buildDefines,
  foldLibraryGates,
  releaseBuildFromEnvironment,
  sourceCommitFromEnvironment,
} from "./release-build.mjs";
import { buildStandaloneExecutable } from "./standalone-executable.mjs";

const gatedSource = [
  "declare const MAIA_RELEASE_BUILD: boolean | undefined;",
  'const hook = process.env.MAIA_TEST_MODE === "1" ? process.env.MAIA_NODE_TEST_HOOK : undefined;',
  'const config = typeof MAIA_RELEASE_BUILD !== "undefined" ? "release" : (process.env["MAIA_CLI_TEST_ROOT"] ?? "dev");',
  "process.stdout.write(`${String(hook)} ${config}`);",
  "",
].join("\n");

/** @param {string} source */
const makeProject = (source) => {
  const root = mkdtempSync(join(tmpdir(), "maia-release-build-test-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "@maiaos/tool-test", version: "0.0.0" })}\n`,
  );
  writeFileSync(join(root, "src", "bin.ts"), source);
  return root;
};

/** @param {string} root @param {boolean} releaseBuild @param {boolean} compressPayload */
const build = (root, releaseBuild, compressPayload) =>
  buildStandaloneExecutable({
    artifactName: "tool-test",
    compressPayload,
    displayName: "Tool Test",
    embeddedVersionIdentifier: "TOOL_TEST_VERSION",
    entryPoint: "src/bin.ts",
    generatorPath: "scripts/lib/release/release-build.test.mjs",
    packageDirectory: root,
    releaseBuild,
    repositoryRoot: root,
  });

/** @param {string} root */
const run = (root) =>
  spawnSync(process.execPath, [join(root, "dist", "bin", "tool-test.mjs")], {
    cwd: tmpdir(),
    encoding: "utf8",
    env: {
      ...process.env,
      ["MAIA_NODE_TEST_HOOK"]: "driver",
      ["MAIA_TEST_MODE"]: "1",
    },
  });

/** @param {string} root */
const switchesOf = (root) =>
  scanArtifact({
    body: readFileSync(join(root, "dist", "bin", "tool-test.mjs")),
    label: "tool-test.mjs",
  }).testSwitches;

void test("reads the release flag as 1, or as off when unset, empty or 0", () => {
  assert.equal(
    releaseBuildFromEnvironment({ ["MAIA_RELEASE_BUILD"]: "1" }),
    true,
  );
  [undefined, "", "0"].forEach((flag) => {
    assert.equal(
      releaseBuildFromEnvironment({ ["MAIA_RELEASE_BUILD"]: flag }),
      false,
    );
  });
  assert.throws(
    () => releaseBuildFromEnvironment({ ["MAIA_RELEASE_BUILD"]: "true" }),
    /MAIA_RELEASE_BUILD must be 1 or unset\./u,
  );
});

void test("defines the flag and folds the test-mode gate only in a release build", () => {
  assert.deepEqual(buildDefines(false), {});
  assert.deepEqual(buildDefines(true), {
    ["MAIA_RELEASE_BUILD"]: "true",
    ["process.env.MAIA_TEST_MODE"]: "undefined",
  });
});

[false, true].forEach((compressPayload) => {
  const form = compressPayload ? "compressed" : "plain";

  void test(`a release build compiles the test hooks out of a ${form} executable`, async () => {
    const root = makeProject(gatedSource);
    try {
      await build(root, true, compressPayload);
      assert.deepEqual(switchesOf(root), []);
      assert.equal(run(root).stdout, "undefined release");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  void test(`a default build keeps the test hooks in a ${form} executable`, async () => {
    const root = makeProject(gatedSource);
    try {
      await build(root, false, compressPayload);
      assert.deepEqual(switchesOf(root), [
        "MAIA_CLI_TEST_ROOT",
        "MAIA_NODE_TEST_HOOK",
        "MAIA_TEST_MODE",
      ]);
      assert.equal(run(root).stdout, "driver dev");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

void test("folds the gates of a library entry outside bin, and leaves other files alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-fold-test-"));
  try {
    const gated =
      'export const hook = () => process.env.MAIA_TEST_MODE === "1" ? process.env.MAIA_NODE_TEST_HOOK : undefined;\nexport const mode = () => typeof MAIA_RELEASE_BUILD !== "undefined" ? "release" : process.env.MAIA_CLI_TEST_ROOT;\n';
    const plain = "export const answer = 42;\n";
    mkdirSync(join(root, "lib"), { recursive: true });
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(join(root, "lib", "gated.js"), gated);
    writeFileSync(join(root, "lib", "plain.js"), plain);
    writeFileSync(join(root, "bin", "bundle.js"), gated);
    assert.deepEqual(await foldLibraryGates(root), [
      join(root, "lib", "gated.js"),
    ]);
    const folded = readFileSync(join(root, "lib", "gated.js"), "utf8");
    assert.doesNotMatch(folded, /MAIA_/u);
    assert.equal(readFileSync(join(root, "lib", "plain.js"), "utf8"), plain);
    assert.equal(readFileSync(join(root, "bin", "bundle.js"), "utf8"), gated);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a build embeds the full commit the release pins, and none without a pin", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(
    sourceCommitFromEnvironment({ ["MAIA_SOURCE_REVISION"]: commit }),
    commit,
  );
  assert.equal(sourceCommitFromEnvironment({}), undefined);
  assert.equal(
    sourceCommitFromEnvironment({ ["MAIA_SOURCE_REVISION"]: "" }),
    undefined,
  );
  ["0123456", "HEAD", `${commit}\n`].forEach((pin) => {
    assert.throws(
      () => sourceCommitFromEnvironment({ ["MAIA_SOURCE_REVISION"]: pin }),
      /must be a full Git commit hash/u,
    );
  });
});
