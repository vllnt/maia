import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { URL } from "node:url";

import { nodeRootFolder } from "./temporary-directory.mjs";

const helper = new URL("temporary-directory.mjs", import.meta.url).href;

/**
 * A child that makes a directory and prints its path, then exits at once
 * (`exit`) or runs until a signal ends it (`run`).
 * @param {"exit" | "run"} mode
 */
const startChild = async (mode) => {
  const script = `
import { makeTemporaryDirectory } from ${JSON.stringify(helper)};
const directory = makeTemporaryDirectory(${JSON.stringify(join(tmpdir(), "maia-temporary-test-"))});
process.stdout.write(directory.path + "\\n");
if (${JSON.stringify(mode)} === "run") setInterval(() => {}, 1000);
`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [chunk] = await once(child.stdout, "data");
  return { child, path: String(chunk).trim() };
};

/** @param {"SIGINT" | "SIGTERM"} signal */
const killMidRun = async (signal) => {
  const { child, path } = await startChild("run");
  assert.equal(existsSync(path), true);
  const exited = once(child, "exit");
  child.kill(signal);
  const [, endedBy] = await exited;
  assert.equal(existsSync(path), false, `${signal} left ${path}`);
  assert.equal(endedBy, signal, "the signal still ends the process");
};

void test("removes the directory when SIGINT ends the process mid-run", () =>
  killMidRun("SIGINT"));

void test("removes the directory when SIGTERM ends the process mid-run", () =>
  killMidRun("SIGTERM"));

void test("removes the directory when the process exits without removing it", async () => {
  const { child, path } = await startChild("exit");
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.equal(existsSync(path), false);
});

void test("a test Node's root stays out of /tmp on Linux, and keeps /tmp elsewhere", () => {
  const runner = join(homedir(), ".cache");
  assert.equal(nodeRootFolder({ ["RUNNER_TEMP"]: runner }, "linux"), runner);
  assert.equal(
    nodeRootFolder(
      { ["RUNNER_TEMP"]: "/tmp/runner", ["XDG_RUNTIME_DIR"]: runner },
      "linux",
    ),
    runner,
  );
  assert.equal(
    nodeRootFolder({ ["XDG_RUNTIME_DIR"]: "/tmp" }, "linux"),
    runner,
  );
  assert.equal(nodeRootFolder({ ["XDG_RUNTIME_DIR"]: "run" }, "linux"), runner);
  assert.equal(nodeRootFolder({}, "darwin"), "/tmp");
});
