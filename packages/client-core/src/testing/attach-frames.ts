import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  type SessionAttachFrame,
  sessionAttachFrameSchema,
  type SessionItem,
  type SessionStreamRecord,
} from "@maiaos/sdk";

/**
 * Protocol-valid `session.attach` frames for one Session, parsed with the
 * SDK schema, so a test feeds the reducer what a Node may send.
 */
export const ATTACH_EPOCH = "instance_one";

type Body = Pick<SessionAttachFrame, "data" | "kind" | "terminal">;

const frame = (body: Body): SessionAttachFrame =>
  sessionAttachFrameSchema.parse({
    correlationId: "attach_test",
    ...body,
    operationId: "session.attach",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    streamId: "stream_test",
  });

/** Where a record sits: its Session, turn, owner sequence and epoch. */
export type RecordAt = {
  readonly epoch?: string;
  readonly sequence: number;
  readonly sessionId: string;
  readonly turnId: string;
};

export const recordFields = ({
  epoch = ATTACH_EPOCH,
  sequence,
  sessionId,
  turnId,
}: RecordAt) =>
  ({
    epoch,
    recordedAt: "2026-10-02T10:00:00.000Z",
    schemaVersion: "maia.session-stream/v1",
    sequence,
    sessionId,
    turnId,
  }) as const;

export const attachedFrame = (
  sessionId: string,
  mode: "replay" | "snapshot" = "replay",
  epoch = ATTACH_EPOCH,
) =>
  frame({
    data: { epoch, mode, sessionId },
    kind: "attached",
    terminal: false,
  });

export const recordsFrame = (...records: readonly SessionStreamRecord[]) =>
  frame({ data: { records }, kind: "records", terminal: false });

type OpenItems = Extract<
  SessionAttachFrame,
  { readonly kind: "synchronized" }
>["data"]["openItems"];

export const synchronizedFrame = (
  sequence: number,
  openItems: OpenItems = [],
) =>
  frame({
    data: { openItems, sequence },
    kind: "synchronized",
    terminal: false,
  });

export const resyncFrame = () =>
  frame({
    data: { reason: "backpressure", recovery: "reattach-after-cursor" },
    kind: "resync",
    terminal: true,
  });

export const errorFrame = (code: string, message: string) =>
  frame({
    data: { error: { code, message, retryable: false } },
    kind: "error",
    terminal: true,
  });

/** `item.started` then `item.completed` for one item, at two sequences. */
export const finishedItem = (
  at: RecordAt,
  item: SessionItem,
): readonly SessionStreamRecord[] => [
  {
    ...recordFields(at),
    item,
    itemId: `item_${String(at.sequence)}`,
    type: "item.started",
  },
  {
    ...recordFields({ ...at, sequence: at.sequence + 1 }),
    item,
    itemId: `item_${String(at.sequence)}`,
    status: "completed",
    type: "item.completed",
  },
];

/** Finished items of every kind but approval, in turn order. */
const FINISHED_ITEMS: readonly SessionItem[] = [
  { kind: "message", role: "user", text: "Fix the failing test" },
  { kind: "reasoning", text: "Reading the test first." },
  {
    arguments: '{"path":"src/app.ts"}',
    kind: "tool_call",
    name: "read_file",
    output: "export const app = 1;",
  },
  { command: "pnpm test", exitCode: 1, kind: "command", output: "1 failing" },
  { changes: [{ change: "update", path: "src/app.ts" }], kind: "file_change" },
  { kind: "error", message: "Rate limited; retrying.", retrying: true },
  {
    cachedInputTokens: 0,
    inputTokens: 1000,
    kind: "usage",
    outputTokens: 200,
    reasoningOutputTokens: 0,
    totalTokens: 1200,
  },
];

/** An approval still open, then an answer started and streamed in two deltas. */
const openItems = (
  sessionId: string,
  turnId: string,
): readonly SessionStreamRecord[] => [
  {
    ...recordFields({ sequence: 16, sessionId, turnId }),
    item: { kind: "approval_request", summary: "Run rm -rf build?" },
    itemId: "item_16",
    type: "item.started",
  },
  {
    ...recordFields({ sequence: 17, sessionId, turnId }),
    item: { kind: "message", role: "assistant", text: "" },
    itemId: "item_17",
    type: "item.started",
  },
  {
    ...recordFields({ sequence: 18, sessionId, turnId }),
    delta: "The test **fails** because ",
    itemId: "item_17",
    type: "item.delta",
  },
  {
    ...recordFields({ sequence: 19, sessionId, turnId }),
    delta: "`app` is 1.",
    itemId: "item_17",
    type: "item.delta",
  },
];

/**
 * One turn with every item kind: the prompt, a reasoning summary, a tool
 * call, a command with output, a file change, an error, usage, an open
 * approval and a streamed answer. Sequences run 1 to 19; the answer and
 * the approval stay open.
 */
export const everyItemKind = (
  sessionId: string,
  turnId: string,
): readonly SessionStreamRecord[] => [
  { ...recordFields({ sequence: 1, sessionId, turnId }), type: "turn.started" },
  ...FINISHED_ITEMS.flatMap((item, index) =>
    finishedItem({ sequence: 2 + index * 2, sessionId, turnId }, item),
  ),
  ...openItems(sessionId, turnId),
];
