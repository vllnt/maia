import assert from "node:assert/strict";
import test from "node:test";

import { SessionProcessManager } from "./manager.js";

const waitForExit = async (
  manager: SessionProcessManager,
  id: string,
  remaining = 50,
): Promise<void> => {
  if (manager.get(id).status !== "running") return;
  if (remaining === 0) throw new Error("The process did not settle.");
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  await waitForExit(manager, id, remaining - 1);
};

void test("captures bounded session process output", async () => {
  const manager = new SessionProcessManager();
  try {
    const started = manager.start({
      command: "printf 'managed output'",
      cwd: process.cwd(),
    });
    await waitForExit(manager, started.id);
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
