import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

/** @param {string} root @param {string} script */
const runScript = (root, script) =>
  runCommand({
    arguments: ["-c", script],
    command: "/bin/sh",
    cwd: root,
    environment: {
      ["NODE_TEST_CONTEXT"]: undefined,
      ["PATH"]: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
    },
    maximumBufferBytes: 64 * 1024,
    timeoutMilliseconds: 10_000,
  });

const preload = "./scripts/lib/tooling-test-environment.mjs";

/** The tooling script, with its preload resolved for a fixture root. */
const toolingScript = () => {
  const manifest = /** @type {{ scripts: Record<string, string> }} */ (
    JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"))
  );
  const script = manifest.scripts["test:tooling"];
  assert.equal(
    script,
    `node --import ${preload} --test --test-concurrency=4 "scripts/**/*.test.mjs"`,
  );
  return script.replace(preload, join(repositoryRoot, preload));
};

/** @param {string} root @param {string} script */
const checkDiscovery = (root, script) => {
  const shallow = join(root, "scripts", "quality");
  const nested = join(root, "scripts", "eslint", "source-organization");
  mkdirSync(shallow, { recursive: true });
  mkdirSync(nested, { recursive: true });
  writeFileSync(
    join(shallow, "shallow.test.mjs"),
    'import test from "node:test"; test("shallow sentinel", () => {});',
  );
  const path = join(nested, "nested.test.mjs");
  writeFileSync(
    path,
    'import test from "node:test"; test("nested sentinel", () => {});',
  );
  const passing = runScript(root, script);
  assert.equal(passing.status, 0, passing.stderr);
  assert.match(passing.stdout, /shallow sentinel/u);
  assert.match(passing.stdout, /nested sentinel/u);
  writeFileSync(path, 'throw new Error("nested failure sentinel");');
  const failing = runScript(root, script);
  assert.notEqual(failing.status, 0);
  assert.match(failing.stdout + failing.stderr, /nested failure sentinel/u);
  const baseline = runScript(root, script.replaceAll('"', ""));
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.doesNotMatch(
    baseline.stdout + baseline.stderr,
    /nested failure sentinel/u,
  );
};

void test("normal tooling script discovers nested passing and failing tests without dropping shallow tests", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-tooling-discovery-"));
  try {
    checkDiscovery(root, toolingScript());
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
