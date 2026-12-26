import type {
  TurnCancelResult,
  TurnQueueEditResult,
  TurnQueueListResult,
  TurnQueuePromoteResult,
} from "@maiaos/sdk";

const createdAt = "2026-10-23T08:00:00.000Z";

export const receipt = (method: string, commandId: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId,
    createdAt,
    eventCursor: "8",
    method,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_1", type: "turn" },
    updatedAt: createdAt,
  }) as const;

export const runningTurn = {
  createdAt,
  id: "turn_1",
  input: { text: "Inspect the repository.", type: "text" },
  revision: "3",
  schemaVersion: 1,
  sessionId: "session_1",
  sessionRevision: "5",
  state: "running",
  updatedAt: createdAt,
} as const;

export const cancelled: TurnCancelResult = {
  delivery: "new",
  method: "turn.cancel",
  outcome: "cancelled",
  receipt: receipt("turn.cancel", "cancel-2"),
  turn: {
    ...runningTurn,
    failureReason: "turn_rejected",
    id: "turn_2",
    state: "failed",
  },
};

export const queue: TurnQueueListResult = {
  activeTurn: { id: "turn_1", revision: "3", state: "running" },
  method: "turn.queue.list",
  queue: [
    {
      createdAt,
      id: "turn_2",
      inputPreview: "Run the tests",
      position: 1,
      revision: "1",
    },
    {
      createdAt,
      id: "turn_3",
      inputPreview: "Then\nsummarize\tit\u001B[2J‮",
      position: 2,
      revision: "1",
    },
  ],
  sessionId: "session_1",
};

export const promoted: TurnQueuePromoteResult = {
  delivery: "new",
  method: "turn.queue.promote",
  outcome: "promoted",
  path: "interrupt-restart",
  receipt: receipt("turn.queue.promote", "promote-2"),
  sourceTurnId: "turn_1",
  turn: { ...runningTurn, id: "turn_2", revision: "2", state: "queued" },
};

export const edited: TurnQueueEditResult = {
  delivery: "new",
  method: "turn.queue.edit",
  receipt: receipt("turn.queue.edit", "edit-2"),
  turn: {
    ...runningTurn,
    id: "turn_2",
    input: { text: "Run the fast tests", type: "text" },
    revision: "2",
    state: "queued",
  },
};
