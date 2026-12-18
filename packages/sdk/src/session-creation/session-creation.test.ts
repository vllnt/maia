import assert from "node:assert/strict";
import test from "node:test";

import { receiptGetResultSchema } from "@maiaos/protocol";
import { Cause, type Duration, Effect, Exit, Fiber, Ref } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { TestClock } from "effect/testing";

import { createLocalNodeEffectClient } from "../client/effect.js";
import {
  awaitSessionRunning,
  createSessions,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  type MaiaTransport,
  MAX_SESSION_CREATION_TASKS,
  orderExecutionWorkspaces,
  planSessionCreation,
  type Session,
  sessionCreateResultSchema,
  type SessionCreationClient,
  type SessionCreationOutcome,
  sessionShowResultSchema,
  sessionStartResultSchema,
  turnSendResultSchema,
  type Workspace,
  workspaceListResultSchema,
} from "../index.js";

import {
  awaitSessionRunningWith,
  createSessionsEffect,
  createSessionsWith,
  fromPromiseClient,
} from "./effect.js";

const at = "2026-10-02T12:00:00.000Z";

const workspace = (
  id: string,
  patch: Partial<Pick<Workspace, "kind" | "name" | "state">> = {},
) => ({
  createdAt: at,
  id,
  kind: "git-worktree" as const,
  name: id,
  projectId: "project_alpha",
  revision: "1",
  schemaVersion: 1 as const,
  state: "ready" as const,
  updatedAt: at,
  ...patch,
});

const receipt = (commandId: string, method: string, target: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: method.startsWith("turn") ? "turn" : "session" },
  updatedAt: at,
});

type Fault = (call: {
  readonly commandId?: string;
  readonly method: string;
}) => "after" | "before" | undefined;

const lost = () =>
  new MaiaClientError("outcome_unknown", "The answer was lost.");

/**
 * A Node in memory with the idempotency the real one has: a command ID it
 * already committed returns its first result as a duplicate when the input
 * is the same, and refuses a different input with `storage_conflict`. A
 * Session runs after two reads, or fails when its ID is in `failing`.
 */
