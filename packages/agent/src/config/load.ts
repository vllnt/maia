import { Config, Effect, Option } from "effect";
import * as FileSystem from "effect/FileSystem";

import { resolveMaiaConfigPath } from "../home/index.js";

import { MaiaConfigError, parseMaiaConfig } from "./config.js";
import type { MaiaConfig } from "./schema.js";

const mayBeMissing = Effect.orElseSucceed(
  Config.option(Config.String("MAIA_HOME")),
  Option.none,
);

const decode = (file: string, text: string) =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(parseMaiaConfig({ file, text }));
    } catch (error) {
      return error instanceof MaiaConfigError
        ? Effect.fail(error)
        : Effect.die(error);
    }
  });

/**
 * The `config.toml` in the Maia home, decoded with defaults filled in. No
 * file means the defaults; a file the process cannot open, or one the schema
 * refuses, fails as `MaiaConfigError`.
 */
export const readMaiaConfig: Effect.Effect<
  MaiaConfig,
  MaiaConfigError,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  const home = yield* mayBeMissing;
  const file = resolveMaiaConfigPath(
    Option.match(home, {
      onNone: () => ({}),
      onSome: (maiaHome) => ({ ["MAIA_HOME"]: maiaHome }),
    }),
  );
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem.readFileString(file).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed("")
        : Effect.fail(
            new MaiaConfigError({
              file,
              message: `${file}: the file could not be read.`,
              problems: [],
            }),
          ),
    ),
  );
  return yield* decode(file, text);
});
