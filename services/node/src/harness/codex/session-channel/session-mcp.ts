import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

const MAX_MCP_SERVERS = 64;

/** The one part of a `config/read` answer Maia reads: the names of the MCP server table. */
const configSchema = Schema.Struct({
  config: Schema.Struct({
    ["mcp_servers"]: Schema.optional(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    ),
  }),
});

/**
 * Names every MCP server in a `config/read` answer: the account's effective
 * configuration, read with no server started and no tool catalog. Fails when
 * the answer is not a configuration or names more servers than a worker
 * profile can disable.
 */
export const codexMcpServerNames = (
  answer: unknown,
): Effect.Effect<readonly string[], NodeRuntimeError> =>
  Schema.decodeUnknownEffect(configSchema)(answer).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "frame_invalid",
        "Codex returned an invalid configuration.",
      ),
    ),
    Effect.flatMap(({ config }) => {
      const names = Object.keys(config.mcp_servers ?? {});
      return names.length > MAX_MCP_SERVERS
        ? Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              "Codex reports more MCP servers than a worker profile can disable.",
            ),
          )
        : Effect.succeed(names);
    }),
  );

const startupSchema = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
});
const inactiveStatuses = new Set(["cancelled", "disabled", "failed"]);

/** True when a Codex notification reports an MCP server coming up that `admitted` does not name. */
export const isCodexMcpStartup = (
  notification: {
    readonly method: string;
    readonly params: unknown;
  },
  admitted: ReadonlySet<string> = new Set(),
): boolean => {
  if (notification.method !== "mcpServer/startupStatus/updated") return false;
  const decoded = Schema.decodeUnknownOption(startupSchema)(
    notification.params,
  );
  return (
    decoded._tag === "None" ||
    (!admitted.has(decoded.value.name) &&
      !inactiveStatuses.has(decoded.value.status))
  );
};
