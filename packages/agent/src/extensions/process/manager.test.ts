import assert from "node:assert/strict";
import test from "node:test";

import { SessionProcessManager } from "./manager.js";

type ProcessSnapshot = ReturnType<SessionProcessManager["get"]>;

/**
 * Polls every 10 ms for up to 10 s and returns once the snapshot is ready.
 * The manager runs a login shell, which reads the user's profile before the
 * command, and a busy runner can take more than half a second for that.
 */
const waitUntil = async (
  manager: SessionProcessManager,
  id: string,
  ready: (snapshot: ProcessSnapshot) => boolean,
): Promise<void> => {
  const poll = async (remaining: number): Promise<void> => {
    if (ready(manager.get(id))) return;
    if (remaining === 0) throw new Error("The process did not get ready.");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await poll(remaining - 1);
  };
  await poll(1000);
};

const ended = (snapshot: ProcessSnapshot): boolean =>
  snapshot.status !== "running";

void test("captures bounded session process output", async () => {
  const manager = new SessionProcessManager();
  try {
    const started = manager.start({
      command: "printf 'managed output'",
      cwd: process.cwd(),
    });
    await waitUntil(manager, started.id, ended);
    const completed = manager.get(started.id);
    assert.equal(completed.status, "exited");
    assert.equal(completed.output, "managed output");
    manager.clear(started.id);
    assert.deepEqual(manager.list(), []);
  } finally {
    await manager.shutdown();
  }
});

void test("stops the owned process group", async () => {
  const manager = new SessionProcessManager();
  try {
    const started = manager.start({ command: "sleep 30", cwd: process.cwd() });
    const stopped = await manager.stop(started.id);
    assert.equal(stopped.status, "stopped");
  } finally {
    await manager.shutdown();
  }
});

/**
 * The shell closes its input and keeps running, so a write meets a broken
 * pipe. Node reports that as an `error` event on stdin; without a listener
 * the error goes uncaught in the agent process and fails this test. With
 * one, the error lands in the process's output for the agent to read, and
 * the manager refuses a later write instead of dropping it.
 */
void test("keeps running when a write meets a closed input pipe", async () => {
  const manager = new SessionProcessManager();
  try {
    const started = manager.start({
      command: "exec 0<&-; printf closed; sleep 30",
      cwd: process.cwd(),
    });
    await waitUntil(manager, started.id, ({ output }) =>
      output.includes("closed"),
    );
    manager.write(started.id, "after the reader left\n", false);
    await waitUntil(manager, started.id, ({ output }) =>
      output.includes("EPIPE"),
    );
    assert.equal(manager.get(started.id).status, "running");
    assert.throws(
      () => manager.write(started.id, "never delivered\n", false),
      /no longer accepts input/u,
    );
  } finally {
    await manager.shutdown();
  }
});

void test("refuses a write after the input was ended", async () => {
  const manager = new SessionProcessManager();
  try {
    const started = manager.start({ command: "sleep 30", cwd: process.cwd() });
    manager.write(started.id, "last line\n", true);
    assert.throws(
      () => manager.write(started.id, "never delivered\n", false),
      /no longer accepts input/u,
    );
  } finally {
    await manager.shutdown();
  }
});
