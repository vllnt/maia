import { minimumLogLevel, readMaiaConfig } from "@maiaos/agent/config";
import { Effect, type FileSystem, References } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { applyNetworkSettings } from "./network.js";
import {
  CurrentNodeSettings,
  CurrentRuntimeSettings,
} from "./node-settings.js";

/** `sysexits.h` EX_SOFTWARE, the code the Node CLI gives a failure that is not a usage error. */
const EXIT_SOFTWARE = 70;

/** Help and version print and leave, so a broken `config.toml` never blocks them. */
const INFORMATIONAL = new Set([
  "--help",
  "--version",
  "-h",
  "-v",
  "help",
  "version",
]);

/** The one warning a deprecated `runtime.profile` gets; the schema keeps the key and the Node ignores it. */
export const RUNTIME_PROFILE_WARNING =
  "config.toml: runtime.profile is deprecated and ignored; remove it. --profile (or MAIA_PROFILE) picks the profile.\n";

const applyProcessSettings = (report: (message: string) => void) =>
  Effect.gen(function* () {
    const config = yield* readMaiaConfig.pipe(
      Effect.mapError((error) =>
        makeNodeRuntimeError("configuration_invalid", error.message),
      ),
    );
    if (config.runtime.profile !== undefined) report(RUNTIME_PROFILE_WARNING);
    yield* applyNetworkSettings(config.network);
    return {
      level: minimumLogLevel(config),
      runtime: config.runtime,
      settings: config.node,
    };
  });

/**
 * Runs a `maia-node` command under the settings of `config.toml`: the proxy and
 * the trusted authorities for every outbound call, `log.level` as the least
 * severe record any log writes, and the `[node]` and `[runtime]` tables. A
 * deprecated `runtime.profile` gets one warning through `report`. An invalid file or
 * setting fails at start, before the command runs: `report` gets the message
 * and the exit code is 70. Help and version never read the file.
 */
export const withProcessSettings =
  (
    arguments_: readonly string[],
    report: (message: string) => void,
  ): ((
    command: Effect.Effect<number>,
  ) => Effect.Effect<number, never, FileSystem.FileSystem>) =>
  (command) =>
    INFORMATIONAL.has(arguments_[0] ?? "")
      ? command
      : Effect.scoped(
          Effect.flatMap(
            applyProcessSettings(report),
            ({ level, runtime, settings }) =>
              command.pipe(
                Effect.provideService(References.MinimumLogLevel, level),
                Effect.provideService(CurrentNodeSettings, settings),
                Effect.provideService(CurrentRuntimeSettings, runtime),
              ),
          ),
        ).pipe(
          Effect.catch((error: NodeRuntimeError) =>
            Effect.sync(() => {
              report(`${error.message}\n`);
              return EXIT_SOFTWARE;
            }),
          ),
        );
