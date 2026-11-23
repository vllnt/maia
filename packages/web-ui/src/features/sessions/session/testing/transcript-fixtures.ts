import type { Session, SessionEvent, Turn, TurnSendResult } from "@maiaos/sdk";

import { makeSession, SESSION } from "../../../../testing/fixture-node.js";
import type { Reply } from "../../../../testing/scripted-transport.js";

const AT = "2026-10-02T12:00:00.000Z";
const EVENT_SCHEMA = 4 as const;
const TURN_SCHEMA = 1 as const;
const TEXT = "text" as const;

/** The Session at a revision, running: the state in which the Node takes a turn. */
export const runningSession = (revision = "7"): Session => ({
  ...makeSession(),
  revision,
  state: "running",
  title: "Fix the flaky test",
});

/** A coding Session: an executor, and the worktree Maia made for it. */
export const codingSession = (): Session => ({
  ...runningSession(),
  executor: { connectionId: "connection_01", kind: "codex-cli" },
  worktree: {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/session-one",
    setup: "none",
    state: "active",
  },
});

/** The identifier of the turn numbered `value`. */
export const turnId = (value: number): string =>
  `turn_${String(value).padStart(2, "0")}`;

const eventBase = (cursor: number) => ({
  commandId: "command_01",
  globalCursor: String(cursor),
  recordedAt: AT,
  schemaVersion: EVENT_SCHEMA,
  sessionCursor: String(cursor),
  sessionId: SESSION,
});

/**
 * The event that says turn `turn` entered the queue. The protocol schema
 * requires a digest in the payload, yet the inferred type lists the turn id
 * and nothing else, so an inline payload fails the excess-property check; a
 * variable passes it.
 */
export const queuedEvent = (cursor: number, turn: number): SessionEvent => {
  const payload = { inputDigest: "a".repeat(64), turnId: turnId(turn) };
  return { ...eventBase(cursor), eventType: "turn.queued", payload };
};

/** The event that says turn `turn` started. */
export const startedEvent = (cursor: number, turn: number): SessionEvent => ({
  ...eventBase(cursor),
  eventType: "turn.started",
  payload: { turnId: turnId(turn) },
});

/** The event that says turn `turn` completed; its payload sits in a variable as in `queuedEvent`. */
export const completedEvent = (cursor: number, turn: number): SessionEvent => {
  const payload = { outputDigest: "b".repeat(64), turnId: turnId(turn) };
  return { ...eventBase(cursor), eventType: "turn.completed", payload };
};

const turnBase = (value: number) => ({
  createdAt: AT,
  id: turnId(value),
  input: { text: `Message ${String(value)}`, type: TEXT },
  revision: "1",
  schemaVersion: TURN_SCHEMA,
  sessionId: SESSION,
  sessionRevision: "7",
  updatedAt: AT,
});

/** Turn `value` waiting in the queue. */
export const queuedTurn = (value: number): Turn => ({
  ...turnBase(value),
  state: "queued",
});

/** Turn `value` running. */
export const runningTurn = (value: number): Turn => ({
  ...turnBase(value),
  state: "running",
});

/** Turn `value` completed with `responseText`. */
export const completedTurn = (value: number, responseText: string): Turn => ({
  ...turnBase(value),
  responseText,
  state: "completed",
});

/** Turn `value` failed because the runtime did. */
export const failedTurn = (value: number): Turn => ({
  ...turnBase(value),
  failureReason: "runtime_failed",
  state: "failed",
});

/** What `turn.show` answers with a turn. */
export const turnShowReply = (turn: Turn): Reply => ({
  result: { method: "turn.show", turn },
});

/** What `session.show` answers with a Session. */
export const sessionShowReply = (session: Session): Reply => ({
  result: { method: "session.show", session },
});

const afterOf = (parameters: unknown): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, "afterSessionCursor"))
    : "0";

/**
 * A Node's event log. `append` adds events in cursor order, and `answer` serves
 * `session.events.list` as the Node does: the events after the cursor, at most
 * `pageSize` of them, with `nextSessionCursor` when more follow.
 */
export const makeEventLog = (pageSize = 32) => {
  const events: SessionEvent[] = [];
  return {
    answer: (parameters: unknown): Reply => {
      const after = BigInt(afterOf(parameters));
      const later = events.filter(
        ({ sessionCursor }) => BigInt(sessionCursor) > after,
      );
      const items = later.slice(0, pageSize);
      const next = later.length > pageSize ? items.at(-1) : undefined;
      return {
        result: {
          headSessionCursor: String(events.length),
          items,
          method: "session.events.list",
          ...(next === undefined
            ? {}
            : { nextSessionCursor: next.sessionCursor }),
          sessionId: SESSION,
        },
      };
    },
    append: (...more: readonly SessionEvent[]) => {
      events.push(...more);
    },
  };
};

/** What the Node answers a send with: a new turn, queued, bound to the command. */
export const sendResult = (commandId: string): TurnSendResult => ({
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "user_01",
    aggregateRevision: "8",
    commandId,
    createdAt: AT,
    eventCursor: "9",
    method: "turn.send",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turnId(9), type: "turn" },
    updatedAt: AT,
  },
  turn: queuedTurn(9),
});
