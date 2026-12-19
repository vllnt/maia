import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { minimumLogLevel } from "@maiaos/agent/config";
import { DEFAULT_PROFILE, readProfileConfig } from "@maiaos/sdk/config";
import * as Effect from "effect/Effect";
import type { LogLevel } from "effect/LogLevel";

/**
 * The log level of the profile's `config.toml`, or the message of the file
 * or setting that is invalid. A profile without its own file reads the
 * home's in silence: the Node warns of it once, at its start.
 */
export type ConfiguredLogLevel =
  | { readonly level: LogLevel; readonly ok: true }
  | { readonly message: string; readonly ok: false };

/**
 * `log.level` of the profile's `config.toml`, info when the file sets none.
 * The standalone CLI bundles `@maiaos/agent/config` and `@maiaos/sdk/config`
 * and keeps the rest of the agent package external, so the config reader runs with nothing installed
 * beside the executable (a managed install places the executable beside the
 * agent package alone, without its dependencies). The first Node-backed command
 * loads this module and `help` or `version` never do.
 */
export const configuredLogLevel = (
  profile: string | undefined,
): Effect.Effect<ConfiguredLogLevel> =>
  readProfileConfig(profile ?? DEFAULT_PROFILE).pipe(
    Effect.match({
      onFailure: (error): ConfiguredLogLevel => ({
        message: error.message,
        ok: false,
      }),
      onSuccess: ({ config }): ConfiguredLogLevel => ({
        level: minimumLogLevel(config),
        ok: true,
      }),
    }),
    Effect.provide(NodeFileSystem.layer),
  );