const makeNode = (fault?: Fault) => {
  const sessions = new Map<string, Session>();
  const committed = new Map<string, unknown>();
  const inputs = new Map<string, string>();
  const turns: string[] = [];
  const calls: string[] = [];
  const reads = new Map<string, number>();
  const failing = new Set<string>();
  let inFlight = 0;
  let peak = 0;
  const once = async <TResult>(
    method: string,
    request: undefined | { readonly commandId: string },
    commit: () => TResult,
  ): Promise<TResult> => {
    const commandId = request?.commandId;
    calls.push(`${method}:${commandId ?? ""}`);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await Promise.resolve();
    inFlight -= 1;
    const injected = fault?.({
      ...(commandId === undefined ? {} : { commandId }),
      method,
    });
    if (injected === "before") throw lost();
    const prior =
      commandId === undefined ? undefined : committed.get(commandId);
    const input = JSON.stringify(request);
    if (prior !== undefined && inputs.get(commandId ?? "") !== input)
      throw new MaiaClientError("remote_error", "Different input.", {
        remoteError: {
          code: "storage_conflict",
          message:
            "The command identifier was already used for different input.",
          retryable: false,
        },
      });
    if (commandId !== undefined) inputs.set(commandId, input);
    const result = (prior ?? commit()) as TResult;
    if (commandId !== undefined) committed.set(commandId, result);
    if (injected === "after") throw lost();
    return prior === undefined
      ? result
      : ({ ...(result as object), delivery: "duplicate" } as TResult);
  };
  const bump = (session: Session, state: Session["state"]): Session => {
    const next = {
      ...session,
      ...(state === "failed"
        ? {
            failure: {
              code: "worker_start_failed",
              message: "The Codex CLI would not start.",
            },
          }
        : {}),
      revision: String(Number(session.revision) + 1),
      state,
    };
    sessions.set(session.id, next);
    return next;
  };
  const requireSession = (sessionId: string): Session => {
    const session = sessions.get(sessionId);
    if (session === undefined) throw new Error(`No ${sessionId}.`);
    return session;
  };
  const client: SessionCreationClient = {
    createSession: (parameters) =>
      once("session.create", parameters, () => {
        const id = `session_${String(sessions.size + 1)}`;
        const session = {
          createdAt: at,
          id,
          projectId: "project_alpha",
          revision: "1",
          schemaVersion: 4 as const,
          state: "idle" as const,
          updatedAt: at,
          workspaceId: parameters.workspaceId,
          workspaceRevision: "1",
        };
        sessions.set(id, session);
        return sessionCreateResultSchema.parse({
          delivery: "new",
          method: "session.create",
          receipt: receipt(parameters.commandId, "session.create", id),
          session,
        });
      }),
    getReceipt: async ({ commandId }) => {
      calls.push(`receipt.get:${commandId}`);
      await Promise.resolve();
      // The Node keeps a sent turn's bare record as the receipt's result.
      const sent = committed.get(commandId) as
        | undefined
        | {
            readonly method?: string;
            readonly receipt?: unknown;
            readonly turn?: unknown;
          };
      if (sent?.method !== "turn.send")
        throw new MaiaClientError("remote_error", "No receipt.", {
          remoteError: {
            code: "resource_not_found",
            message: "No receipt.",
            retryable: false,
          },
        });
      return receiptGetResultSchema.parse({
        method: "receipt.get",
        receipt: sent.receipt,
        result: sent.turn,
      });
    },
    listWorkspaces: (parameters) =>
      once("workspace.list", undefined, () =>
        workspaceListResultSchema.parse({
          items: [
            workspace("workspace_starting", { state: "provisioning" }),
            workspace("workspace_branch"),
            workspace("workspace_main", { kind: "local-main", name: "main" }),
          ].filter((item) => item.projectId === parameters.projectId),
          method: "workspace.list",
        }),
      ),
    sendTurn: (parameters) =>
      once("turn.send", parameters, () => {
        const session = requireSession(parameters.sessionId);
        if (session.revision !== parameters.expectedRevision)
          throw new MaiaClientError("remote_error", "Stale.", {
            remoteError: {
              code: "revision_conflict",
              message: "Stale.",
              retryable: false,
            },
          });
        const turnId = `turn_${String(turns.length + 1)}`;
        turns.push(turnId);
        const next = bump(session, "running");
        return turnSendResultSchema.parse({
          delivery: "new",
          method: "turn.send",
          receipt: receipt(parameters.commandId, "turn.send", turnId),
          turn: {
            createdAt: at,
            id: turnId,
            input: parameters.input,
            revision: "1",
            schemaVersion: 1,
            sessionId: session.id,
            sessionRevision: next.revision,
            state: "queued",
            updatedAt: at,
          },
        });
      }),
    showSession: (parameters) =>
      once("session.show", undefined, () => {
        const session = requireSession(parameters.sessionId);
        const count = (reads.get(session.id) ?? 0) + 1;
        reads.set(session.id, count);
        const shown =
          session.state === "starting" && count >= 2
            ? bump(session, failing.has(session.id) ? "failed" : "running")
            : session;
        return sessionShowResultSchema.parse({
          method: "session.show",
          session: shown,
        });
      }),
    startSession: (parameters) =>
      once("session.start", parameters, () => {
        const session = requireSession(parameters.sessionId);
        return sessionStartResultSchema.parse({
          delivery: "new",
          method: "session.start",
          receipt: receipt(parameters.commandId, "session.start", session.id),
          session: bump(session, "starting"),
        });
      }),
  };
  return { calls, client, failing, peak: () => peak, turns };
};

const ids = () => {
  let next = 0;
  return (prefix: "command" | "request") => {
    next += 1;
    return `${prefix}_${String(next)}`;
  };
};

const stages = (outcomes: readonly SessionCreationOutcome[]) =>
  outcomes.map((outcome) => outcome.stage);

void test("a plan splits lines, refuses oversized and surplus ones, and mints IDs once", async () => {
  const node = makeNode();
  const lines = [
    "  first task ",
    "",
    "x".repeat(16 * 1024 + 1),
    ...Array.from(
      { length: MAX_SESSION_CREATION_TASKS },
      (_, index) => `task ${String(index)}`,
    ),
  ];
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "lines",
      text: lines.join("\r\n"),
      workspaceId: "workspace_named",
    },
    { newId: ids() },
  );
  assert.equal(plan.workspaceId, "workspace_named");
  assert.equal(plan.items.length, MAX_SESSION_CREATION_TASKS);
  assert.deepEqual(plan.items[0], {
    commands: { create: "command_1", send: "command_2", start: "command_3" },
    index: 0,
    line: 1,
    task: "first task",
  });
  assert.deepEqual(plan.refusals, [
    { line: 3, reason: "too_long" },
    { line: 35, reason: "over_batch_limit" },
  ]);
  assert.deepEqual(node.calls, []);
});

