import {
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeGate, sleep } from "../../testing/timing.ts";

import { LOCK_MAX_AGE_MS, withSwapLock } from "./lock.ts";

/** A process ID that is not running: far above any pid the kernel hands out. */
const DEAD_PID = 2_147_483_646;

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

describe("the swap lock", () => {
  let root = "";
  let lock = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-web-lock-"));
    lock = join(root, "swap.lock");
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it("holds the lock while the body runs and removes it after", async () => {
    const seen = await Effect.runPromise(
      withSwapLock(
        root,
        Effect.promise(() => readFile(lock, "utf8")),
      ),
    );
    expect(seen).toBe(`${String(process.pid)}\n`);
    expect(await exists(lock)).toBe(false);
  });

  it("removes the lock after a failing body", async () => {
    const tag = await Effect.runPromise(
      Effect.flip(withSwapLock(root, Effect.fail("body failed"))),
    );
    expect(tag).toBe("body failed");
    expect(await exists(lock)).toBe(false);
  });

  it("refuses a second swap at once with BusyError and keeps the first one's lock", async () => {
    const gate = makeGate();
    const first = Effect.runPromise(
      withSwapLock(
        root,
        Effect.promise(() => gate.opened),
      ),
    );
    await sleep(50);
    const second = await Effect.runPromise(
      Effect.flip(withSwapLock(root, Effect.void)),
    );
    expect(second._tag).toBe("BusyError");
    expect(await exists(lock)).toBe(true);
    gate.open();
    await first;
    expect(await exists(lock)).toBe(false);
  });

  it("takes over a lock whose process no longer runs", async () => {
    await writeFile(lock, `${String(DEAD_PID)}\n`);
    const ran = await Effect.runPromise(withSwapLock(root, Effect.succeed(1)));
    expect(ran).toBe(1);
  });

  it("takes over a lock that outlived the longest swap, even when its pid runs", async () => {
    await writeFile(lock, `${String(process.ppid)}\n`);
    const old = new Date(Date.now() - LOCK_MAX_AGE_MS - 5000);
    await utimes(lock, old, old);
    const ran = await Effect.runPromise(withSwapLock(root, Effect.succeed(2)));
    expect(ran).toBe(2);
  });

  it("refuses while a running process holds a fresh lock", async () => {
    await writeFile(lock, `${String(process.ppid)}\n`);
    const error = await Effect.runPromise(
      Effect.flip(withSwapLock(root, Effect.void)),
    );
    expect(error._tag).toBe("BusyError");
    expect(await readFile(lock, "utf8")).toBe(`${String(process.ppid)}\n`);
  });
});
