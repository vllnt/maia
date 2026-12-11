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
  priority: "normal",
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
    binding: "lease",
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
  activity: [
    { actor: operator, at, kind: "created", origin: "maia", revision: "1" },
  ],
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
const isInvalidRequest = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_request";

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
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listed, seen).listBoardTasks(
      { inProjectId: "project_01" },
      options,
    ),
    listed,
  );
  assert.deepEqual(seen, [
    { method: "board.task.list", parameters: { inProjectId: "project_01" } },
  ]);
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

const planReceipt = {
  ...receipt("command_plan", "board.task.plan", "1"),
  target: { id: "board_01", type: "board" },
};
const planInput = {
  as: "planner",
  commandId: "command_plan",
  tasks: [
    { key: "build", path: "dev", text: "Build it." },
    {
      assignee: `agent_${"a".repeat(32)}`,
      key: "review",
      labels: [{ key: "area", value: "auth" }],
      needs: ["build", "task_01"],
      path: "review/api",
      text: "Review it.",
    },
  ],
  workspaceId: "workspace_01",
};
const planned = {
  commandId: "command_plan",
  delivery: "new",
  method: "board.task.plan",
  receipt: planReceipt,
  tasks: [
    { id: "task_10", key: "build", path: "dev", revision: "1", state: "ready" },
    {
      id: "task_11",
      key: "review",
      path: "review/api",
      revision: "1",
      state: "waiting",
    },
  ],
};

void test("board SDK sends a plan as one request and checks every planned task", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(planned, seen).planBoardTasks(planInput, options),
    planned,
  );
  assert.deepEqual(seen, [
    { method: "board.task.plan", parameters: planInput },
  ]);
  const [first, second] = planned.tasks;
  await assert.rejects(
    clientFor({ ...planned, tasks: [second, first] }).planBoardTasks(
      planInput,
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor({ ...planned, tasks: [first] }).planBoardTasks(
      planInput,
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("board SDK sends a create's needs and checks the task waits on them", async () => {
  const needsInput = { ...createInput, needs: ["task_00"] };
  const waitingTask = { ...readyTask, needs: ["task_00"], state: "waiting" };
  const waiting = change("board.task.create", "command_create", waitingTask);
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(waiting, seen).createBoardTask(needsInput, options),
    waiting,
  );
  assert.deepEqual(seen, [
    { method: "board.task.create", parameters: needsInput },
  ]);
  await assert.rejects(
    clientFor(created).createBoardTask(needsInput, options),
    isOutcomeUnknown,
  );
});

const agentId = `agent_${"c".repeat(32)}`;

void test("board SDK assigns a task to one Agent or the pool and checks the task it gets back", async () => {
  const assignInput = {
    assignee: agentId,
    commandId: "command_assign",
    expectedRevision: "1",
    taskId: "task_01",
  };
  const assignedTask = { ...readyTask, assignee: agentId, revision: "2" };
  const assigned = change("board.task.assign", "command_assign", assignedTask);
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(assigned, seen).assignBoardTask(assignInput, options),
    assigned,
  );
  const poolInput = {
    commandId: "command_assign",
    expectedRevision: "1",
    pool: true as const,
    taskId: "task_01",
  };
  const pooled = change("board.task.assign", "command_assign", {
    ...readyTask,
    revision: "2",
  });
  assert.deepEqual(
    await clientFor(pooled, seen).assignBoardTask(poolInput, options),
    pooled,
  );
  assert.deepEqual(seen, [
    { method: "board.task.assign", parameters: assignInput },
    { method: "board.task.assign", parameters: poolInput },
  ]);
  await assert.rejects(
    clientFor(pooled).assignBoardTask(assignInput, options),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(assigned).assignBoardTask(poolInput, options),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(
      change("board.task.assign", "command_assign", {
        ...assignedTask,
        revision: "3",
      }),
    ).assignBoardTask(assignInput, options),
    isOutcomeUnknown,
  );
});

void test("board SDK files a triage task at a priority and assigns it to a person", async () => {
  const triageInput = {
    ...createInput,
    priority: "high",
    triage: true,
  } as const;
  const triageTask = {
    ...readyTask,
    priority: "high",
    state: "triage",
  } as const;
  const filed = change("board.task.create", "command_create", triageTask);
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(filed, seen).createBoardTask(triageInput, options),
    filed,
  );
  await assert.rejects(
    clientFor(created).createBoardTask(triageInput, options),
    isOutcomeUnknown,
  );
  const personInput = {
    commandId: "command_assign",
    expectedRevision: "1",
    personAssignee: "actor_person_02",
    taskId: "task_01",
  };
  const personTask = {
    ...triageTask,
    personAssignee: "actor_person_02",
    revision: "2",
  };
  const kept = change("board.task.assign", "command_assign", personTask);
  assert.deepEqual(
    await clientFor(kept, seen).assignBoardTask(personInput, options),
    kept,
  );
  assert.deepEqual(seen, [
    { method: "board.task.create", parameters: triageInput },
    { method: "board.task.assign", parameters: personInput },
  ]);
  await assert.rejects(
    clientFor(
      change("board.task.assign", "command_assign", {
        ...triageTask,
        revision: "2",
      }),
    ).assignBoardTask(personInput, options),
    isOutcomeUnknown,
  );
});

