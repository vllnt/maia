import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import { MAX_TOOL_RULE_MATCH_BYTES, MAX_TOOL_RULES } from "./policy.js";

const utf8 = new TextEncoder();

const matchText = (
  expected: string,
  accepts: (value: string) => boolean = () => true,
) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.trim().length > 0 &&
        utf8.encode(value).byteLength <= MAX_TOOL_RULE_MATCH_BYTES &&
        !hasControlCharacter(value) &&
        accepts(value),
      { expected },
    ),
  );

/** What a matching rule does: approve, keep the request for a person, or decline. */
export const toolRuleActionEffectSchema = Schema.Literals([
  "allow",
  "ask",
  "deny",
]);

/**
 * One rule. A `command` rule matches a shell command that starts with its
 * `prefix`, word by word; a `file_change` rule matches a written path, taken
 * relative to the Session's worktree, against its `path` glob (`*` within a
 * segment, `**` across segments, `..` for a path outside the worktree).
 */
export const toolRuleEffectSchema = Schema.Union([
  Schema.Struct({
    action: toolRuleActionEffectSchema,
    kind: Schema.Literal("command"),
    prefix: matchText("a command prefix of up to 512 bytes on one line"),
  }),
  Schema.Struct({
    action: toolRuleActionEffectSchema,
    kind: Schema.Literal("file_change"),
    path: matchText(
      "a relative path glob of up to 512 bytes",
      (value) => !value.startsWith("/") && !value.includes("\\"),
    ),
  }),
]);

/** `.maia/tool-rules.json`: the rules in order; the first that matches decides. */
export const toolRulesFileEffectSchema = Schema.Struct({
  rules: Schema.Array(toolRuleEffectSchema).check(
    Schema.isMaxLength(MAX_TOOL_RULES),
  ),
  schemaVersion: Schema.Literal(1),
});

export const projectToolRulesShowParametersEffectSchema = Schema.Struct({
  projectId: id,
});

/**
 * The rules the Project's Sessions run under. `none` means the Project
 * holds no rules file, so every request goes to a person as without rules.
 */
export const projectToolRulesShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("project.tool-rules.show"),
  projectId: id,
  rules: toolRulesFileEffectSchema.fields.rules,
  source: Schema.Literals(["file", "none"]),
}).check(
  Schema.makeFilter(
    ({ rules, source }) => source === "file" || rules.length === 0,
    { expected: "no rules without a rules file" },
  ),
);

export const toolRulesRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("project.tool-rules.show"),
  parameters: projectToolRulesShowParametersEffectSchema,
});
