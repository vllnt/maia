import * as Schema from "effect/Schema";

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
  method: Schema.Literal("session.tools.show"),
  offered: Schema.Array(
    Schema.Struct({
      group,
      scope: Schema.Literals(["project", "session", "workspace"]),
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
