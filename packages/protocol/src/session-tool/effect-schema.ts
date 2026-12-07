import * as Schema from "effect/Schema";

import { mcpServerNamesEffectSchema } from "../mcp-servers/effect-schema.js";

import { SESSION_TOOL_GROUP_IDS } from "./groups.js";

const group = Schema.Literals(SESSION_TOOL_GROUP_IDS);
const groups = Schema.Array(group).check(
  Schema.isMaxLength(SESSION_TOOL_GROUP_IDS.length),
);

/** An MCP tool name: an operation ID with `.` and `-` as `_`. */
const toolNames = Schema.Array(
  Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/u)),
).check(Schema.isMaxLength(256));

/** `load` names every group the caller has loaded so far and wants to keep. */
export const sessionToolsShowParametersEffectSchema = Schema.Struct({
  load: Schema.optional(groups),
});

/**
 * What the Node shows one Session now: `tools` is its whole tool list,
 * `offered` the groups it may still load and `unavailable` the asked groups
 * its facts do not offer. Nothing here grants an operation: the role gate
 * answers every call.
 */
export const sessionToolsShowResultEffectSchema = Schema.Struct({
  loaded: groups,
  /** The registered MCP servers the Session started with, by name; their tools come from its executor's own list. */
  mcpServers: Schema.optional(mcpServerNamesEffectSchema),
  method: Schema.Literal("session.tools.show"),
  offered: Schema.Array(
    Schema.Struct({
      group,
      summary: Schema.String.check(Schema.isBetweenLength(1, 160)),
      tools: toolNames,
    }),
  ).check(Schema.isMaxLength(SESSION_TOOL_GROUP_IDS.length)),
  tools: toolNames,
  unavailable: groups,
});

export const sessionToolsRequestPayloadEffectSchema = Schema.Struct({
  method: Schema.Literal("session.tools.show"),
  parameters: sessionToolsShowParametersEffectSchema,
});

/**
 * The groups an Agent or a Session selects: distinct group IDs. A Session
 * with a selection starts with the selected groups its facts offer, plus
 * `core`, which it always holds.
 */
export const sessionToolSelectionEffectSchema = Schema.Array(group).check(
  Schema.isMaxLength(SESSION_TOOL_GROUP_IDS.length),
  Schema.makeFilter((groups) => new Set(groups).size === groups.length, {
    expected: "distinct tool groups",
  }),
);
