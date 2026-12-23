import { Schema } from "effect";

export const decodeWith =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

const runStatus = Schema.Literals([
  "completed",
  "declined",
  "failed",
  "inProgress",
]);

export type RunStatus = typeof runStatus.Type;

const agentMessageSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  type: Schema.Literal("agentMessage"),
});

const userMessageSchema = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      text: Schema.optional(Schema.String),
      type: Schema.String,
    }),
  ),
  id: Schema.String,
  type: Schema.Literal("userMessage"),
});

/** `content` holds raw reasoning; Maia reads the visible summary and no more. */
const reasoningSchema = Schema.Struct({
  id: Schema.String,
  summary: Schema.Array(Schema.String),
  type: Schema.Literal("reasoning"),
});

const commandSchema = Schema.Struct({
  aggregatedOutput: Schema.optional(Schema.NullOr(Schema.String)),
  command: Schema.String,
  exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
  id: Schema.String,
  status: runStatus,
  type: Schema.Literal("commandExecution"),
});

export const fileChangeSchema = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      diff: Schema.optional(Schema.String),
      kind: Schema.Struct({
        type: Schema.Literals(["add", "delete", "update"]),
      }),
      path: Schema.String,
    }),
  ),
  id: Schema.String,
  status: runStatus,
  type: Schema.Literal("fileChange"),
});

export const mcpToolCallSchema = Schema.Struct({
  arguments: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.NullOr(Schema.Struct({ message: Schema.String })),
  ),
  id: Schema.String,
  result: Schema.optional(
    Schema.NullOr(Schema.Struct({ content: Schema.Array(Schema.Unknown) })),
  ),
  server: Schema.String,
  status: runStatus,
  tool: Schema.String,
  type: Schema.Literal("mcpToolCall"),
});

const dynamicToolCallSchema = Schema.Struct({
  arguments: Schema.optional(Schema.Unknown),
  contentItems: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  id: Schema.String,
  status: runStatus,
  tool: Schema.String,
  type: Schema.Literal("dynamicToolCall"),
});

const threadItemSchema = Schema.Union([
  agentMessageSchema,
  userMessageSchema,
  reasoningSchema,
  commandSchema,
  fileChangeSchema,
  mcpToolCallSchema,
  dynamicToolCallSchema,
]);

export type ThreadItem = typeof threadItemSchema.Type;

export const decodeThreadItem = decodeWith(threadItemSchema);

const itemParametersSchema = Schema.Struct({ item: Schema.Unknown });

const deltaSchema = Schema.Struct({
  delta: Schema.String,
  itemId: Schema.String,
});

const summaryPartSchema = Schema.Struct({
  itemId: Schema.String,
  summaryIndex: Schema.Number,
});

const errorSchema = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
  willRetry: Schema.optional(Schema.Boolean),
});

export const decodeItemParameters = decodeWith(itemParametersSchema);

export const decodeDelta = decodeWith(deltaSchema);

export const decodeSummaryPart = decodeWith(summaryPartSchema);

export const decodeError = decodeWith(errorSchema);