void test("without a Workspace a plan takes the Project's ready main checkout", async () => {
  const node = makeNode();
  const plan = await planSessionCreation(
    node.client,
    {
      projectId: "project_alpha",
      session: { executor: "claude-code" },
      split: "whole",
      text: "",
    },
    { newId: ids() },
  );
  assert.equal(plan.workspaceId, "workspace_main");
  assert.deepEqual(
    plan.items.map((item) => item.task),
    [undefined],
  );
  await assert.rejects(
    planSessionCreation(
      node.client,
      {
        projectId: "project_alpha",
        session: {},
        split: "lines",
        text: "go",
        workspaceId: "workspace_starting",
      },
      { newId: ids() },
    ),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_request",
  );
  await assert.rejects(
    planSessionCreation(
      node.client,
      {
        session: {},
        split: "lines",
        text: " \n ",
        workspaceId: "workspace_main",
      },
      { newId: ids() },
    ),
    /at least one task/u,
  );
  assert.deepEqual(
    orderExecutionWorkspaces([
      workspace("workspace_b", { name: "b" }),
      workspace("workspace_main", { kind: "local-main", name: "z" }),
      workspace("workspace_a", { name: "a" }),
      workspace("workspace_failed", { state: "failed" }),
    ]).map((item) => item.id),
    ["workspace_main", "workspace_a", "workspace_b"],
  );
});

void test("each task becomes a running Session whose first turn is that task, four at a time", async () => {
  const node = makeNode();
  const newId = ids();
  const text = Array.from({ length: 6 }, (_, index) => `task ${String(index)}`);
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "lines",
      text: text.join("\n"),
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const reported: (readonly string[])[] = [];
  const outcomes = await createSessions(node.client, plan, {
    newId,
    onProgress: (current) => reported.push(stages(current)),
  });
  assert.deepEqual(
    stages(outcomes),
    Array.from({ length: 6 }, () => "sent"),
  );
  assert.equal(node.turns.length, 6);
  assert.ok(node.peak() <= 4);
  assert.deepEqual(
    reported[0],
    Array.from({ length: 6 }, () => "pending"),
  );
  assert.deepEqual(outcomes[0]?.sent.send?.input, {
    text: "task 0",
    type: "text",
  });
  assert.equal(outcomes[0]?.sent.send?.commandId, plan.items[0]?.commands.send);
});

void test("a retry replays only unsettled items with the same IDs and never sends a turn twice", async () => {
  const faults = new Map<string, "after" | "before">();
  const node = makeNode((call) => {
    const fault = faults.get(`${call.method}:${call.commandId ?? ""}`);
    faults.delete(`${call.method}:${call.commandId ?? ""}`);
    return fault;
  });
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "lines",
      text: "one\ntwo\nthree",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const [first, second, third] = plan.items;
  if (first === undefined || second === undefined || third === undefined)
    throw new Error("Three items.");
  faults.set(`turn.send:${second.commands.send}`, "after");
  faults.set(`session.create:${third.commands.create}`, "before");
  const firstRun = await createSessions(node.client, plan, { newId });
  assert.deepEqual(stages(firstRun), ["sent", "unknown", "unknown"]);
  assert.deepEqual(firstRun[1]?.error, {
    _tag: "MaiaError",
    code: "outcome_unknown",
    commandId: second.commands.send,
    kind: "outcome_unknown",
    operationId: "turn.send",
    retryable: true,
  });
  assert.equal(firstRun[2]?.error?.commandId, third.commands.create);
  assert.deepEqual(firstRun[2]?.receipts, {});
  assert.equal(node.turns.length, 2);

  const before = node.calls.length;
  const retried = await createSessions(node.client, plan, {
    newId,
    previous: firstRun,
  });
  assert.deepEqual(stages(retried), ["sent", "sent", "sent"]);
  assert.equal(node.turns.length, 3);
  assert.deepEqual(
    retried.map((outcome) => outcome.turnId),
    [firstRun[0]?.turnId, "turn_2", "turn_3"],
  );
  const replayed = node.calls.slice(before);
  assert.equal(
    replayed.some((call) => call.includes(first.commands.create)),
    false,
  );
  assert.deepEqual(
    replayed.filter((call) => call.startsWith("turn.send")),
    [`turn.send:${second.commands.send}`, `turn.send:${third.commands.send}`],
  );
  assert.deepEqual(retried[1]?.sent.send, firstRun[1]?.sent.send);
  assert.equal(
    retried[1]?.receipts.send?.commandId,
    second.commands.send,
    "the replayed turn keeps the receipt the Node returns for its command",
  );
  assert.equal(retried[2]?.receipts.create?.commandId, third.commands.create);
});

