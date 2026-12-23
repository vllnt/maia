import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { temporaryRepository } from "../fixtures/fake-nodes.mjs";

/**
 * A stress run in a process of its own meets a real SIGINT or SIGTERM while a
 * create is pending. The run must stop its Sessions with the lab lock held and
 * the gateway open, close the gateway, then release the lock.
 */

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "interrupted-run.mjs",
);

/** @type {Array<string>} */
const roots = [];

after(() => {
  roots.forEach((root) => {
    rmSync(dirname(root), { force: true, recursive: true });
  });
});

/** Runs the script, signals it when it prints `ready`, and returns its report. @param {"SIGINT" | "SIGTERM"} signal */
const interrupted = async (signal) => {
  const root = temporaryRepository();
  roots.push(root);
  const child = spawn(process.execPath, [script, root], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
    output += chunk.toString("utf8");
    if (output.includes("ready\n") && !child.killed) child.kill(signal);
  });
  const code = await new Promise((resolve) => {
    child.once("close", resolve);
  });
  const report = output.trim().split("\n").at(-1) ?? "";
  return {
    code,
    report: /** @type {Record<string, unknown>} */ (JSON.parse(report)),
  };
};

/** @type {ReadonlyArray<"SIGINT" | "SIGTERM">} */
const signals = ["SIGINT", "SIGTERM"];

signals.forEach((signal) => {
  void test(
    `${signal} stops every Session, then closes the gateway, then releases the lock`,
    { timeout: 30_000 },
    async () => {
      const { code, report } = await interrupted(signal);
      assert.equal(code, 0);
      assert.equal(report.interrupted, true);
      assert.equal(report.failed, true);
      assert.equal(report.stopped, true);
      assert.deepEqual(report.unresolved, []);
      assert.ok(Number(report.sessions) >= 1);
      assert.deepEqual(
        report.stops,
        Array.from({ length: Number(report.sessions) }, () => "up+held"),
      );
      const trace = /** @type {ReadonlyArray<string>} */ (report.trace);
      assert.equal(trace.includes("up+free"), false);
      assert.equal(trace.at(-1), "down+free");
      assert.deepEqual(report.listeners, { sigint: 0, sigterm: 0 });
    },
  );
});
