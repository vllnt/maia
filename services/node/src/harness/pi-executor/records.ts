import { Schema } from "effect";

/**
 * The Pi RPC output records the executor adapter reads (official Pi
 * `--mode rpc`, docs/rpc.md of `@earendil-works/pi-coding-agent`). The
 * adapter ignores every other record: Pi's event stream carries far more than
 * a turn needs.
 */
const responseSchema = Schema.Struct({
  command: Schema.String,
  data: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  success: Schema.Boolean,
  type: Schema.Literal("response"),
});

const contentPartSchema = Schema.Struct({
  text: Schema.optional(Schema.String),
  type: Schema.String,
});

const messageEndSchema = Schema.Struct({
  message: Schema.Struct({
    content: Schema.Union([Schema.String, Schema.Array(contentPartSchema)]),
    role: Schema.String,
  }),
  type: Schema.Literal("message_end"),
});

const toolStartSchema = Schema.Struct({
  args: Schema.optional(Schema.Unknown),
  toolCallId: Schema.String,
  toolName: Schema.String,
  type: Schema.Literal("tool_execution_start"),
});

const toolEndSchema = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  result: Schema.optional(
    Schema.Struct({
      content: Schema.optional(Schema.Array(contentPartSchema)),
    }),
  ),
  toolCallId: Schema.String,
  toolName: Schema.String,
  type: Schema.Literal("tool_execution_end"),
});

const uiRequestSchema = Schema.Struct({
  id: Schema.String,
  message: Schema.optional(Schema.String),
  method: Schema.String,
  title: Schema.optional(Schema.String),
  type: Schema.Literal("extension_ui_request"),
});

const settledSchema = Schema.Struct({ type: Schema.Literal("agent_settled") });

const recordSchema = Schema.Union([
  responseSchema,
  messageEndSchema,
  toolStartSchema,
  toolEndSchema,
  uiRequestSchema,
  settledSchema,
]);

export type PiRecord = typeof recordSchema.Type;
export type PiResponse = typeof responseSchema.Type;
export type PiUiRequest = typeof uiRequestSchema.Type;

const decodeRecord = Schema.decodeUnknownOption(recordSchema);

const READ_TYPES: ReadonlySet<unknown> = new Set([
  "agent_settled",
  "extension_ui_request",
  "message_end",
  "response",
  "tool_execution_end",
  "tool_execution_start",
]);

/**
 * The record a decoded line holds: `undefined` for a record the adapter does
 * not read, `"invalid"` for one of its types whose shape it cannot read.
 */
export const readPiRecord = (
  value: unknown,
): "invalid" | PiRecord | undefined => {
  const type =
    typeof value === "object" && value !== null
      ? Reflect.get(value, "type")
      : undefined;
  if (!READ_TYPES.has(type)) return undefined;
  const decoded = decodeRecord(value);
  return decoded._tag === "Some" ? decoded.value : "invalid";
};

/** The text parts of a message's content, joined. */
export const contentText = (
  content:
    readonly { readonly text?: string; readonly type: string }[] | string,
): string =>
  typeof content === "string"
    ? content
    : content
        .flatMap((part) =>
          part.type === "text" && part.text !== undefined ? [part.text] : [],
        )
        .join("");

/** The UI requests that wait for a person: Pi's dialogs. The rest need no answer. */
export const DIALOG_METHODS: ReadonlySet<string> = new Set([
  "confirm",
  "editor",
  "input",
  "select",
]);