void test("board SDK updates a task and checks each named field and the state it lands in", async () => {
  const updateInput = {
    commandId: "command_update",
    expectedRevision: "2",
    priority: "urgent",
    state: "in_review",
    taskId: "task_01",
  } as const;
  const reviewTask = {
    ...claimedTask,
    priority: "urgent",
    revision: "3",
    state: "in_review",
  };
  const reviewed = change("board.task.update", "command_update", reviewTask);
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(reviewed, seen).updateBoardTask(updateInput, options),
    reviewed,
  );
  assert.deepEqual(seen, [
    { method: "board.task.update", parameters: updateInput },
  ]);
  const acceptInput = {
    commandId: "command_update",
    expectedRevision: "2",
    state: "accepted",
    taskId: "task_01",
  } as const;
  const accepted = change("board.task.update", "command_update", {
    ...readyTask,
    revision: "3",
  });
  assert.deepEqual(
    await clientFor(accepted).updateBoardTask(acceptInput, options),
    accepted,
  );
  await assert.rejects(
    clientFor(reviewed).updateBoardTask(acceptInput, options),
    isOutcomeUnknown,
  );
  const lowTask = { ...reviewTask, priority: "low" };
  await assert.rejects(
    clientFor(
      change("board.task.update", "command_update", lowTask),
    ).updateBoardTask(updateInput, options),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(reviewed).updateBoardTask(
      { ...updateInput, priority: undefined, state: undefined },
      options,
    ),
    isInvalidRequest,
  );
});

void test("board SDK previews and confirms a delegation and checks the task lands claimed by the new Session", async () => {
  const previewInput = {
    commandId: "command_delegate",
    expectedRevision: "1",
    taskId: "task_01",
  };
  const sealed = {
    inputDigest: "a".repeat(64),
    proof: "b".repeat(43),
    validUntil: at,
  };
  const preview = {
    ...previewInput,
    ...sealed,
    claimBinding: "session",
    goal: {
      dod: [{ text: "PR merged, or the result stated" }],
      text: "Fix the login.",
    },
    method: "board.task.delegate.preview",
    workspaceId: "workspace_01",
  };
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(preview, seen).previewDelegateBoardTask(
      previewInput,
      options,
    ),
    preview,
  );
  assert.deepEqual(seen, [
    { method: "board.task.delegate.preview", parameters: previewInput },
  ]);
  await assert.rejects(
    clientFor({ ...preview, expectedRevision: "2" }).previewDelegateBoardTask(
      previewInput,
      options,
    ),
    isInvalidResponse,
  );
  const confirmInput = { ...previewInput, ...sealed };
  const delegatedTask = {
    ...readyTask,
    claim: {
      binding: "session",
      claimant: {
        agent: "worker",
        kind: "session",
        sessionId: "session_01",
        via: operator,
      },
      claimedAt: at,
    },
    revision: "2",
    state: "claimed",
  } as const;
  const delegated = {
    ...change("board.task.delegate.confirm", "command_delegate", delegatedTask),
    sessionId: "session_01",
  };
  assert.deepEqual(
    await clientFor(delegated).confirmDelegateBoardTask(confirmInput, options),
    delegated,
  );
  await assert.rejects(
    clientFor({
      ...delegated,
      sessionId: "session_02",
    }).confirmDelegateBoardTask(confirmInput, options),
    isOutcomeUnknown,
  );
});

