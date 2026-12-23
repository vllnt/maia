import { join } from "node:path";

import { Effect, FileSystem, type Layer } from "effect";

import type { ReleaseLayout } from "../../release/index.js";

export type ReleaseWorld = {
  /** The user's home as the code under test sees it: the one pnpm must not use. */
  readonly ambientHome: string;
  readonly binDirectory: string;
  readonly configuration: Layer.Layer<never>;
  readonly home: string;
  readonly layout: ReleaseLayout;
  readonly log: string;
  readonly runtimeRoot: string;
};

/** Makes `home`, `binDirectory` and `runtimeRoot`, and a `config.toml` naming the root. */
export const makeHome = (paths: {
  readonly binDirectory: string;
  readonly home: string;
  readonly runtimeRoot: string;
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(Object.values(paths), (path) =>
      fileSystem.makeDirectory(path, { mode: 0o700 }),
    );
    yield* fileSystem.writeFileString(
      join(paths.home, "config.toml"),
      `[runtime]\nroot = ${JSON.stringify(paths.runtimeRoot)}\n`,
    );
  });
