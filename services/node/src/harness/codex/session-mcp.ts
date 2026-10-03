import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

const MAX_MCP_SERVERS = 64;
const MAX_MCP_PAGES = 4;

const statusPageSchema = Schema.Struct({
  data: Schema.Array(Schema.Struct({ name: Schema.String })),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
});

type McpRequester = {
  readonly request: (input: {
    readonly method: string;
    readonly params: unknown;
  }) => Effect.Effect<unknown, NodeRuntimeError>;
};

type Collected = {
  readonly cursor?: string;
  readonly names: readonly string[];
  readonly page: number;
};

const unbounded = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Codex reports more MCP servers than a worker profile can disable.",
  );

const listPage = (channel: McpRequester, cursor: string | undefined) =>
  channel
    .request({
      method: "mcpServerStatus/list",
      params: {
        detail: "toolsAndAuthOnly",
        ...(cursor === undefined ? {} : { cursor }),
      },
    })
    .pipe(
      Effect.flatMap((result) =>
        Schema.decodeUnknownEffect(statusPageSchema)(result).pipe(
          Effect.mapError(() =>
            makeNodeRuntimeError(
              "frame_invalid",
              "Codex returned an invalid MCP server list.",
            ),
          ),
        ),
      ),
    );

const collectNames = (
  channel: McpRequester,
  collected: Collected,
): Effect.Effect<readonly string[], NodeRuntimeError> =>
  listPage(channel, collected.cursor).pipe(
    Effect.flatMap((page) => {
      const names = [...collected.names, ...page.data.map(({ name }) => name)];
      const next = page.nextCursor ?? undefined;
      if (names.length > MAX_MCP_SERVERS) return Effect.fail(unbounded());
      if (next === undefined) return Effect.succeed(names);
      if (collected.page + 1 >= MAX_MCP_PAGES) return Effect.fail(unbounded());
      return collectNames(channel, {
        cursor: next,
        names,
        page: collected.page + 1,
      });
    }),
  );

/**
 * Names every MCP server the account's configuration declares. Listing
 * before any thread exists starts none of them.
 */
export const listCodexMcpServerNames = (
  channel: McpRequester,
): Effect.Effect<readonly string[], NodeRuntimeError> =>
  collectNames(channel, { names: [], page: 0 }).pipe(
    Effect.map((names) => [...new Set(names)]),
  );

const startupSchema = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
});
const inactiveStatuses = new Set(["cancelled", "disabled", "failed"]);

/** True when a Codex notification reports an MCP server coming up. */
export const isCodexMcpStartup = (
  notification: {
    readonly method: string;
    readonly params: unknown;
  },
  admitted?: string,
): boolean => {
  if (notification.method !== "mcpServer/startupStatus/updated") return false;
  const decoded = Schema.decodeUnknownOption(startupSchema)(
    notification.params,
  );
  return (
    decoded._tag === "None" ||
    (decoded.value.name !== admitted &&
      !inactiveStatuses.has(decoded.value.status))
  );
};
