import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-11-23T09:00:00.000Z";
const operator = { id: "actor_local_user", kind: "person" } as const;
const readyTask = {
  createdAt: at,
  id: "task_01",
  labels: [{ key: "area", value: "auth" }],
  ownedBy: "board",
  path: "dev/api",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  text: "Fix the login.",
  title: "Fix the login.",
  updatedAt: at,
  workspaceId: "workspace_01",
} as const;
const claimedTask = {
  ...readyTask,
  claim: {
    claimant: { agent: "reviewer", kind: "session", via: operator },
    claimedAt: at,
    leaseExpiresAt: "2026-11-23T09:05:00.000Z",
  },
  revision: "2",
  state: "claimed",
} as const;
const receipt = (commandId: string, method: string, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "task_01", type: "board_task" },
  updatedAt: at,
});
const change = (
  method: string,
  commandId: string,
  task: { readonly revision: string },
) => ({
  commandId,
  delivery: "new",
  method,
  receipt: receipt(commandId, method, task.revision),
  task,
});

const token = "t".repeat(43);
const createInput = {
  commandId: "command_create",
  labels: readyTask.labels,
  path: "dev/api",
  text: "Fix the login.",
  workspaceId: "workspace_01",
};
const created = change("board.task.create", "command_create", readyTask);
const claimInput = {
  as: "reviewer",
  commandId: "command_claim",
  path: "dev",
  workspaceId: "workspace_01",
};
const claimed = {
  ...change("board.task.claim", "command_claim", claimedTask),
  claimToken: token,
};
const completeInput = {
  claimToken: token,
  commandId: "command_complete",
  expectedRevision: "2",
  result: "Done.",
  taskId: "task_01",
};
const completedTask = {
  ...readyTask,
  result: "Done.",
  revision: "3",
  state: "completed",
} as const;
const completed = change(
  "board.task.complete",
  "command_complete",
  completedTask,
);
const { text: _text, ...readySummary } = readyTask;
const listed = { items: [readySummary], method: "board.task.list" };
const shown = {
  messages: [
    {
      author: operator,
      createdAt: at,
      id: "task_01",
      labels: readyTask.labels,
      links: [],
      schemaVersion: "maia.board/v1",
      text: "Fix the login.",
      threadId: "task_01",
    },
  ],
  method: "board.task.show",
  task: claimedTask,
};

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";
const isInvalidResponse = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_response";

void test("board SDK maps task operations losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(created, seen).createBoardTask(createInput, options),
    created,
  );
  assert.deepEqual(
    await clientFor(claimed, seen).claimBoardTask(claimInput, options),
    claimed,
  );
  assert.deepEqual(
    await clientFor(completed, seen).completeBoardTask(completeInput, options),
    completed,
  );
  assert.deepEqual(
    await clientFor(listed, seen).listBoardTasks(
      { path: "dev", state: "ready", workspaceId: "workspace_01" },
      options,
    ),
    listed,
  );
  assert.deepEqual(
    await clientFor(shown, seen).showBoardTask({ taskId: "task_01" }, options),
    shown,
  );
  assert.deepEqual(seen, [
    { method: "board.task.create", parameters: createInput },
    { method: "board.task.claim", parameters: claimInput },
    { method: "board.task.complete", parameters: completeInput },
    {
      method: "board.task.list",
      parameters: { path: "dev", state: "ready", workspaceId: "workspace_01" },
    },
    { method: "board.task.show", parameters: { taskId: "task_01" } },
  ]);
});

void test("board SDK treats a mismatched change echo as an unknown outcome", async () => {
  await assert.rejects(
    clientFor(created).createBoardTask(
      { ...createInput, workspaceId: "workspace_02" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(claimed).claimBoardTask({ ...claimInput, path: "ops" }, options),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(claimed).claimBoardTask(
      { ...claimInput, as: "planner" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(completed).completeBoardTask(
      { ...completeInput, expectedRevision: "1" },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("board SDK refuses a read that does not match its filter", async () => {
  await assert.rejects(
    clientFor(listed).listBoardTasks(
      { state: "claimed", workspaceId: "workspace_01" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(shown).showBoardTask({ taskId: "task_02" }, options),
    isInvalidResponse,
  );
});