void test("a fresh retry of the same plan, with no previous outcome, returns the first result after the Session moved on", async () => {
  const node = makeNode();
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "whole",
      text: "write the file",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const first = await createSessions(node.client, plan, { newId });
  assert.deepEqual(stages(first), ["sent"]);
  assert.deepEqual(
    node.calls.filter((call) => call.startsWith("receipt.get")),
    [],
    "a create the Node did not replay asks for no receipt",
  );

  const retried = await createSessions(node.client, plan, { newId });

  assert.strictEqual(retried[0]?.error, first[0]?.error);
  assert.deepEqual(stages(retried), ["sent"]);
  assert.equal(retried[0]?.sessionId, first[0]?.sessionId);
  assert.equal(retried[0]?.turnId, first[0]?.turnId);
  assert.deepEqual(retried[0]?.receipts.send, first[0]?.receipts.send);
  assert.equal(node.turns.length, 1);
});

/** A fresh retry after the first run's send failed `fault`: the task goes to the Node once. */
const retriesAfterLostSend = async (fault: "after" | "before") => {
  let armed = true;
  const node = makeNode((call) => {
    if (!armed || call.method !== "turn.send") return;
    armed = false;
    return fault;
  });
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "whole",
      text: "write the file",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const first = await createSessions(node.client, plan, { newId });
  assert.deepEqual(stages(first), ["unknown"], fault);

  const retried = await createSessions(node.client, plan, { newId });

  assert.deepEqual(stages(retried), ["sent"], fault);
  assert.equal(node.turns.length, 1, fault);
  assert.equal(
    node.calls.filter((call) => call.startsWith("turn.send")).length,
    fault === "before" ? 2 : 1,
    fault,
  );
  assert.equal(retried[0]?.turnId, "turn_1", fault);
};

void test("a fresh retry sends the task once when the first send never landed", () =>
  retriesAfterLostSend("before"));

void test("a fresh retry sends the task once when the first send's answer was lost", () =>
  retriesAfterLostSend("after"));

/** A plan of one task on `node`, with the ID source its runs share. */
const planOne = async (node: ReturnType<typeof makeNode>, text: string) => {
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "whole",
      text,
      workspaceId: "workspace_main",
    },
    { newId },
  );
  return { newId, plan };
};

const settled = (outcomes: readonly SessionCreationOutcome[]) =>
  outcomes.map(({ error, sessionId, stage, turnId }) => [
    stage,
    error?.code,
    sessionId,
    turnId,
  ]);

/** The client with `receipt.get` answered by `read` instead of the Node. */
const readingReceipts = (
  client: SessionCreationClient,
  read: SessionCreationClient["getReceipt"],
): SessionCreationClient => ({ ...client, getReceipt: read });

