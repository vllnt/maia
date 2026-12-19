import { minimumLogLevel } from "@maiaos/agent/config";
import {
  DEFAULT_PROFILE,
  profileFallbackWarning,
  readProfileConfig,
} from "@maiaos/sdk/config";
import { Effect, type FileSystem, References } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { applyNetworkSettings } from "./network.js";
import {
  CurrentAgentSettings,
  CurrentNodeSettings,
  CurrentRuntimeSettings,
} from "./node-settings.js";

/** `sysexits.h` EX_SOFTWARE, the code the Node CLI gives a failure that is not a usage error. */
const EXIT_SOFTWARE = 70;

/** The one warning a deprecated `runtime.profile` gets; the schema keeps the key and the Node ignores it. */
export const RUNTIME_PROFILE_WARNING =
  "config.toml: runtime.profile is deprecated and ignored; remove it. --profile (or MAIA_PROFILE) picks the profile.\n";

const applyProcessSettings = (
  profile: string,
  report: (message: string) => void,
) =>
  Effect.gen(function* () {
    const read = yield* readProfileConfig(profile).pipe(
      Effect.mapError((error) =>
        makeNodeRuntimeError("configuration_invalid", error.message),
      ),
    );
    const { config } = read;
    const fallback = profileFallbackWarning(read);
    if (fallback !== undefined) report(`${fallback}\n`);
    if (config.runtime.profile !== undefined) report(RUNTIME_PROFILE_WARNING);
    yield* applyNetworkSettings(config.network);
    return {
      agent: config.agent,
      level: minimumLogLevel(config),
      runtime: config.runtime,
      settings: config.node,
    };
  });

/**
 * Runs a `maia-node` command under the settings of its profile's
 * `config.toml` (`readProfileConfig`): the proxy and
 * the trusted authorities for every outbound call, `log.level` as the least
 * severe record any log writes, and the `[node]` and `[runtime]` tables. A
 * deprecated `runtime.profile` gets one warning through `report`. An invalid file or
 * setting fails at start, before the command runs: `report` gets the message
 * and the exit code is 70. A command that prints help or the version alone
 * (`informational`, decided by the command line's own parser) never reads
 * the file, so a broken `config.toml` never blocks it. A named profile
 * without its own file reads the home's and `report` gets one warning.
 */
export const withProcessSettings =
  (
    command_: { readonly informational: boolean; readonly profile?: string },
    report: (message: string) => void,
  ): ((
    command: Effect.Effect<number>,
  ) => Effect.Effect<number, never, FileSystem.FileSystem>) =>
  (command) =>
    command_.informational
      ? command
      : Effect.scoped(
          Effect.flatMap(
            applyProcessSettings(command_.profile ?? DEFAULT_PROFILE, report),
            ({ agent, level, runtime, settings }) =>
              command.pipe(
                Effect.provideService(References.MinimumLogLevel, level),
                Effect.provideService(CurrentAgentSettings, agent),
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
