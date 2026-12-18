import { Config, Effect, Option } from "effect";
import * as FileSystem from "effect/FileSystem";

import {
  DEFAULT_PROFILE,
  resolveMaiaConfigPath,
  resolveProfileConfigPath,
} from "../home/index.js";

import { MaiaConfigError, parseMaiaConfig } from "./config.js";
import type { MaiaConfig } from "./schema.js";

/**
 * A profile's settings and the file they came from. `missing` names the
 * profile's own file when it does not exist and the home's file stood in.
 */
export type ProfileConfig = {
  readonly config: MaiaConfig;
  readonly file: string;
  readonly missing?: string;
};

/** One path segment, as the command lines' naming rule allows. */
const PROFILE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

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

/** A file's text, none when it does not exist; any other failure is a config error. */
const readText = (fileSystem: FileSystem.FileSystem, file: string) =>
  fileSystem.readFileString(file).pipe(
    Effect.map(Option.some),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeedNone
        : Effect.fail(
            new MaiaConfigError({
              file,
              message: `${file}: the file could not be read.`,
              problems: [],
            }),
          ),
    ),
  );

/** The decoded file, its defaults when it does not exist. */
const readFile = (fileSystem: FileSystem.FileSystem, file: string) =>
  Effect.flatMap(readText(fileSystem, file), (text) =>
    decode(
      file,
      Option.getOrElse(text, () => ""),
    ),
  );

/**
 * The `config.toml` of `profile`, whole, with defaults filled in: the Maia
 * home's own file for `default`, else `profiles/<name>/config.toml` in the
 * home. Files never merge. For one canary, a named profile whose file does
 * not exist reads the home's file instead and says so in `missing`; no file at all means the
 * defaults. A file the process cannot open, one the schema refuses, or a
 * name that is no single path segment fails as `MaiaConfigError`.
 */
export const readProfileConfig = (
  profile: string,
): Effect.Effect<ProfileConfig, MaiaConfigError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const home = yield* mayBeMissing;
    const environment = Option.match(home, {
      onNone: () => ({}),
      onSome: (maiaHome) => ({ ["MAIA_HOME"]: maiaHome }),
    });
    const fileSystem = yield* FileSystem.FileSystem;
    const shared = resolveMaiaConfigPath(environment);
    if (profile === DEFAULT_PROFILE)
      return { config: yield* readFile(fileSystem, shared), file: shared };
    if (!PROFILE_SEGMENT.test(profile))
      return yield* new MaiaConfigError({
        file: shared,
        message: `Profile ${JSON.stringify(profile)} is not a valid profile name.`,
        problems: [],
      });
    const own = resolveProfileConfigPath(environment, profile);
    const text = yield* readText(fileSystem, own);
    if (Option.isSome(text))
      return { config: yield* decode(own, text.value), file: own };
    return {
      config: yield* readFile(fileSystem, shared),
      file: shared,
      missing: own,
    };
  });

/**
 * The one warning a profile without its own file gets, or none. The
 * fallback to the home's file lasts one canary; a later canary removes it.
 */
export const profileFallbackWarning = ({
  file,
  missing,
}: ProfileConfig): string | undefined =>
  missing === undefined
    ? undefined
    : `${missing} does not exist, so this profile reads ${file} for this canary only; create ${missing} now, as a later canary stops a profile that has none.`;