void test("a fresh retry under the same command IDs with other text settles nothing: the Node refuses its send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write alpha");
  await createSessions(node.client, plan, { newId });
  const other = {
    ...plan,
    items: plan.items.map((item) => ({ ...item, task: "write beta" })),
  };

  const retried = await createSessions(node.client, other, { newId });

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a send receipt of another Session settles nothing: the Node refuses the send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  // A second Session whose plan reuses the first one's send command.
  const items = plan.items.map(({ commands, index, line }) => ({
    commands: { ...commands, create: "command_b", start: "command_b_start" },
    index,
    line,
  }));
  await createSessions(node.client, { ...plan, items }, { newId });
  const withTask = items.map((item) => ({ ...item, task: "write the file" }));

  const retried = await createSessions(
    node.client,
    { ...plan, items: withTask },
    { newId },
  );

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_2", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a send receipt of another actor settles nothing: the Node refuses the send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const client = readingReceipts(node.client, async (parameters, options) => {
    const found = await node.client.getReceipt(parameters, options);
    return { ...found, receipt: { ...found.receipt, actorId: "actor_other" } };
  });

  const retried = await createSessions(client, plan, { newId });

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a credential that may not read receipts retries as before: it sends a task that never landed, once", async () => {
  let armed = true;
  const node = makeNode((call) => {
    if (!armed || call.method !== "turn.send") return;
    armed = false;
    return "before";
  });
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const denied = readingReceipts(node.client, () =>
    Promise.reject(
      new MaiaClientError("remote_error", "Denied.", {
        remoteError: {
          code: "role_denied",
          message: "The orchestrator role may not call receipt.get.",
          retryable: false,
        },
      }),
    ),
  );

  const retried = await createSessions(denied, plan, { newId });
  const again = await createSessions(denied, plan, { newId });

  assert.deepEqual(settled(retried), [
    ["sent", undefined, "session_1", "turn_1"],
  ]);
  // The Node refuses a landed send, as it did before the flow read receipts: never sent twice.
  assert.deepEqual(settled(again), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("an outcome settled from the Node's receipt, passed back as previous, settles only its own task", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write alpha");
  await createSessions(node.client, plan, { newId });
  const recovered = await createSessions(node.client, plan, { newId });
  assert.deepEqual(settled(recovered), [
    ["sent", undefined, "session_1", "turn_1"],
  ]);
  const calls = node.calls.length;
  const otherText = plan.items.map((item) => ({ ...item, task: "write beta" }));
  const otherSend = plan.items.map((item) => ({
    ...item,
    commands: { ...item.commands, send: "command_unused" },
  }));

  const changedText = await createSessions(
    node.client,
    { ...plan, items: otherText },
    { newId, previous: recovered },
  );
  const changedSend = await createSessions(
    node.client,
    { ...plan, items: otherSend },
    { newId, previous: recovered },
  );
  const unchanged = await createSessions(node.client, plan, {
    newId,
    previous: recovered,
  });

  const mismatch = [["refused", "previous_mismatch", undefined, undefined]];
  assert.deepEqual(settled(changedText), mismatch, "other text");
  assert.deepEqual(settled(changedSend), mismatch, "another send command");
  assert.deepEqual(unchanged, recovered, "the same plan stays settled");
  assert.equal(node.calls.length, calls, "no run reaches the Node");
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a send receipt whose turn carried files settles nothing: the Node refuses the send", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const client = readingReceipts(node.client, async (parameters, options) => {
    const found = await node.client.getReceipt(parameters, options);
    const attachment = {
      byteLength: 4,
      mediaType: "image/png",
      name: "plan.png",
      sha256: "0".repeat(64),
    };
    return {
      ...found,
      result: { ...(found.result as object), attachments: [attachment] },
    };
  });

  const retried = await createSessions(client, plan, { newId });

  assert.deepEqual(settled(retried), [
    ["refused", "storage_conflict", "session_1", undefined],
  ]);
  assert.deepEqual(node.turns, ["turn_1"]);
});

void test("a receipt lookup whose answer was lost leaves the item unknown, naming the send's command", async () => {
  const node = makeNode();
  const { newId, plan } = await planOne(node, "write the file");
  await createSessions(node.client, plan, { newId });
  const client = readingReceipts(node.client, () => Promise.reject(lost()));

  const [retried] = await createSessions(client, plan, { newId });

  assert.equal(retried?.stage, "unknown");
  assert.equal(retried?.error?.operationId, "turn.send");
  assert.equal(retried?.error?.commandId, plan.items[0]?.commands.send);
});

