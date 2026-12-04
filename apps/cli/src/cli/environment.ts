import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** The variables that stand in for `--node`, `--no-input` and `--profile`. */
export type EnvironmentOptions = {
  readonly noColor?: string;
  readonly node?: string;
  readonly noInput?: string;
  readonly profile?: string;
};

const readVariable = (name: string): Effect.Effect<string | undefined> =>
  Effect.map(
    Effect.orElseSucceed(Config.option(Config.String(name)), Option.none),
    (value) => Option.getOrUndefined(value),
  );

/**
 * `MAIA_PROFILE`, `MAIA_NODE` and `MAIA_NO_INPUT` stand in for their flags; a
 * flag wins. Config reads them, and loads Effect Schema, so the CLI imports
 * this module for Node-backed commands and keeps it off `help` and `version`.
 */
export const environmentOptions: Effect.Effect<EnvironmentOptions> = Effect.gen(
  function* () {
    return {
      noColor: yield* readVariable("NO_COLOR"),
      node: yield* readVariable("MAIA_NODE"),
      noInput: yield* readVariable("MAIA_NO_INPUT"),
      profile: yield* readVariable("MAIA_PROFILE"),
    };
  },
);
