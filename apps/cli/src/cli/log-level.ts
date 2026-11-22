import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import type { LogLevel } from "effect/LogLevel";

/** The log level of `config.toml`, or the message of the file or setting that is invalid. */
export type ConfiguredLogLevel =
  | { readonly level: LogLevel; readonly ok: true }
  | { readonly message: string; readonly ok: false };

/**
 * `log.level` of `config.toml` in the Maia home, info when the file sets none.
 * The agent package is external to the standalone CLI, so a dynamic import
 * loads it with the first Node-backed command and never for `help` or `version`.
 */
export const configuredLogLevel: Effect.Effect<ConfiguredLogLevel> =
  Effect.promise(() => import("@maiaos/agent/config")).pipe(
    Effect.flatMap(({ minimumLogLevel, readMaiaConfig }) =>
      readMaiaConfig.pipe(
        Effect.map((config): ConfiguredLogLevel => ({
          level: minimumLogLevel(config),
          ok: true,
        })),
        Effect.catch((error): Effect.Effect<ConfiguredLogLevel> =>
          Effect.succeed({ message: error.message, ok: false }),
        ),
      ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );
