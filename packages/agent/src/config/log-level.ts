import type { MaiaConfig } from "@maiaos/sdk/config";
import type { LogLevel } from "effect/LogLevel";

const MINIMUM_LOG_LEVEL = {
  debug: "Debug",
  error: "Error",
  info: "Info",
  warn: "Warn",
} as const satisfies Record<MaiaConfig["log"]["level"], LogLevel>;

/**
 * The Effect log level that `log.level` names: the least severe record that a
 * log writes. The Node and the CLI both provide it as `MinimumLogLevel`.
 */
export const minimumLogLevel = (config: MaiaConfig): LogLevel =>
  MINIMUM_LOG_LEVEL[config.log.level];
