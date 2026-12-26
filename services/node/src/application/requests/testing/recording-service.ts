import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

/** A service whose every method records its call and fails with its name. */
export const recording = (name: string, calls: string[]): object =>
  new Proxy(
    {},
    {
      get: (_target, key) => () => {
        calls.push(`${name}.${String(key)}`);
        return Effect.fail(
          makeNodeRuntimeError("storage_conflict", `${name}.${String(key)}`),
        );
      },
    },
  );
