import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";

import { serverProcesses, stoppedWhileStarting } from "./preview-stop.mjs";

/**
 * The preview-stop runner against a stand-in CLI
 * (`fake-preview-maia.sh`) whose preview start runs a dev server of two
 * processes, and the story's verifier on what the runner recorded. A stop
 * that ends the server before it answers passes; one that answers first
 * and ends the server later fails, and so does a stop that goes out once
 * the start failed on its own.
 *
 * @typedef {"at-once" | "late" | "on-its-own"} Stop how the stand-in's stop ends the server
 */

const here = dirname(fileURLToPath(import.meta.url));
const fake = join(here, "../../fixtures/bench-stories/fake-preview-maia.sh");
const verifier = join(here, "../stories/verifiers/preview-stop.mjs");
const scratch = mkdtempSync(join(tmpdir(), "maia-preview-stop-runner-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

/**
 * Waits until no process carries `marker`, so no test leaves a server
 * behind.
 * @param {string} marker @param {number} [tries]
 * @returns {Promise<void>}
 */
const gone = async (marker, tries = 200) => {
  if (serverProcesses(marker) === 0 || tries === 0) return;
  await sleep(100);
  return gone(marker, tries - 1);
};

/**
 * The verifier's exit status and reason on `expected`, a run's record,
 * reading the Session through the stand-in CLI.
 * @param {string} cli @param {string} root @param {string} expected
 */
const judged = (cli, root, expected) => {
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: root,
    environment: {
      ["FAKE_PREVIEW_STATE"]: root,
      ["MAIA_BENCH_CLI"]: cli,
      ["MAIA_BENCH_EXPECTED"]: expected,
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/**
 * A fresh folder that holds the stand-in CLI, as `maia`, and the word its
 * server's processes carry, and a fixture that runs that CLI.
 * @param {Stop} stop
 */
const standIn = (stop) => {
  const root = mkdtempSync(join(scratch, `${stop}-`));
  const marker = ["fake", "dev", "preview", randomUUID()].join("-");
  writeFileSync(join(root, "marker"), marker);
  const cli = join(root, "maia");
  writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
    mode: 0o755,
  });
  const environment = {
    ["FAKE_PREVIEW_STATE"]: root,
    ["FAKE_PREVIEW_STOP"]: stop,
    ["MAIA_BENCH_CLI"]: cli,
    ["PATH"]: process.env.PATH ?? "",
  };
  const fixture = /** @type {never} */ ({
    bin: root,
    environment,
    repository: root,
    root,
  });
  return { cli, fixture, marker, root };
};

/**
 * One run of the runner against the stand-in CLI whose stop behaves as
 * `stop` says: what it recorded, and the verifier's verdict on that.
 * @param {Stop} stop
 */
const ranWith = async (stop) => {
  const { cli, fixture, marker, root } = standIn(stop);
  const run = await stoppedWhileStarting(
    fixture,
    "session_fake_preview",
    marker,
  );
  const expected = join(root, "run.json");
  writeFileSync(expected, JSON.stringify(run));
  const verdict = judged(cli, root, expected);
  await gone(marker);
  return { run, verdict };
};

void test("a stop that ends the dev server before it answers passes, with both processes counted while the start waited", async () => {
  const { run, verdict } = await ranWith("at-once");
  assert.equal(verdict.status, 0, verdict.reason);
  assert.deepEqual(
    { after: run.after, before: run.before, waiting: run.waiting },
    { after: 0, before: 2, waiting: true },
  );
});

void test("a stop that answers first and ends the dev server 5 seconds later fails: the runner counts at once, with no grace", async () => {
  const { run, verdict } = await ranWith("late");
  assert.equal(run.after, 2);
  assert.equal(verdict.status, 1);
  assert.match(
    verdict.reason,
    /2 process\(es\) of the dev server still ran once the stop and the start answered/u,
  );
});

void test("a stop that goes out once the start failed on its own fails: the runner records that the start no longer waited", async () => {
  const { run, verdict } = await ranWith("on-its-own");
  assert.equal(run.waiting, false);
  assert.equal(verdict.status, 1);
  assert.match(
    verdict.reason,
    /the preview start had answered before maia session stop went out/u,
  );
});
