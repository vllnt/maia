import { receiptGetResultSchema } from "@maiaos/protocol";

import {
  MaiaClientError,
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
} from "../../index.js";

export const at = "2026-10-02T12:00:00.000Z";

export const workspace = (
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

export const receipt = (commandId: string, method: string, target: string) => ({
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

export const lost = () =>
  new MaiaClientError("outcome_unknown", "The answer was lost.");

/** What the Node in memory holds, and how it counts the requests in flight. */
type NodeState = {
  readonly calls: string[];
  readonly committed: Map<string, unknown>;
  readonly failing: Set<string>;
  readonly fault?: Fault;
  readonly flight: { inFlight: number; peak: number };
  readonly inputs: Map<string, string>;
  readonly reads: Map<string, number>;
  readonly sessions: Map<string, Session>;
  readonly turns: string[];
};

const refusal = (code: string, message: string, detail = message) =>
  new MaiaClientError("remote_error", message, {
    remoteError: { code, message: detail, retryable: false },
  });

/** Records a call and holds it for one turn of the queue, so calls overlap; returns its fault. */
const enter = async (
  state: NodeState,
  method: string,
  commandId: string | undefined,
) => {
  state.calls.push(`${method}:${commandId ?? ""}`);
  state.flight.inFlight += 1;
  state.flight.peak = Math.max(state.flight.peak, state.flight.inFlight);
  await Promise.resolve();
  state.flight.inFlight -= 1;
  return state.fault?.({
    ...(commandId === undefined ? {} : { commandId }),
    method,
  });
};

/** One request with the Node's command idempotency: same input replays, other input refuses. */
const onceIn =
  (state: NodeState) =>
  async <TResult>(
    method: string,
    request: undefined | { readonly commandId: string },
    commit: () => TResult,
  ): Promise<TResult> => {
    const commandId = request?.commandId;
    const injected = await enter(state, method, commandId);
    if (injected === "before") throw lost();
    const prior =
      commandId === undefined ? undefined : state.committed.get(commandId);
    const input = JSON.stringify(request);
    if (prior !== undefined && state.inputs.get(commandId ?? "") !== input)
      throw refusal(
        "storage_conflict",
        "Different input.",
        "The command identifier was already used for different input.",
      );
    if (commandId !== undefined) state.inputs.set(commandId, input);
    const result = (prior ?? commit()) as TResult;
    if (commandId !== undefined) state.committed.set(commandId, result);
    if (injected === "after") throw lost();
    return prior === undefined
      ? result
      : ({ ...(result as object), delivery: "duplicate" } as TResult);
  };

const bump = (
  state: NodeState,
  session: Session,
  next: Session["state"],
): Session => {
  const bumped = {
    ...session,
    ...(next === "failed"
      ? {
          failure: {
            code: "worker_start_failed",
            message: "The Codex CLI would not start.",
          },
        }
      : {}),
    revision: String(Number(session.revision) + 1),
    state: next,
  };
  state.sessions.set(session.id, bumped);
  return bumped;
};

const requireSession = (state: NodeState, sessionId: string): Session => {
  const session = state.sessions.get(sessionId);
  if (session === undefined) throw new Error(`No ${sessionId}.`);
  return session;
};

const createSessionIn =
  (state: NodeState): SessionCreationClient["createSession"] =>
  (parameters) =>
    onceIn(state)("session.create", parameters, () => {
      const id = `session_${String(state.sessions.size + 1)}`;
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
      state.sessions.set(id, session);
      return sessionCreateResultSchema.parse({
        delivery: "new",
        method: "session.create",
        receipt: receipt(parameters.commandId, "session.create", id),
        session,
      });
    });

/** The Node keeps a sent turn's bare record as its receipt's result. */
const getReceiptIn =
  (state: NodeState): SessionCreationClient["getReceipt"] =>
  async ({ commandId }) => {
    state.calls.push(`receipt.get:${commandId}`);
    await Promise.resolve();
    const sent = state.committed.get(commandId) as
      | undefined
      | {
          readonly method?: string;
          readonly receipt?: unknown;
          readonly turn?: unknown;
        };
    if (sent?.method !== "turn.send")
      throw refusal("resource_not_found", "No receipt.");
    return receiptGetResultSchema.parse({
      method: "receipt.get",
      receipt: sent.receipt,
      result: sent.turn,
    });
  };

const listWorkspacesIn =
  (state: NodeState): SessionCreationClient["listWorkspaces"] =>
  (parameters) =>
    onceIn(state)("workspace.list", undefined, () =>
      workspaceListResultSchema.parse({
        items: [
          workspace("workspace_starting", { state: "provisioning" }),
          workspace("workspace_branch"),
          workspace("workspace_main", { kind: "local-main", name: "main" }),
        ].filter((item) => item.projectId === parameters.projectId),
        method: "workspace.list",
      }),
    );

/** The Session a turn goes to; the Node refuses it as stale off `expectedRevision`. */
const sessionAtRevision = (
  state: NodeState,
  sessionId: string,
  expectedRevision: string,
): Session => {
  const session = requireSession(state, sessionId);
  if (session.revision !== expectedRevision)
    throw refusal("revision_conflict", "Stale.");
  return session;
};

const sendTurnIn =
  (state: NodeState): SessionCreationClient["sendTurn"] =>
  (parameters) =>
    onceIn(state)("turn.send", parameters, () => {
      const { commandId, expectedRevision, input, sessionId } = parameters;
      const session = sessionAtRevision(state, sessionId, expectedRevision);
      const turnId = `turn_${String(state.turns.length + 1)}`;
      state.turns.push(turnId);
      const next = bump(state, session, "running");
      return turnSendResultSchema.parse({
        delivery: "new",
        method: "turn.send",
        receipt: receipt(commandId, "turn.send", turnId),
        turn: {
          createdAt: at,
          id: turnId,
          input,
          revision: "1",
          schemaVersion: 1,
          sessionId: session.id,
          sessionRevision: next.revision,
          state: "queued",
          updatedAt: at,
        },
      });
    });

const showSessionIn =
  (state: NodeState): SessionCreationClient["showSession"] =>
  (parameters) =>
    onceIn(state)("session.show", undefined, () => {
      const session = requireSession(state, parameters.sessionId);
      const count = (state.reads.get(session.id) ?? 0) + 1;
      state.reads.set(session.id, count);
      const shown =
        session.state === "starting" && count >= 2
          ? bump(
              state,
              session,
              state.failing.has(session.id) ? "failed" : "running",
            )
          : session;
      return sessionShowResultSchema.parse({
        method: "session.show",
        session: shown,
      });
    });

const startSessionIn =
  (state: NodeState): SessionCreationClient["startSession"] =>
  (parameters) =>
    onceIn(state)("session.start", parameters, () => {
      const session = requireSession(state, parameters.sessionId);
      return sessionStartResultSchema.parse({
        delivery: "new",
        method: "session.start",
        receipt: receipt(parameters.commandId, "session.start", session.id),
        session: bump(state, session, "starting"),
      });
    });

/**
 * A Node in memory with the idempotency the real one has: a command ID it
 * already committed returns its first result as a duplicate when the input
 * is the same, and refuses a different input with `storage_conflict`. A
 * Session runs after two reads, or fails when its ID is in `failing`.
 */
export const makeNode = (fault?: Fault) => {
  const state: NodeState = {
    calls: [],
    committed: new Map(),
    failing: new Set(),
    ...(fault === undefined ? {} : { fault }),
    flight: { inFlight: 0, peak: 0 },
    inputs: new Map(),
    reads: new Map(),
    sessions: new Map(),
    turns: [],
  };
  const client: SessionCreationClient = {
    createSession: createSessionIn(state),
    getReceipt: getReceiptIn(state),
    listWorkspaces: listWorkspacesIn(state),
    sendTurn: sendTurnIn(state),
    showSession: showSessionIn(state),
    startSession: startSessionIn(state),
  };
  const { calls, failing, flight, turns } = state;
  return { calls, client, failing, peak: () => flight.peak, turns };
};

export const ids = () => {
  let next = 0;
  return (prefix: "command" | "request") => {
    next += 1;
    return `${prefix}_${String(next)}`;
  };
};

export const stages = (outcomes: readonly SessionCreationOutcome[]) =>
  outcomes.map((outcome) => outcome.stage);

/** A plan of one task on `node`, with the ID source its runs share. */
export const planOne = async (
  node: ReturnType<typeof makeNode>,
  text: string,
) => {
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

export const settled = (outcomes: readonly SessionCreationOutcome[]) =>
  outcomes.map(({ error, sessionId, stage, turnId }) => [
    stage,
    error?.code,
    sessionId,
    turnId,
  ]);

/** The client with `receipt.get` answered by `read` instead of the Node. */
export const readingReceipts = (
  client: SessionCreationClient,
  read: SessionCreationClient["getReceipt"],
): SessionCreationClient => ({ ...client, getReceipt: read });
