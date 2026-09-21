import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import { Effect } from "effect";

export type NativeFixtureChild = ChildProcessByStdio<Writable, Readable, null>;

const terminate = (owned: NativeFixtureChild, fail: (error: Error) => void) => {
  try {
    if (!owned.stdin.destroyed && !owned.stdin.writableEnded) owned.stdin.end();
  } catch (error) {
    fail(
      error instanceof Error
        ? error
        : new Error("Native fixture stdin cleanup failed"),
    );
  }
  try {
    if (!owned.kill()) fail(new Error("Native fixture termination failed"));
  } catch (error) {
    fail(
      error instanceof Error
        ? error
        : new Error("Native fixture termination failed"),
    );
  }
};

// Effect owns the deadline; the adapter owns its native subscriptions.
export const settleChild = (owned: NativeFixtureChild) =>
  Effect.callback<unknown, Error>((resume) => {
    if (owned.exitCode !== null || owned.signalCode !== null) {
      resume(Effect.void);
      return;
    }
    let failure: Error | undefined;
    const cleanup = () => {
      owned.removeListener("exit", onExit);
      owned.removeListener("error", onError);
      owned.stdin.removeListener("error", onError);
    };
    const onExit = () => {
      cleanup();
      resume(failure ? Effect.fail(failure) : Effect.void);
    };
    const onError = (error: Error) => {
      failure ??= error;
      if (owned.pid === undefined) onExit();
    };
    owned.once("exit", onExit);
    owned.on("error", onError);
    owned.stdin.on("error", onError);
    terminate(owned, onError);
    return Effect.sync(cleanup);
  }).pipe(Effect.timeout("2 seconds"));

// Preserve teardown failures as defects: finalizers must be infallible typed,
// but a failed teardown must still fail the test.
export const releaseChild = (owned: NativeFixtureChild) =>
  settleChild(owned).pipe(Effect.orDie);
