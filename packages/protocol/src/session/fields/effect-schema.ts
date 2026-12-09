import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import { hasControlCharacter } from "../../envelope/index.js";
import { mcpServerNamesEffectSchema } from "../../mcp-servers/effect-schema.js";
import { sessionToolSelectionEffectSchema } from "../../session-tool/effect-schema.js";

import {
  MAX_SESSION_LABEL_KEY_LENGTH,
  MAX_SESSION_LABEL_VALUE_LENGTH,
  MAX_SESSION_LABELS,
  MAX_SESSION_TITLE_LENGTH,
} from "./policy.js";

/**
 * A person-readable Session name: one line of 1 to 80 characters without
 * surrounding spaces. Titles need not be unique; a reference to one fails
 * when it matches more than one Session.
 */
export const sessionTitleEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_SESSION_TITLE_LENGTH),
  Schema.makeFilter(
    (value) => value.trim() === value && !hasControlCharacter(value),
    {
      expected:
        "a one-line title of 1 to 80 characters without surrounding spaces",
    },
  ),
);

/**
 * Up to 8 labels that tell a person or a bot which lane a Session belongs to
 * (owner, lane, goal). A key is a lower-case name of up to 32 characters; a
 * value is 1 to 64 printable ASCII characters without spaces or commas. A
 * label is not a place for secrets: it shows in every Session list.
 */
export const sessionLabelsEffectSchema = Schema.Record(
  Schema.String.check(
    Schema.isPattern(
      new RegExp(
        `^[a-z][a-z0-9_-]{0,${String(MAX_SESSION_LABEL_KEY_LENGTH - 1)}}$`,
        "u",
      ),
    ),
  ),
  Schema.String.check(
    Schema.isPattern(
      new RegExp(
        `^[\\x21-\\x2b\\x2d-\\x7e]{1,${String(MAX_SESSION_LABEL_VALUE_LENGTH)}}$`,
        "u",
      ),
    ),
  ),
).check(
  Schema.makeFilter(
    (value) => Object.keys(value).length <= MAX_SESSION_LABELS,
    {
      expected: "at most 8 labels",
    },
  ),
);

/** What a preview seals and its confirmation repeats: the input digest, its proof and the instant the proof expires. */
export const sessionPreviewProof = {
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: recordedAtEffectSchema,
};

export const sessionToolSetChange = Schema.Struct({
  mcpServers: Schema.optional(mcpServerNamesEffectSchema),
  tools: Schema.optional(Schema.NullOr(sessionToolSelectionEffectSchema)),
}).check(
  Schema.makeFilter(
    ({ mcpServers, tools }) => mcpServers !== undefined || tools !== undefined,
    { expected: "tool groups or registered MCP servers" },
  ),
);

const sessionToolSetTarget = {
  change: sessionToolSetChange,
  commandId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
};

const sessionToolSetConfirmation = {
  ...sessionToolSetTarget,
  expectedRevision: aggregateRevisionEffectSchema,
  ...sessionPreviewProof,
};

export const sessionToolsSetPreviewParametersEffectSchema =
  Schema.Struct(sessionToolSetTarget);

export const sessionToolsSetConfirmParametersEffectSchema = Schema.Struct(
  sessionToolSetConfirmation,
);

export const sessionToolsSetPreviewResultEffectSchema = Schema.Struct({
  ...sessionToolSetConfirmation,
  current: Schema.Struct({
    mcpServers: Schema.optional(mcpServerNamesEffectSchema),
    tools: Schema.optional(sessionToolSelectionEffectSchema),
  }),
  method: Schema.Literal("session.tools.set.preview"),
});
