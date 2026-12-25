import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { cli, sandboxFixture, tearDown } from "./measure-node.mjs";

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

void test("cli returns the answer of a CLI that exits without reading its input", async () => {
  const folder = mkdtempSync(join(tmpdir(), "maia-measure-node-"));
  try {
    const program = join(folder, "maia");
    writeFileSync(
      program,
      `#!/bin/sh\nprintf '%s' '{"ok":true,"result":{"result":{"answer":42}}}'\n`,
      { mode: 0o755 },
    );
    const fixture = {
      bin: folder,
      environment: { ["MAIA_BENCH_CLI"]: program },
      repository: folder,
      root: folder,
    };
    // 8 MiB cannot fit in the pipe, so the write meets the closed end.
    const answer = await cli(fixture, ["ask"], "x".repeat(8 * 1024 * 1024));
    assert.deepEqual(answer, { answer: 42 });
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});