void test("each item carries the receipt of every step it committed, or its failed command", async () => {
  const node = makeNode((call) =>
    call.method === "session.start" && call.commandId === "command_9"
      ? "before"
      : undefined,
  );
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: { executor: "codex-cli" },
      split: "lines",
      text: "one\ntwo\nthree",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const failing = plan.items[2];
  assert.equal(failing?.commands.start, "command_9");
  node.failing.add("session_1");
  const outcomes = await createSessions(node.client, plan, { newId });
  assert.deepEqual(stages(outcomes), ["refused", "sent", "unknown"]);
  const [refused, sent, unknown] = outcomes;
  assert.deepEqual(
    Object.entries(sent?.receipts ?? {}).map(([step, value]) => [
      step,
      value.method,
      value.commandId,
    ]),
    [
      ["create", "session.create", plan.items[1]?.commands.create],
      ["start", "session.start", plan.items[1]?.commands.start],
      ["send", "turn.send", plan.items[1]?.commands.send],
    ],
  );
  assert.equal(sent?.receipts.send?.target.id, sent?.turnId);
  assert.equal(sent?.error, undefined);
  assert.deepEqual(Object.keys(refused?.receipts ?? {}), ["create", "start"]);
  assert.equal(refused?.error?.operationId, "session.show");
  assert.equal(refused?.error?.commandId, undefined);
  assert.deepEqual(Object.keys(unknown?.receipts ?? {}), ["create"]);
  assert.equal(unknown?.error?.operationId, "session.start");
  assert.equal(unknown?.error?.commandId, "command_9");
});

void test("a Session that fails to start is refused with its state, and a task-less item settles once started", async () => {
  const node = makeNode();
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    {
      session: {},
      split: "lines",
      text: "doomed",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  node.failing.add("session_1");
  const [refused] = await createSessions(node.client, plan, { newId });
  assert.equal(refused?.stage, "refused");
  assert.deepEqual(refused?.error, {
    _tag: "MaiaError",
    code: "session_failed",
    failure: {
      code: "worker_start_failed",
      message: "The Codex CLI would not start.",
    },
    kind: "refused",
    operationId: "session.show",
    retryable: false,
  });
  assert.equal(node.turns.length, 0);

  const empty = await planSessionCreation(
    node.client,
    { session: {}, split: "whole", text: "", workspaceId: "workspace_main" },
    { newId },
  );
  const [started] = await createSessions(node.client, empty, { newId });
  assert.equal(started?.stage, "started");
  const again = await createSessions(node.client, empty, {
    newId,
    previous: started === undefined ? [] : [started],
  });
  assert.deepEqual(again, [started]);
});

void test("awaitSessionRunning resolves to the running Session, or to the last state at the deadline", async () => {
  const node = makeNode();
  const newId = ids();
  const created = await node.client.createSession(
    {
      commandId: "command_a",
      expectedRevision: "0",
      workspaceId: "workspace_main",
    },
    { messageId: "request_a" },
  );
  await node.client.startSession(
    {
      commandId: "command_b",
      expectedRevision: created.session.revision,
      sessionId: created.session.id,
    },
    { messageId: "request_b" },
  );
  const running = await awaitSessionRunning(node.client, created.session.id, {
    deadlineMilliseconds: 10_000,
    newId,
  });
  assert.equal(running.state, "running");

  const parked = {
    method: "session.show" as const,
    session: { ...created.session, state: "starting" as const },
  };
  const last = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        awaitSessionRunningWith(
          { showSession: () => Effect.succeed(parked) },
          parked.session.id,
          {
            deadlineMilliseconds: 5000,
            nextId: (prefix) => Effect.sync(() => newId(prefix)),
          },
        ),
      );
      yield* TestClock.adjust("6 seconds");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(last.state, "starting");
});

const SHOWN: Session = sessionShowResultSchema.parse({
  method: "session.show",
  session: {
    createdAt: at,
    id: "session_shown",
    projectId: "project_alpha",
    revision: "2",
    schemaVersion: 4,
    state: "running",
    updatedAt: at,
    workspaceId: "workspace_main",
    workspaceRevision: "1",
  },
}).session;

/**
 * Runs `awaitSessionRunningWith` over a `session.show` that answers each call
 * with the next of `answers` (the last one repeats) and advances the test
 * clock by `elapse`. It returns the exit and each request's message ID.
 */
