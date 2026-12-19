import {
  type ChildProcess,
  type ChildProcessByStdio,
  spawn,
} from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { type NodeShutdownClient, openNode, whenReady } from "./node.ts";

/** Spawns a real child process with piped stdio that stays alive until signaled. */
const spawnSleeper = (): ChildProcessByStdio<null, Readable, Readable> =>
  spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: ["ignore", "pipe", "pipe"],
  });

/** Whether the OS process with `pid` still exists. */
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
};

/** A fresh temporary folder and a cleanup callback that deletes it. */
const makeFolder = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-web-node-test-"));
  const remove = () => {
    rmSync(root, { force: true, recursive: true });
  };
  return { remove, root };
};

describe("e2e test Node lifecycle", () => {
  it("terminates and reaps the child and removes the folder when discovery rejects", async () => {
    const { remove, root } = makeFolder();
    const spawned: { child?: ChildProcess } = {};
    const discoveryError = new Error("discovery failed");
    try {
      await expect(
        openNode({
          connect: () => Promise.reject(discoveryError),
          environment: { ["NODE_ENV"]: "test" },
          launch: () => {
            spawned.child = spawnSleeper();
            return Promise.resolve(spawned.child);
          },
          prepare: () => Promise.resolve(),
          remove,
          root,
        }),
      ).rejects.toBe(discoveryError);
      const pid = spawned.child?.pid ?? 0;
      expect(pid).toBeGreaterThan(0);
      expect(
        spawned.child?.exitCode !== null || spawned.child?.signalCode !== null,
      ).toBe(true);
      expect(isAlive(pid)).toBe(false);
      expect(existsSync(root)).toBe(false);
    } finally {
      spawned.child?.kill("SIGKILL");
      remove();
    }
  });

  it("terminates and reaps the child and removes the folder when shutdown RPC rejects", async () => {
    const { remove, root } = makeFolder();
    const spawned: { child?: ChildProcess } = {};
    const shutdownError = new Error("shutdown RPC rejected");
    const client: NodeShutdownClient = {
      shutdown: () => Promise.reject(shutdownError),
    };
    try {
      const node = await openNode({
        connect: () =>
          Promise.resolve({ client, origin: "http://127.0.0.1:41000" }),
        environment: { ["NODE_ENV"]: "test" },
        launch: () => {
          spawned.child = spawnSleeper();
          return Promise.resolve(spawned.child);
        },
        prepare: () => Promise.resolve(),
        remove,
        root,
      });
      await expect(node.stop()).rejects.toBe(shutdownError);
      const pid = spawned.child?.pid ?? 0;
      expect(pid).toBeGreaterThan(0);
      expect(
        spawned.child?.exitCode !== null || spawned.child?.signalCode !== null,
      ).toBe(true);
      expect(isAlive(pid)).toBe(false);
      expect(existsSync(root)).toBe(false);
    } finally {
      spawned.child?.kill("SIGKILL");
      remove();
    }
  });

  it("resolves exited when the Node process ends on its own, without stopping it", async () => {
    const { remove, root } = makeFolder();
    const spawned: { child?: ChildProcess } = {};
    const client: NodeShutdownClient = {
      shutdown: () =>
        Promise.resolve({ accepted: true, method: "node.shutdown" }),
    };
    try {
      const node = await openNode({
        connect: () =>
          Promise.resolve({ client, origin: "http://127.0.0.1:41000" }),
        environment: { ["NODE_ENV"]: "test" },
        launch: () => {
          spawned.child = spawnSleeper();
          return Promise.resolve(spawned.child);
        },
        prepare: () => Promise.resolve(),
        remove,
        root,
      });
      const exited = node.exited().then(() => "exited");
      const pid = spawned.child?.pid ?? 0;
      expect(isAlive(pid)).toBe(true);
      spawned.child?.kill("SIGKILL");
      await expect(exited).resolves.toBe("exited");
      await expect(node.exited()).resolves.toBeUndefined();
      expect(existsSync(root)).toBe(true);
    } finally {
      spawned.child?.kill("SIGKILL");
      remove();
    }
  });

  it("removes the folder when prepare rejects before launch", async () => {
    const { remove, root } = makeFolder();
    const prepareError = new Error("prepare failed");
    try {
      await expect(
        openNode({
          connect: () => Promise.reject(new Error("unreachable")),
          environment: { ["NODE_ENV"]: "test" },
          launch: () => Promise.reject(new Error("unreachable")),
          prepare: () => Promise.reject(prepareError),
          remove,
          root,
        }),
      ).rejects.toBe(prepareError);
      expect(existsSync(root)).toBe(false);
    } finally {
      remove();
    }
  });

  it("reaps the child before rejecting and removes the folder on readiness timeout", async () => {
    const { remove, root } = makeFolder();
    const spawned: { child?: ChildProcess } = {};
    try {
      await expect(
        openNode({
          connect: () => Promise.reject(new Error("unreachable")),
          environment: { ["NODE_ENV"]: "test" },
          launch: () => {
            const child = spawnSleeper();
            spawned.child = child;
            return whenReady(child, { text: "booting" }, 50);
          },
          prepare: () => Promise.resolve(),
          remove,
          root,
        }),
      ).rejects.toThrow(/not ready in time/u);
      const pid = spawned.child?.pid ?? 0;
      expect(pid).toBeGreaterThan(0);
      expect(
        spawned.child?.exitCode !== null || spawned.child?.signalCode !== null,
      ).toBe(true);
      expect(isAlive(pid)).toBe(false);
      expect(existsSync(root)).toBe(false);
    } finally {
      spawned.child?.kill("SIGKILL");
      remove();
    }
  });

  it("handles spawn errors cleanly and removes the folder", async () => {
    const { remove, root } = makeFolder();
    try {
      await expect(
        openNode({
          connect: () => Promise.reject(new Error("unreachable")),
          environment: { ["NODE_ENV"]: "test" },
          launch: () => {
            const missing = spawn(join(root, "no-such-maia-binary"), [], {
              stdio: ["ignore", "pipe", "pipe"],
            });
            return whenReady(missing, { text: "" }, 5000);
          },
          prepare: () => Promise.resolve(),
          remove,
          root,
        }),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(existsSync(root)).toBe(false);
    } finally {
      remove();
    }
  });
});
