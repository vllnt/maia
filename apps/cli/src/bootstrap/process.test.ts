import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import process from "node:process";
import { text } from "node:stream/consumers";
import test from "node:test";
import { fileURLToPath } from "node:url";

const COMMAND = fileURLToPath(new URL("testing/command.js", import.meta.url));
// The command ends in well under a second; the guard stops a hang.
const HANG_GUARD_MS = 15_000;

/** Runs the command; a hang ends with the guard's SIGTERM as its exit. */
const run = async (code: number, stdoutBytes: number, readStdout: boolean) => {
  const child = spawn(
    process.execPath,
    [COMMAND, String(code), String(stdoutBytes)],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const hangGuard = setTimeout(() => {
    child.kill();
  }, HANG_GUARD_MS);
  if (readStdout) child.stdout.resume();
  else child.stdout.destroy();
  const [stderr, [exitCode, signal]] = await Promise.all([
    text(child.stderr),
    once(child, "exit") as Promise<[null | number, NodeJS.Signals | null]>,
  ]);
  clearTimeout(hangGuard);
  return { exit: signal ?? exitCode, stderr };
};

void test("exits 0 although a socket stays open", async () => {
  assert.deepEqual(await run(0, 16, true), { exit: 0, stderr: "" });
});

void test("keeps the code and prints nothing when the stdout reader closes early", async () => {
  assert.deepEqual(await run(3, 8_000_000, false), { exit: 3, stderr: "" });
});
