import * as Schema from "effect/Schema";

import { connectionModelIdEffectSchema } from "../../connection/effect-schema.js";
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
  inputDigest: Schema.String.check(
    Schema.isBetweenLength(64, 64),
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
  proof: Schema.String.check(
    Schema.isBetweenLength(43, 43),
    Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
  ),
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

/**
 * A registered executor id: lowercase kebab text. The Node's executor registry
 * decides which ids exist and fails an unregistered one closed.
 */
export const sessionExecutorKindEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);

/** The command ID leaves room for the `.start` and `.send` IDs a client derives from it. */
export const sessionSuccessorCommandIdEffectSchema =
  protocolIdentifierEffectSchema.check(Schema.isMaxLength(122));

const switchEnd = Schema.Struct({
  connectionId: Schema.optional(protocolIdentifierEffectSchema),
  executor: sessionExecutorKindEffectSchema,
  model: Schema.optional(connectionModelIdEffectSchema),
});

/** Payload of `session.executor.switched`, recording the previous and target bindings. */
export const sessionExecutorSwitchedPayloadEffectSchema = Schema.Struct({
  from: switchEnd,
  goalCarried: Schema.optional(Schema.Boolean),
  to: switchEnd,
});

/**
 * What a switch moves a Session to: an executor, a connection, a model or any
 * mix. What the target leaves out stays as the Session has it, except that a
 * new executor takes the Node's pick of its accounts, not the old account.
 */
const sessionSwitchTargetEffectSchema = Schema.Struct({
  connectionId: Schema.optional(protocolIdentifierEffectSchema),
  executor: Schema.optional(sessionExecutorKindEffectSchema),
  model: Schema.optional(connectionModelIdEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.connectionId !== undefined ||
      value.executor !== undefined ||
      value.model !== undefined,
    { expected: "an executor, a connection or a model to switch to" },
  ),
);

export const sessionSwitchModeEffectSchema = Schema.Literals([
  "in-place",
  "new-session",
]);

/** What a person repeats to confirm a switch: the preview's digest and proof, bound to the Session revision it saw. */
export const sessionSwitchConfirmation = {
  commandId: sessionSuccessorCommandIdEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  mode: Schema.optional(sessionSwitchModeEffectSchema),
  ...sessionPreviewProof,
  sessionId: protocolIdentifierEffectSchema,
  target: sessionSwitchTargetEffectSchema,
};

export const sessionSwitchPreviewParametersEffectSchema = Schema.Struct({
  commandId: sessionSwitchConfirmation.commandId,
  mode: Schema.optional(sessionSwitchModeEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  target: sessionSwitchTargetEffectSchema,
});

export const sessionSwitchConfirmParametersEffectSchema = Schema.Struct(
  sessionSwitchConfirmation,
);

const uint = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const posInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const segK = ["system", "tools", "messages", "tool_outputs", "other"] as const;
const uniq = Schema.makeFilter(
  (l: readonly { kind: string }[]) =>
    new Set(l.map((s) => s.kind)).size === l.length,
  { expected: "unique context segment kinds" },
);
export const sessionContextBreakdownEffectSchema = Schema.Struct({
  basis: Schema.Literals(["reported", "estimated"]),
  compacted: Schema.optional(Schema.Literal(true)),
  overestimated: Schema.optional(Schema.Literal(true)),
  segments: Schema.Array(
    Schema.Struct({
      basis: Schema.Literals(["measured", "estimated"]),
      kind: Schema.Literals(segK),
      percent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      tokens: uint,
    }),
  ).check(Schema.isBetweenLength(1, 5), uniq),
  totalTokens: uint,
  windowTokens: Schema.optional(posInt),
});

export const makeSessionShowResultEffectSchema = <
  TSession extends Schema.Top,
  TRemoteChild extends Schema.Top,
>(
  session: TSession,
  remoteChild: TRemoteChild,
  maxRemoteChildren: number,
) =>
  Schema.Struct({
    contextBreakdown: Schema.optional(sessionContextBreakdownEffectSchema),
    method: Schema.Literal("session.show"),
    remoteChildren: Schema.optional(
      Schema.Array(remoteChild).check(
        Schema.isBetweenLength(1, maxRemoteChildren),
      ),
    ),
    session,
  });
