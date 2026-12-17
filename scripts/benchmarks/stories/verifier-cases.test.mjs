import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { discoverCases } from "./verifier-cases.mjs";

const world = 'export const world = [["version", { body: "1" }]];\n';
const failures =
  'export const failures = [[/gone/u, [["version", { body: "" }]]]];\n';

/**
 * Discovers the cases modules a scratch folder holds, each a file name and
 * its source, and removes the folder after.
 * @param {ReadonlyArray<readonly [string, string]>} files
 */
const discovered = async (files) => {
  const folder = mkdtempSync(join(tmpdir(), "maia-story-cases-"));
  try {
    files.forEach(([name, source]) => {
      writeFileSync(join(folder, name), source);
    });
    return await discoverCases(folder);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
};

void test("a cases module joins by file name with its world, failures and environment, and its tests stay out", async () => {
  const found = await discovered([
    ["steer.mjs", world + failures],
    [
      "fork.mjs",
      `${world}${failures}export const environment = ({ cli }) => ({ ["MAIA_BENCH_CURL"]: cli });\n`,
    ],
    [
      "steer.test.mjs",
      "throw new Error('a test file is not a cases module');\n",
    ],
  ]);
  assert.deepEqual(
    found.map(({ id }) => id),
    ["fork", "steer"],
  );
  const [fork, steer] = found;
  assert.deepEqual(fork?.environment?.({ cli: "/bin/maia" }), {
    ["MAIA_BENCH_CURL"]: "/bin/maia",
  });
  assert.equal(steer?.environment, undefined);
  assert.equal(steer?.failures.length, 1);
});

void test("a cases module without a world, a failure or an environment function throws, naming its file", async () => {
  const planted = {
    ["bad-environment.mjs"]: `${world}${failures}export const environment = {};\n`,
    ["empty-failures.mjs"]: `${world}export const failures = [];\n`,
    ["no-failures.mjs"]: world,
    ["no-world.mjs"]: failures,
    ["too-long-failure.mjs"]: `${world}export const failures = [[/gone/u, [], {}, "more"]];\n`,
    ["unmatched-failure.mjs"]: `${world}export const failures = [["gone", []]];\n`,
  };
  const messages = await Promise.all(
    Object.entries(planted).map(([name, source]) =>
      discovered([[name, source]]).then(() => `${name}: discovered`, String),
    ),
  );
  assert.deepEqual(messages, [
    "Error: bad-environment.mjs: environment must be a function of the paths",
    "Error: empty-failures.mjs: exports no failures: each a reason pattern and the replies that must fail the verifier",
    "Error: no-failures.mjs: exports no failures: each a reason pattern and the replies that must fail the verifier",
    "Error: no-world.mjs: exports no world of [arguments, reply] pairs",
    "Error: too-long-failure.mjs: exports no failures: each a reason pattern and the replies that must fail the verifier",
    "Error: unmatched-failure.mjs: exports no failures: each a reason pattern and the replies that must fail the verifier",
  ]);
});
