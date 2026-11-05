import { type ChildProcess, spawn } from "node:child_process";

import { Effect, type Scope } from "effect";

/** The longest a test waits for the holder to start or stop; a hang guard. */
const HANG_GUARD = "15 seconds";

const HOLD = `const { DatabaseSync } = require("node:sqlite"); const database = new DatabaseSync(process.argv[1]); database.exec("PRAGMA journal_mode=WAL"); database.exec("PRAGMA locking_mode=EXCLUSIVE"); database.exec("BEGIN EXCLUSIVE"); database.exec("CREATE TABLE IF NOT EXISTS held (value TEXT)"); process.stdout.write("held\\n"); process.stdin.on("end", () => { database.close(); process.exit(0); }); process.stdin.resume();`;

/** A process that holds the write lock of a database. */
export type LockHolder = {
  /** Lets the lock go and waits for the process to end; safe to run twice. */
  readonly release: Effect.Effect<void>;
};

type Started = {
  readonly exited: Promise<void>;
  readonly process: ChildProcess;
  readonly ready: Promise<void>;
};

/** Starts the holder; `ready` settles on its `held` line, a spawn error or an exit. */
const startHolder = (path: string): Started => {
  const child = spawn(process.execPath, ["-e", HOLD, path], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      resolve();
    });
    child.once("error", () => {
      resolve();
    });
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.once("data", () => {
      resolve();
    });
    child.once("error", reject);
    child.once("exit", () => {
      reject(new Error(`the lock holder exited before it held: ${stderr}`));
    });
  });
  return { exited, process: child, ready };
};

/** Ends the holder by closing its input, and kills it if it does not end. */
const stopHolder = ({ exited, process: child }: Started) =>
  Effect.try(() => child.stdin?.end()).pipe(
    Effect.ignore,
    Effect.andThen(Effect.promise(async () => exited)),
    Effect.timeout(HANG_GUARD),
    Effect.catch(() =>
      Effect.promise(async () => {
        child.kill("SIGKILL");
        await exited;
      }),
    ),
  );

/**
 * Starts a process that holds the exclusive write lock of the SQLite database
 * at `path` and returns once it prints `held`. The scope ends the process. A
 * start that fails, ends or stays silent fails the effect.
 */
export const holdDatabase = (
  path: string,
): Effect.Effect<LockHolder, Error, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => startHolder(path)),
    stopHolder,
  ).pipe(
    Effect.tap((started) =>
      Effect.tryPromise({
        catch: (error) =>
          error instanceof Error ? error : new Error(String(error)),
        try: async () => started.ready,
      }).pipe(
        Effect.timeout(HANG_GUARD),
        Effect.mapError((error) =>
          error instanceof Error
            ? error
            : new Error("the lock holder timed out"),
        ),
      ),
    ),
    Effect.map((started) => ({ release: stopHolder(started) })),
  );
