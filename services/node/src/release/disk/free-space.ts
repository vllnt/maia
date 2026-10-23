import { statfs } from "node:fs/promises";

import { Context, Effect, Layer } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The bytes an ordinary user can still write on the filesystem that holds a path. */
export class FreeSpace extends Context.Service<
  FreeSpace,
  {
    readonly available: (
      path: string,
    ) => Effect.Effect<number, NodeRuntimeError>;
  }
>()("@maiaos/node/release/FreeSpace") {}

/** The one place release code asks the operating system for free space (`statfs`). */
export const freeSpaceLayer = Layer.succeed(
  FreeSpace,
  FreeSpace.of({
    available: (path) =>
      Effect.tryPromise({
        catch: () =>
          makeNodeRuntimeError(
            "release_failed",
            `Could not read the free space of ${path}.`,
          ),
        try: () => statfs(path),
      }).pipe(Effect.map(({ bavail, bsize }) => bavail * bsize)),
  }),
);
