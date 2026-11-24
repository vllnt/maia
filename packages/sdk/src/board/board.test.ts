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
  replyCount: 0,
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

void test("board SDK lists the tasks a Session or a Project holds and refuses any other", async () => {
  const { text: _held, ...claimedSummary } = claimedTask;
  const heldBy = (sessionId: string) => ({
    ...claimedSummary,
    claim: {
      ...claimedSummary.claim,
      claimant: { ...claimedSummary.claim.claimant, sessionId },
    },
  });
  const page = (sessionId: string) => ({
    items: [heldBy(sessionId)],
    method: "board.task.list",
  });
  const filters = [
    { sessionId: "session_01" },
    { projectId: "project_01" },
    { projectId: "project_01", sessionId: "session_01" },
    { projectId: "project_01", workspaceId: "workspace_01" },
  ];
  const answers = await Promise.all(
    filters.map(async (parameters) => {
      const seen: unknown[] = [];
      const result = await clientFor(page("session_01"), seen).listBoardTasks(
        parameters,
        options,
      );
      return { result, seen };
    }),
  );
  assert.deepEqual(
    answers,
    filters.map((parameters) => ({
      result: page("session_01"),
      seen: [{ method: "board.task.list", parameters }],
    })),
  );
  await assert.rejects(
    clientFor(page("session_02")).listBoardTasks(
      { sessionId: "session_01" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(listed).listBoardTasks({ projectId: "project_01" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor({
      items: [claimedSummary],
      method: "board.task.list",
    }).listBoardTasks({ projectId: "project_01" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(page("session_01")).listBoardTasks(
      { sessionId: "session_01", workspaceId: "workspace_02" },
      options,
    ),
    isInvalidResponse,
  );
});

void test("board SDK pages a task's messages and refuses a page past the limit", async () => {
  const page = {
    ...shown,
    messages: [
      ...shown.messages,
      { ...shown.messages[0], id: "message_02", text: "Noted." },
    ],
    nextCursor: "9",
    replyCount: 5,
  };
  const seen: unknown[] = [];
  const input = { afterCursor: "3", limit: 2, taskId: "task_01" };
  assert.deepEqual(
    await clientFor(page, seen).showBoardTask(input, options),
    page,
  );
  assert.deepEqual(seen, [{ method: "board.task.show", parameters: input }]);
  await assert.rejects(
    clientFor(page).showBoardTask({ limit: 1, taskId: "task_01" }, options),
    isInvalidResponse,
  );
});

const threadAuthor = {
  agent: "reviewer",
  kind: "session",
  via: operator,
} as const;
const rootMessage = {
  author: threadAuthor,
  createdAt: at,
  id: "thread_01",
  labels: [],
  links: [],
  schemaVersion: "maia.board/v1",
  text: "Plan the release.",
  threadId: "thread_01",
} as const;
const replyMessage = {
  ...rootMessage,
  id: "message_02",
  text: "Ship on Friday.",
} as const;
const threadReceipt = (commandId: string, method: string) => ({
  ...receipt(commandId, method, "1"),
  target: { id: "thread_01", type: "board_thread" },
});
const postInput = {
  as: "reviewer",
  commandId: "command_post",
  path: "dev/release",
  text: "Plan the release.",
  workspaceId: "workspace_01",
};
const posted = {
  commandId: "command_post",
  delivery: "new",
  message: rootMessage,
  method: "board.message.post",
  receipt: threadReceipt("command_post", "board.message.post"),
  thread: {
    boardId: "board_01",
    createdAt: at,
    id: "thread_01",
    path: "dev/release",
    schemaVersion: "maia.board/v1",
  },
};
const replyInput = {
  commandId: "command_reply",
  text: "Ship on Friday.",
  threadId: "thread_01",
};
const replied = {
  commandId: "command_reply",
  delivery: "new",
  message: replyMessage,
  method: "board.message.reply",
  receipt: threadReceipt("command_reply", "board.message.reply"),
};
const threadSummary = {
  author: threadAuthor,
  createdAt: at,
  excerpt: "Plan the release.",
  id: "thread_01",
  lastActivityAt: at,
  path: "dev/release",
  replyCount: 1,
  schemaVersion: "maia.board/v1",
  workspaceId: "workspace_01",
} as const;
const readInput = {
  as: "reviewer",
  path: "dev",
  workspaceId: "workspace_01",
};
const pathRead = {
  actor: threadAuthor,
  items: [threadSummary],
  method: "board.path.read",
};
const threadShown = {
  actor: threadAuthor,
  messages: [rootMessage, replyMessage],
  method: "board.thread.show",
  thread: threadSummary,
};

void test("board SDK maps message operations losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(posted, seen).postBoardMessage(postInput, options),
    posted,
  );
  assert.deepEqual(
    await clientFor(replied, seen).replyToBoardMessage(replyInput, options),
    replied,
  );
  assert.deepEqual(
    await clientFor(pathRead, seen).readBoardPath(readInput, options),
    pathRead,
  );
  const showInput = { as: "reviewer", threadId: "thread_01" };
  assert.deepEqual(
    await clientFor(threadShown, seen).showBoardThread(showInput, options),
    threadShown,
  );
  assert.deepEqual(seen, [
    { method: "board.message.post", parameters: postInput },
    { method: "board.message.reply", parameters: replyInput },
    { method: "board.path.read", parameters: readInput },
    { method: "board.thread.show", parameters: showInput },
  ]);
});

void test("board SDK treats a mismatched message echo as an unknown outcome", async () => {
  await assert.rejects(
    clientFor(posted).postBoardMessage({ ...postInput, path: "ops" }, options),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(posted).postBoardMessage(
      { ...postInput, commandId: "command_other" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(posted).postBoardMessage(
      { ...postInput, as: "planner" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(posted).postBoardMessage(
      { ...postInput, text: "Another text." },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(replied).replyToBoardMessage(
      { ...replyInput, threadId: "thread_02" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(replied).replyToBoardMessage(
      { ...replyInput, commandId: "command_other" },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("board SDK refuses a message read that does not match its request", async () => {
  await assert.rejects(
    clientFor(pathRead).readBoardPath(
      { ...readInput, workspaceId: "workspace_02" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(pathRead).readBoardPath({ ...readInput, path: "ops" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(pathRead).readBoardPath({ ...readInput, as: "planner" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor({
      ...pathRead,
      items: [threadSummary, { ...threadSummary, id: "thread_02" }],
    }).readBoardPath({ ...readInput, limit: 1 }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(threadShown).showBoardThread({ threadId: "thread_02" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(threadShown).showBoardThread(
      { as: "planner", threadId: "thread_01" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(threadShown).showBoardThread(
      { limit: 1, threadId: "thread_01" },
      options,
    ),
    isInvalidResponse,
  );
});

void test("session list and show carry the board tasks each Session holds", async () => {
  const heldTask = {
    claimedAt: at,
    id: "task_01",
    leaseExpiresAt: "2026-11-23T09:05:00.000Z",
    state: "claimed",
    title: "Fix the login.",
  } as const;
  const session = {
    createdAt: at,
    heldTaskCount: 1,
    heldTasks: [heldTask],
    id: "session_01",
    projectId: "project_01",
    revision: "2",
    schemaVersion: 4,
    state: "running",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const page = { items: [session], method: "session.list" } as const;
  const one = { method: "session.show", session } as const;
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(page, seen).listSessions(
      { projectId: "project_01" },
      options,
    ),
    page,
  );
  assert.deepEqual(
    await clientFor(one, seen).showSession(
      { sessionId: "session_01" },
      options,
    ),
    one,
  );
  assert.deepEqual(seen, [
    { method: "session.list", parameters: { projectId: "project_01" } },
    { method: "session.show", parameters: { sessionId: "session_01" } },
  ]);
  const mismatched = [
    { ...session, heldTaskCount: 2 },
    { ...session, heldTasks: [{ ...heldTask, state: "ready" }] },
    { ...session, heldTasks: [] },
  ];
  await Promise.all(
    mismatched.map((wrong) =>
      assert.rejects(
        clientFor({ method: "session.show", session: wrong }).showSession(
          { sessionId: "session_01" },
          options,
        ),
        isInvalidResponse,
      ),
    ),
  );
});
