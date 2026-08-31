import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import process from "node:process";
import test from "node:test";

import { createOwnedProcessSupervisor } from "./owned-process.mjs";

void test("runs a bounded direct child and captures its exact result", async () => {
  const supervisor = createOwnedProcessSupervisor();
  try {
    const result = await supervisor.run({
      arguments: ["--eval", "process.stdout.write('ok')"],
      command: process.execPath,
      label: "bounded fixture",
      maximumOutputBytes: 16,
      timeoutMilliseconds: 5000,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "ok");
    assert.equal(result.stderr, "");
  } finally {
    await supervisor.close();
  }
});

/** @param {{ arguments: string[]; label: string; maximumOutputBytes: number; timeoutMilliseconds: number }} input */
const assertIncompleteChild = async (input) => {
  const supervisor = createOwnedProcessSupervisor();
  try {
    await assert.rejects(
      supervisor.run({ ...input, command: process.execPath }),
      /cleanup_unknown/u,
    );
  } finally {
    await supervisor.close();
  }
};

void test("fails cleanup_unknown on timeout and output overflow", async () => {
  const fixtures = [
    {
      arguments: ["--eval", "setInterval(() => {}, 1000)"],
      label: "timeout fixture",
      maximumOutputBytes: 16,
      timeoutMilliseconds: 25,
    },
    {
      arguments: ["--eval", "process.stdout.write('x'.repeat(1024))"],
      label: "overflow fixture",
      maximumOutputBytes: 16,
      timeoutMilliseconds: 5000,
    },
  ];
  await Promise.all(fixtures.map(assertIncompleteChild));
});

void test("cleans an active owned child without reporting a false cleanup_unknown", async () => {
  const supervisor = createOwnedProcessSupervisor();
  const handle = supervisor.start({
    arguments: ["--eval", "setInterval(() => {}, 1000)"],
    command: process.execPath,
    label: "active cleanup fixture",
    maximumOutputBytes: 16,
  });
  try {
    await supervisor.cleanup();
    const exit = await handle.closed;
    assert.ok(exit.code !== null || exit.signal !== null);
  } finally {
    await supervisor.close();
  }
});

const signalFixtureSource = () => {
  const moduleUrl = new globalThis.URL("owned-process.mjs", import.meta.url)
    .href;
  return `
import { createOwnedProcessSupervisor } from ${JSON.stringify(moduleUrl)};
const supervisor = createOwnedProcessSupervisor();
const handle = supervisor.start({
  arguments: ["--eval", "setInterval(() => {}, 1000)"],
  command: process.execPath,
  label: "signal fixture",
  maximumOutputBytes: 16,
});
process.stdout.write("ready\\n");
try {
  await supervisor.awaitResult(handle, 30_000);
} catch (error) {
  process.stderr.write(String(error instanceof Error ? error.message : error));
  process.exitCode = 1;
} finally {
  await supervisor.close();
}
`;
};

/** @param {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable>} child */
const collectSignalFixtureOutput = (child) => {
  const output = { stderr: "", stdout: "" };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on(
    "data",
    /** @param {string} chunk */ (chunk) => {
      output.stdout += chunk;
      if (output.stdout.includes("ready\n")) child.kill("SIGTERM");
    },
  );
  child.stderr.on(
    "data",
    /** @param {string} chunk */ (chunk) => {
      output.stderr += chunk;
    },
  );
  return output;
};

/** @param {import("node:child_process").ChildProcess} child */
const waitForSignalFixture = (child) =>
  Promise.race([
    new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        resolve({ code, signal });
      });
    }),
    new Promise((_, reject) => {
      globalThis
        .setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("signal fixture exceeded its test deadline"));
        }, 10_000)
        .unref();
    }),
  ]);

void test("converts SIGTERM into bounded cleanup_unknown", async () => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "--eval", signalFixtureSource()],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const output = collectSignalFixtureOutput(child);
  const exit =
    /** @type {{ code: number | null; signal: NodeJS.Signals | null }} */ (
      await waitForSignalFixture(child)
    );
  assert.equal(exit.code, 1);
  assert.match(output.stderr, /cleanup_unknown/u);
});