const showScripted = (
  answers: readonly (MaiaClientError | Session)[],
  elapse: Duration.Input,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sent = yield* Ref.make<readonly string[]>([]);
      const minted = yield* Ref.make(0);
      const fiber = yield* Effect.forkChild(
        awaitSessionRunningWith(
          {
            showSession: (_parameters, { messageId }) =>
              Ref.modify(sent, (previous) => [
                answers[Math.min(previous.length, answers.length - 1)] ?? SHOWN,
                [...previous, messageId],
              ]).pipe(
                Effect.flatMap((answer) =>
                  answer instanceof MaiaClientError
                    ? Effect.fail(answer)
                    : Effect.succeed({
                        method: "session.show" as const,
                        session: answer,
                      }),
                ),
              ),
          },
          SHOWN.id,
          {
            deadlineMilliseconds: 5000,
            nextId: (prefix) =>
              Ref.updateAndGet(minted, (count) => count + 1).pipe(
                Effect.map((count) => `${prefix}_${String(count)}`),
              ),
          },
        ),
      );
      yield* TestClock.adjust(elapse);
      const exit = yield* Fiber.await(fiber);
      return { exit, sent: yield* Ref.get(sent) };
    }).pipe(Effect.provide(TestClock.layer())),
  );

const unreachable = () =>
  new MaiaClientError("transport_failure", "The Node did not answer.");

void test("awaitSessionRunning asks again while the Node is offline, each time with a fresh message ID", async () => {
  const { exit, sent } = await showScripted(
    [unreachable(), unreachable(), SHOWN],
    "1 second",
  );
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.state, "running");
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent).size, 3);
});

void test("awaitSessionRunning keeps asking while a Session recovers, and ends once the Node stops retrying", async () => {
  const recovering: Session = { ...SHOWN, state: "recovering" };
  const exhausted: Session = {
    ...recovering,
    recovery: { code: "recovery_exhausted", message: "No try is left." },
  };
  const { exit, sent } = await showScripted(
    [recovering, recovering, exhausted],
    "10 seconds",
  );
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.recovery, exhausted.recovery);
  assert.equal(sent.length, 3);
});

void test("awaitSessionRunning stops at the first refusal the Node answers with", async () => {
  const missing = new MaiaClientError("remote_error", "No such Session.", {
    remoteError: {
      code: "resource_not_found",
      message: "No such Session.",
      retryable: false,
    },
  });
  const { exit, sent } = await showScripted([missing], "10 seconds");
  assert.ok(Exit.isFailure(exit));
  assert.equal(Cause.squash(exit.cause), missing);
  assert.equal(sent.length, 1);
});

void test("awaitSessionRunning fails at the deadline when the Node never answered once", async () => {
  const { exit, sent } = await showScripted([unreachable()], "6 seconds");
  assert.ok(Exit.isFailure(exit));
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "deadline_exceeded");
  assert.equal(
    error.message,
    "The Session did not answer before the deadline.",
  );
  assert.ok(sent.length > 1);
});

void test("a previous outcome from another plan sends nothing and is refused as a mismatch", async () => {
  const node = makeNode();
  const newId = ids();
  const input = {
    session: {},
    split: "lines" as const,
    text: "one",
    workspaceId: "workspace_main",
  };
  const first = await planSessionCreation(node.client, input, { newId });
  const ran = await createSessions(node.client, first, { newId });
  const second = await planSessionCreation(node.client, input, { newId });
  const before = node.calls.length;
  const [replayed] = await createSessions(node.client, second, {
    newId,
    previous: ran,
  });
  assert.equal(node.calls.length, before);
  assert.equal(replayed?.stage, "refused");
  assert.equal(replayed?.error?.code, "previous_mismatch");
  assert.deepEqual(replayed?.receipts, {});
  assert.equal(replayed?.error?.commandId, undefined);
  assert.equal(node.turns.length, 1);
});

void test("a turn whose answer was lost replays as sent even after its Session stopped", async () => {
  const faults = new Map<string, "after">();
  const node = makeNode((call) => {
    const key = `${call.method}:${call.commandId ?? ""}`;
    const fault = faults.get(key);
    faults.delete(key);
    return fault;
  });
  const newId = ids();
  const plan = await planSessionCreation(
    node.client,
    { session: {}, split: "lines", text: "one", workspaceId: "workspace_main" },
    { newId },
  );
  const [item] = plan.items;
  if (item === undefined) throw new Error("One item.");
  faults.set(`turn.send:${item.commands.send}`, "after");
  const lost = await createSessions(node.client, plan, { newId });
  assert.equal(lost[0]?.stage, "unknown");
  node.failing.add("session_1");
  const before = node.calls.length;
  const retried = await createSessions(node.client, plan, {
    newId,
    previous: lost,
  });
  assert.equal(retried[0]?.stage, "sent");
  assert.equal(retried[0]?.turnId, "turn_1");
  assert.equal(node.turns.length, 1);
  assert.deepEqual(
    node.calls.slice(before).filter((call) => call.startsWith("session.show")),
    [],
  );
});

