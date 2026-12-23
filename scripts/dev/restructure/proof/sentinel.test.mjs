import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { sentinelProblems } from "./sentinel.mjs";

// A stand-in for a compiled sentinel: it reports both test names and fails
// when planted, as the real runners do.
const compiled = [
  'console.info("maia restructure sentinel runs from a nested test folder");',
  'console.info("maia restructure sentinel fails when planted");',
  'if (process.env.MAIA_SENTINEL_PLANT === "1") process.exitCode = 1;',
  "",
].join("\n");

/**
 * A runner whose build writes the sentinel, or writes nothing (a build that
 * now misses it), in a workspace that holds a stale copy from an earlier build.
 * @param {boolean} builds
 */
const problemsWithStaleOutput = (builds) => {
  const root = mkdtempSync(join(tmpdir(), "sentinel-"));
  try {
    mkdirSync(join(root, "library/out"), { recursive: true });
    writeFileSync(join(root, "library/out/sentinel.mjs"), compiled);
    const write = `require("node:fs").mkdirSync("out",{recursive:true});require("node:fs").writeFileSync("out/sentinel.mjs",${JSON.stringify(compiled)})`;
    return sentinelProblems(
      {
        build: { arguments: ["-e", builds ? write : ""], command: "node" },
        buildOutput: "out",
        discovered: () => true,
        name: "fixture",
        run: { arguments: ["out/sentinel.mjs"], command: "node" },
        workspace: "library",
      },
      root,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("a build that emits the sentinel passes, and its planted twin fails the run", () => {
  assert.deepEqual(problemsWithStaleOutput(true), []);
});

void test("a stale compiled sentinel does not pass for a build that no longer emits it", () => {
  const problems = problemsWithStaleOutput(false);
  assert.equal(problems.length, 2);
  assert.match(
    problems[0] ?? "",
    /^fixture: the sentinel did not run and pass/u,
  );
});
