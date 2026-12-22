import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import type { Position } from "./window.js";

/** One Codex thread as discovery keeps it; `preview` and `name` are content. */
export type CodexThread = {
  readonly active: boolean;
  readonly branch?: string;
  readonly createdAt: number;
  readonly cwd: string;
  readonly id: string;
  readonly model?: string;
  readonly name?: string;
  readonly preview: string;
  readonly updatedAt: number;
};

export type CodexThreadListing = {
  readonly maiaOwned: number;
  /** Set when the window held more threads than one listing keeps; see `Cut`. */
  readonly resumeAfter?: Position;
  readonly subagent: number;
  readonly threads: readonly CodexThread[];
};

/** One raw thread item and the ID of the Codex turn it belongs to, when Codex names one. */
export type CodexThreadItem = {
  readonly item: unknown;
  readonly turnId?: string;
};

export const LISTED_SOURCE_KINDS = [
  "appServer",
  "cli",
  "exec",
  "subAgent",
  "subAgentCompact",
  "subAgentOther",
  "subAgentReview",
  "subAgentThreadSpawn",
  "unknown",
  "vscode",
] as const;
/** `threadSource` values of threads a person started; anything else is a worker. */
const USER_THREAD_SOURCES = new Set(["realtime_voice", "user", "voice_chat"]);
/** Maia's own Codex workers identify as this client. */
export const MAIA_ORIGINATOR = "maia_node";

const nullable = <TSchema extends Schema.Top>(schema: TSchema) =>
  Schema.optional(Schema.NullOr(schema));

const threadSchema = Schema.Struct({
  createdAt: Schema.Number,
  cwd: Schema.String,
  ephemeral: Schema.Boolean,
  gitInfo: nullable(Schema.Struct({ branch: nullable(Schema.String) })),
  id: Schema.String,
  model: nullable(Schema.String),
  name: nullable(Schema.String),
  originator: nullable(Schema.String),
  parentThreadId: nullable(Schema.String),
  preview: Schema.String,
  source: Schema.Unknown,
  status: Schema.Struct({ type: Schema.String }),
  threadSource: nullable(Schema.String),
  updatedAt: Schema.Number,
});
export type RawThread = typeof threadSchema.Type;

const decodeOptions = { onExcessProperty: "ignore" } as const;
export const decodeList = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.Array(threadSchema),
    nextCursor: nullable(Schema.String),
  }),
  decodeOptions,
);
export const decodeRead = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: threadSchema }),
  decodeOptions,
);
/** A Codex turn: its ID, which a legacy thread may lack, and its items. */
const turnSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  items: Schema.Array(Schema.Unknown),
});

/** Each turn's items in order, each with the turn's ID. */
export const turnItems = (
  turns: readonly (typeof turnSchema.Type)[],
): readonly CodexThreadItem[] =>
  turns.flatMap(({ id, items }) =>
    items.map((item) => (id === undefined ? { item } : { item, turnId: id })),
  );

export const decodeTurns = Schema.decodeUnknownEffect(
  Schema.Struct({
    thread: Schema.Struct({
      turns: Schema.Array(turnSchema),
    }),
  }),
  decodeOptions,
);

export const decodeMode = Schema.decodeUnknownEffect(
  Schema.Struct({
    thread: Schema.Struct({
      historyMode: nullable(Schema.Literals(["legacy", "paginated"])),
    }),
  }),
  decodeOptions,
);
export const decodeTurnPage = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.Array(turnSchema),
    nextCursor: nullable(Schema.String),
  }),
  decodeOptions,
);

export const invalidAnswer = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Codex returned a thread shape this Maia does not read.",
  );

export const isSubagent = (thread: RawThread): boolean =>
  thread.ephemeral ||
  (thread.parentThreadId ?? undefined) !== undefined ||
  (typeof thread.source === "object" &&
    thread.source !== null &&
    "subAgent" in thread.source) ||
  (thread.threadSource !== undefined &&
    thread.threadSource !== null &&
    !USER_THREAD_SOURCES.has(thread.threadSource));

export const toThread = (thread: RawThread): CodexThread => {
  const branch = thread.gitInfo?.branch ?? undefined;
  const model = thread.model ?? undefined;
  const name = thread.name ?? undefined;
  return {
    active: thread.status.type === "active",
    ...(branch === undefined ? {} : { branch }),
    createdAt: thread.createdAt * 1000,
    cwd: thread.cwd,
    id: thread.id,
    ...(model === undefined ? {} : { model }),
    ...(name === undefined ? {} : { name }),
    preview: thread.preview,
    updatedAt: thread.updatedAt * 1000,
  };
};
