import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import process from "node:process";
import test from "node:test";

import { sandboxFixture, tearDown } from "./measure-node.mjs";

/** A process that runs until a signal ends it, as a Node does. */
const idle = () =>
  spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    cwd: tmpdir(),
    stdio: "ignore",
  });

void test("tearDown stops the Node the fixture still tracks and never signals a PID it forgot", async () => {
  const live = idle();
  const forgotten = idle();
  const fixture = await sandboxFixture();
  try {
    const ended = once(live, "exit");
    fixture.nodes.push(Number(live.pid));
    await tearDown(fixture, { pid: Number(forgotten.pid), spawnedAt: 0 });
    const [, signal] = await ended;
    assert.equal(signal, "SIGTERM", "the live Node gets SIGTERM first");
    assert.doesNotThrow(() => {
      process.kill(Number(forgotten.pid), 0);
    }, "the forgotten PID keeps running");
    assert.deepEqual(fixture.nodes, []);
  } finally {
    live.kill("SIGKILL");
    forgotten.kill("SIGKILL");
  }
});
