import {
  sessionEventsListResultSchema,
  sessionHistoryReadResultSchema,
} from "@maiaos/protocol";
import type {
  SessionEvent,
  SessionHistoryMessage,
  TurnTokenUsage,
} from "@maiaos/sdk";

/**
 * TEST DATA. Turn events and history messages as `session.events.list` and
 * `session.history.read` answer them; each page passes the protocol's own
 * result schema, so a fixture cannot drift from the wire shape.
 */

const base = (sessionId: string, cursor: number, recordedAt: string) => ({
  commandId: `command_${String(cursor)}`,
  globalCursor: String(cursor),
  recordedAt,
  schemaVersion: 4 as const,
  sessionCursor: String(cursor),
  sessionId,
});

/** A token usage report with the totals a test names. */
export const usageOf = (
  inputTokens: number,
  outputTokens: number,
  fields: Partial<TurnTokenUsage> = {},
): TurnTokenUsage => ({
  cachedInputTokens: 0,
  inputTokens,
  outputTokens,
  reasoningOutputTokens: 0,
  totalTokens: inputTokens + outputTokens,
  ...fields,
});

type TurnSpec = {
  readonly at: string;
  readonly end: "completed" | "failed" | "interrupted" | "open" | "queued";
  readonly turnId: string;
  readonly usage?: TurnTokenUsage;
};

/** The event that ends a turn, after it started; none for an open turn. */
const endOf = ({
  end,
  usage,
}: TurnSpec): readonly [string, object] | undefined => {
  if (end === "completed")
    return [
      "turn.completed",
      {
        outputDigest: "b".repeat(64),
        ...(usage === undefined ? {} : { tokenUsage: usage }),
      },
    ];
  if (end === "interrupted") return ["turn.interrupted", {}];
  if (end === "failed")
    return ["turn.failed", { reason: "runtime_failed", state: "failed" }];
  return undefined;
};

const turnEvents = (
  sessionId: string,
  cursor: number,
  spec: TurnSpec,
): readonly unknown[] => {
  const event = (offset: number, eventType: string, payload: object) => ({
    ...base(sessionId, cursor + offset, spec.at),
    eventType,
    payload: { turnId: spec.turnId, ...payload },
  });
  const queued = event(0, "turn.queued", { inputDigest: "a".repeat(64) });
  if (spec.end === "queued") return [queued];
  const ran = [
    queued,
    event(1, "turn.dispatching", {}),
    event(2, "turn.started", {}),
  ];
  const last = endOf(spec);
  return last === undefined ? ran : [...ran, event(3, ...last)];
};

/** The events of a Session's turns, decoded through the `session.events.list` result schema. */
export const eventsOf = (
  sessionId: string,
  turns: readonly TurnSpec[],
): readonly SessionEvent[] => {
  const items = turns.flatMap((turn, index) =>
    turnEvents(sessionId, index * 4 + 1, turn),
  );
  return sessionEventsListResultSchema.parse({
    headSessionCursor: String(items.length),
    items,
    method: "session.events.list",
    sessionId,
  }).items;
};

/** History messages decoded through the `session.history.read` result schema. */
export const historyOf = (
  messages: readonly {
    readonly role: "assistant" | "tool" | "user";
    readonly toolName?: string;
  }[],
): readonly SessionHistoryMessage[] =>
  sessionHistoryReadResultSchema.parse({
    executor: "codex-cli",
    messages: messages.map((message, index) => ({
      index,
      text: "",
      truncated: false,
      ...message,
    })),
    method: "session.history.read",
    nativeId: "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
    offset: 0,
  }).messages;
