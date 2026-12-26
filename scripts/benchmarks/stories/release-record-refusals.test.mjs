import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";

import {
  homeFailures,
  record,
  world,
  writeHome,
} from "./cases/release-record-refusals.mjs";

/**
 * The release-record-refusals verifier on the Maia home it reads at the
 * end: it passes on the home `writeHome` writes, and fails, each for its
 * own reason, on each change of `homeFailures`, with the story's record
 * and replies as they are. The record's own failures run in
 * `verifiers.test.mjs`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/release-record-refusals.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
const scratch = mkdtempSync(join(tmpdir(), "maia-release-record-refusals-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});
const expected = join(scratch, "run.json");
writeFileSync(expected, JSON.stringify(record));
const replies = join(scratch, "replies");
mkdirSync(replies);
world.forEach(([key, { body }]) => {
  writeFileSync(
    join(replies, `${key.replaceAll(" ", "_")}.json`),
    JSON.stringify(body),
  );
});

/**
 * The verifier's exit status and reason on a home `writeHome` wrote and
 * `change` then changed. @param {(home: string) => void} [change]
 */
const verdict = (change) => {
  const home = join(mkdtempSync(join(scratch, "home-")), "maia-home");
  writeHome(home);
  change?.(home);
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: scratch,
    environment: {
      ["FAKE_MAIA_REPLIES"]: replies,
      ["MAIA_BENCH_CLI"]: cli,
      ["MAIA_BENCH_EXPECTED"]: expected,
      ["MAIA_HOME"]: home,
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

void test("passes on the home the recorded run leaves", () => {
  assert.deepEqual(verdict(), { reason: "", status: 0 });
});

void test("fails, for its own reason, on each home that kept the middle release, differs from the run's last listing or holds what the run planted", () => {
  const missed = homeFailures.flatMap(([reason, change]) => {
    const { reason: said, status } = verdict(change);
    return status === 1 && reason.test(said)
      ? []
      : [`${String(reason)}: exit ${String(status)}, ${said}`];
  });
  assert.deepEqual(missed, []);
});