void test("until created stops once the Session exists; a later run of the plan starts it and sends the task once", async () => {
  const node = makeNode();
  const newId = ids();
  const nextId = (prefix: "command" | "request") =>
    Effect.sync(() => newId(prefix));
  const plan = await planSessionCreation(
    node.client,
    {
      session: {},
      split: "whole",
      text: "Review the build.",
      workspaceId: "workspace_main",
    },
    { newId },
  );
  const client = fromPromiseClient(node.client);
  const [created] = await Effect.runPromise(
    createSessionsWith(client, plan, { nextId, until: "created" }),
  );
  assert.equal(created?.stage, "created");
  assert.equal(created?.sessionId, "session_1");
  assert.deepEqual(
    node.calls.filter((call) => /^(?:session\.start|turn\.send)/u.test(call)),
    [],
  );
  const [sent] = await Effect.runPromise(
    createSessionsWith(client, plan, { nextId }),
  );
  assert.equal(sent?.stage, "sent");
  assert.equal(sent?.sessionId, created?.sessionId);
  assert.equal(node.turns.length, 1);
  assert.equal(
    node.calls.filter((call) => call.startsWith("session.create")).length,
    2,
    "the second run replays the create by its command ID",
  );
  assert.equal(
    new Set(node.calls.filter((call) => call.startsWith("session.create")))
      .size,
    1,
  );
});

/** A deterministic SecureRandom service: every random byte is 171. */
const fixedCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(171));

void test("the public Effect entry passes until created on: the Node sees a create and no start and no turn", async () => {
  const methods: string[] = [];
  const created = {
    createdAt: at,
    id: "session_1",
    projectId: "project_alpha",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: at,
    workspaceId: "workspace_main",
    workspaceRevision: "1",
  };
  const transport: MaiaTransport = {
    request: (envelope) => {
      const { method } = envelope.payload as { readonly method: string };
      methods.push(method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_created",
        payload:
          method === "session.create"
            ? {
                ok: true,
                result: {
                  delivery: "new",
                  method,
                  receipt: receipt("command_1", method, created.id),
                  session: created,
                },
              }
            : {
                error: {
                  code: "resource_not_found",
                  message: "Nothing to start.",
                  retryable: false,
                },
                ok: false,
              },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  };
  const [outcome] = await Effect.runPromise(
    createSessionsEffect(
      createLocalNodeEffectClient(transport),
      {
        items: [
          {
            commands: {
              create: "command_1",
              send: "command_2",
              start: "command_3",
            },
            index: 0,
            line: 1,
            task: "Review the build.",
          },
        ],
        refusals: [],
        session: {},
        workspaceId: "workspace_main",
      },
      { until: "created" },
    ).pipe(Effect.provideService(SecureRandom.SecureRandom, fixedCrypto)),
  );
  assert.equal(outcome?.stage, "created");
  assert.equal(outcome?.sessionId, created.id);
  assert.deepEqual(methods, ["session.create"]);
});

void test("a create the protocol refuses sends nothing and names the rule it broke", async () => {
  const methods: string[] = [];
  const transport: MaiaTransport = {
    request: (envelope) => {
      methods.push(envelope.messageId);
      return Promise.reject(new Error("must not be called"));
    },
  };
  const [outcome] = await Effect.runPromise(
    createSessionsEffect(createLocalNodeEffectClient(transport), {
      items: [
        {
          commands: {
            create: "command_1",
            send: "command_2",
            start: "command_3",
          },
          index: 0,
          line: 1,
          task: "Run the Project.",
        },
      ],
      refusals: [],
      session: {
        cwd: "/work/repo",
        executor: "claude-code",
        hostAuthority: true,
        role: "orchestrator",
      },
      workspaceId: "workspace_main",
    }).pipe(Effect.provideService(SecureRandom.SecureRandom, fixedCrypto)),
  );
  assert.deepEqual(methods, []);
  assert.equal(outcome?.stage, "refused");
  assert.equal(outcome?.error?.code, "invalid_request");
  assert.match(
    outcome?.error?.message ?? "",
    /^The Maia request failed runtime validation: Expected host authority .* in the worker role or as an orchestrator with an owner label;/u,
  );
});
