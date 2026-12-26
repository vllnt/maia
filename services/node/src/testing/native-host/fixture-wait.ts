import { readFile } from "node:fs/promises";

import { Clock, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/index.js";

export const fixturePollInterval = "25 millis";
export const fixtureWaitMilliseconds = 5000;

export const waitFor = Effect.fn("DarwinNativeHostTest.waitFor")(function* (
  predicate: () => boolean | Promise<boolean>,
) {
  const deadline = (yield* Clock.currentTimeMillis) + fixtureWaitMilliseconds;
  const poll = (): Effect.Effect<void, NodeRuntimeError> =>
    Effect.gen(function* () {
      if (yield* Effect.promise(() => Promise.resolve(predicate()))) return;
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The native-host test fixture missed its deadline.",
          ),
        );
      }
      yield* Effect.sleep(fixturePollInterval);
      return yield* poll();
    });
  return yield* poll();
});

const completePidList = /^(?:[1-9]\d*\n)+$/u;

const readTextOrEmpty = (path: string): Promise<string> =>
  readFile(path, "utf8").catch(() => "");

/**
 * A fixture creates its pid file before it writes it: wait for every line.
 * `readText` is a seam for the test that scripts what each read returns.
 */
export const readPids = Effect.fn("DarwinNativeHostTest.readPids")(function* (
  path: string,
  readText: (path: string) => Promise<string> = readTextOrEmpty,
) {
  let content = "";
  yield* waitFor(async () => {
    content = await readText(path);
    return completePidList.test(content);
  });
  return content.trim().split("\n").map(Number);
});