void test("board SDK takes a replay of a create or an update whose text a later update changed", async () => {
  const edited = { ...readyTask, text: "C", title: "C" };
  const replayedCreate = {
    ...change("board.task.create", "command_create", edited),
    delivery: "duplicate",
  };
  assert.deepEqual(
    await clientFor(replayedCreate).createBoardTask(createInput, options),
    replayedCreate,
  );
  await assert.rejects(
    clientFor(
      change("board.task.create", "command_create", edited),
    ).createBoardTask(createInput, options),
    isOutcomeUnknown,
  );
  const textInput = {
    commandId: "command_update",
    expectedRevision: "1",
    taskId: "task_01",
    text: "B",
  } as const;
  const editedTwo = { ...edited, revision: "2" };
  const replayedUpdate = {
    ...change("board.task.update", "command_update", editedTwo),
    delivery: "duplicate",
  };
  assert.deepEqual(
    await clientFor(replayedUpdate).updateBoardTask(textInput, options),
    replayedUpdate,
  );
  await assert.rejects(
    clientFor(
      change("board.task.update", "command_update", editedTwo),
    ).updateBoardTask(textInput, options),
    isOutcomeUnknown,
  );
});

void test("board SDK promotes a thread and checks the task is that thread at revision 1", async () => {
  const promoteInput = {
    commandId: "command_promote",
    needs: ["task_00"],
    threadId: "task_01",
    workspaceId: "workspace_01",
  };
  const promotedTask = { ...readyTask, needs: ["task_00"], state: "waiting" };
  const promoted = change(
    "board.task.promote",
    "command_promote",
    promotedTask,
  );
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(promoted, seen).promoteBoardThread(promoteInput, options),
    promoted,
  );
  assert.deepEqual(seen, [
    { method: "board.task.promote", parameters: promoteInput },
  ]);
  await Promise.all(
    [
      { threadId: "thread_02" },
      { needs: [] },
      { workspaceId: "workspace_02" },
      { commandId: "command_other" },
    ].map((mismatch) =>
      assert.rejects(
        clientFor(promoted).promoteBoardThread(
          { ...promoteInput, ...mismatch },
          options,
        ),
        isOutcomeUnknown,
      ),
    ),
  );
});

void test("board SDK replaces a task's needs and checks the task waits on exactly them", async () => {
  const replaceInput = {
    commandId: "command_needs",
    expectedRevision: "1",
    needs: ["task_02", "task_03"],
    taskId: "task_01",
  };
  const waitingTask = {
    ...readyTask,
    needs: ["task_02", "task_03"],
    revision: "2",
    state: "waiting",
  };
  const replaced = change(
    "board.task.needs.replace",
    "command_needs",
    waitingTask,
  );
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(replaced, seen).replaceBoardTaskNeeds(
      replaceInput,
      options,
    ),
    replaced,
  );
  assert.deepEqual(seen, [
    { method: "board.task.needs.replace", parameters: replaceInput },
  ]);
  await assert.rejects(
    clientFor(replaced).replaceBoardTaskNeeds(
      { ...replaceInput, needs: [] },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(replaced).replaceBoardTaskNeeds(
      { ...replaceInput, needs: ["task_03", "task_02"] },
      options,
    ),
    isOutcomeUnknown,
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
