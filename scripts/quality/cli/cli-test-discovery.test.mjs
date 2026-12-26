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

import { repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";

const preload = "../../scripts/lib/test-environment.mjs";

/** The CLI's test runner command, with its preload resolved for a fixture root. */
const selector = () => {
  const manifest = /** @type {{ scripts: Record<string, string> }} */ (
    JSON.parse(
      readFileSync(join(repositoryRoot, "apps/cli/package.json"), "utf8"),
    )
  );
  const script = manifest.scripts.test;
  assert.ok(script);
  const marker = ` && node --import ${preload} --test `;
  const offset = script.lastIndexOf(marker);
  assert.ok(
    offset >= 0,
    "CLI test script must run Node's test runner with the shared test environment",
  );
  return `node --import ${join(repositoryRoot, "scripts/lib/test-environment.mjs")} --test ${script.slice(offset + marker.length)}`;
};

/** @param {string} root @param {string} relative @param {string} name */
const putTest = (root, relative, name) => {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `const test = require("node:test"); test(${JSON.stringify(name)}, () => {});\n`,
  );
};

/** @param {string} root @param {string} command */
const runSelector = (root, command) =>
  runCommand({
    arguments: ["-c", command],
    command: "/bin/sh",
    cwd: root,
    environment: {
      ["NODE_TEST_CONTEXT"]: undefined,
      ["PATH"]: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
    },
    maximumBufferBytes: 64 * 1024,
    timeoutMilliseconds: 20_000,
  });

void test("CLI runner collects shallow and newly nested tests, including failures", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-cli-test-discovery-"));
  try {
    const command = selector();
    const existing = command.match(/\.test-dist\/[\w/-]+\.test\.js/gu) ?? [];
    existing.forEach((path) => {
      putTest(root, path, `existing ${path}`);
    });
    const shallow = ".test-dist/bootstrap/run.test.js";
    putTest(root, shallow, "shallow sentinel");
    const nested = ".test-dist/new-scope/deep/nested.test.js";
    putTest(root, nested, "nested sentinel");
    const passing = runSelector(root, command);
    assert.equal(passing.status, 0, passing.stderr);
    assert.match(passing.stdout, /shallow sentinel/u);
    assert.match(passing.stdout, /nested sentinel/u);
    writeFileSync(
      join(root, nested),
      'throw new Error("nested failure sentinel");\n',
    );
    const failing = runSelector(root, command);
    assert.notEqual(failing.status, 0);
    assert.match(failing.stdout + failing.stderr, /nested failure sentinel/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
