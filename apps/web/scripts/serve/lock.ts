import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { Data, Effect } from "effect";

/** Another swap holds the lock. */
export class BusyError extends Data.TaggedError("BusyError") {}

/** The swap cannot create or remove its lock file. */
export class LockError extends Data.TaggedError("LockError")<{
  readonly message: string;
}> {}

/**
 * A swap ends by itself within 120 s, so a lock older than this belongs to a
 * swap that died (or to a recycled process ID), and the next swap takes it over.
 */
export const LOCK_MAX_AGE_MS = 150_000;

const PRIVATE_FILE_MODE = 0o600;

const hasCode = (cause: unknown, code: string): boolean =>
  cause instanceof Error && "code" in cause && cause.code === code;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return hasCode(error, "EPERM");
  }
};

/** Makes the lock file, which names this process. False when it already exists. */
const create = async (path: string): Promise<boolean> => {
  try {
    const file = await open(path, "wx", PRIVATE_FILE_MODE);
    await file.writeFile(`${String(process.pid)}\n`);
    await file.close();
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  }
};

/** A lock is stale when its process no longer runs or it outlived the longest swap. */
const isStale = async (path: string): Promise<boolean> => {
  try {
    const [text, info] = await Promise.all([
      readFile(path, "utf8"),
      stat(path),
    ]);
    const pid = Number.parseInt(text, 10);
    return (
      !(Number.isInteger(pid) && pid > 0 && isAlive(pid)) ||
      Date.now() - info.mtimeMs > LOCK_MAX_AGE_MS
    );
  } catch (error) {
    return hasCode(error, "ENOENT");
  }
};

const acquire = async (path: string): Promise<boolean> => {
  if (await create(path)) return true;
  if (!(await isStale(path))) return false;
  await rm(path, { force: true });
  return create(path);
};

/** Removes the lock while it still names this process, never another swap's. */
const release = async (path: string): Promise<void> => {
  const text = await readFile(path, "utf8").catch(() => "");
  if (Number.parseInt(text, 10) === process.pid)
    await rm(path, { force: true });
};

/**
 * Runs `body` while holding the swap's own lock, `swap.lock` in the state
 * folder: one swap at a time. A second swap fails with `BusyError` at once
 * and changes nothing.
 */
export const withSwapLock = <TValue, TError, TContext>(
  root: string,
  body: Effect.Effect<TValue, TError, TContext>,
): Effect.Effect<TValue, BusyError | LockError | TError, TContext> => {
  const path = join(root, "swap.lock");
  return Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: () => new LockError({ message: "The swap lock is unavailable." }),
      try: async () => {
        await mkdir(root, { recursive: true });
        return acquire(path);
      },
    }).pipe(
      Effect.flatMap((held) =>
        held ? Effect.void : Effect.fail(new BusyError()),
      ),
    ),
    () => body,
    () => Effect.promise(() => release(path)),
  );
};
