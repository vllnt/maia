import { Effect, Layer } from "effect";

import {
  Connection,
  makeConnection,
  type Retriable,
} from "../../../connection";
import {
  failedWith,
  fakePage,
  listed,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../../testing/fake-page";

const AT = "2026-11-23T08:00:00.000Z";

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;
const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));
const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

const receipt = (commandId: unknown, method: string, target: string) => ({
  actorId: "actor_panel",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId: `receipt_${String(commandId)}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: method.startsWith("turn") ? "turn" : "session" },
  updatedAt: AT,
});

const turn = (id: string, sessionId: unknown, state: string) => ({
  createdAt: AT,
  id,
  input: { text: "x", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId,
  sessionRevision: "4",
  state,
  updatedAt: AT,
});

const BUSY = { code: "rate_limited", message: "The Node is busy." };

/** The Node's words when a steer reaches a turn that no longer runs. */
export const TURN_ENDED = {
  code: "storage_conflict",
  message:
    "The turn is completed, not running: send a turn to the Session instead of steering.",
};

type Answer = (sent: Sent) => Response;

type Refusal = {
  readonly error: typeof BUSY;
  readonly left: number;
  readonly nextRevision?: string;
};

/**
 * What the Node holds between two requests. An answer reads it at the moment
 * of the request, so `endTurn` and a refusal change the next answer.
 */
type NodeState = {
  readonly created: Map<string, string>;
  readonly refusals: Map<string, Refusal>;
  revision: string;
  running: boolean;
  readonly stopped: boolean;
};

/** `session.create` is idempotent by command id, as the real one is. */
const answerCreate =
  (state: NodeState): Answer =>
  (sent) => {
    const commandId = String(parametersOf(sent).commandId);
    const known = state.created.get(commandId);
    const id = known ?? `session_${String(state.created.size + 1)}`;
    state.created.set(commandId, id);
    return succeeded(sent, {
      delivery: known === undefined ? "new" : "duplicate",
      method: "session.create",
      receipt: receipt(commandId, "session.create", id),
      session: sessionRecord(id, {
        state: "idle",
        workspaceId: "workspace_main",
      }),
    });
  };

const answerShow =
  (state: NodeState): Answer =>
  (sent) =>
    succeeded(sent, {
      method: "session.show",
      session: sessionRecord(String(parametersOf(sent).sessionId), {
        revision: state.revision,
        state: state.stopped ? "stopped" : "running",
        workspaceId: "workspace_main",
      }),
    });

const answerStart: Answer = (sent) => {
  const { commandId, sessionId } = parametersOf(sent);
  return succeeded(sent, {
    delivery: "new",
    method: "session.start",
    receipt: receipt(commandId, "session.start", String(sessionId)),
    session: sessionRecord(String(sessionId), {
      state: "starting",
      workspaceId: "workspace_main",
    }),
  });
};

const answerCancel: Answer = (sent) => {
  const { commandId, turnId } = parametersOf(sent);
  return succeeded(sent, {
    delivery: "new",
    method: "turn.cancel",
    outcome: "already_dispatched",
    receipt: receipt(commandId, "turn.cancel", String(turnId)),
    turn: turn(String(turnId), "session_one", "running"),
  });
};

const answerQueueEdit: Answer = (sent) => {
  const { commandId, input, turnId } = parametersOf(sent);
  return turnId === "turn_gone"
    ? failedWith(sent, {
        code: "turn_not_queued",
        message:
          "The turn is running, not queued: its text can no longer change.",
      })
    : succeeded(sent, {
        delivery: "new",
        method: "turn.queue.edit",
        receipt: receipt(commandId, "turn.queue.edit", String(turnId)),
        turn: { ...turn(String(turnId), "session_one", "queued"), input },
      });
};

const answerQueueList =
  (state: NodeState): Answer =>
  (sent) =>
    succeeded(sent, {
      ...(state.running
        ? { activeTurn: { id: "turn_live", revision: "2", state: "running" } }
        : {}),
      method: "turn.queue.list",
      queue: [],
      sessionId: parametersOf(sent).sessionId,
    });

const answerQueuePromote: Answer = (sent) => {
  const { commandId, turnId } = parametersOf(sent);
  if (turnId === "turn_cancelled")
    return failedWith(sent, {
      code: "turn_not_queued",
      message: "The turn ended failed: it is no longer queued.",
    });
  return succeeded(sent, {
    delivery: "new",
    method: "turn.queue.promote",
    outcome: turnId === "turn_gone" ? "already_dispatched" : "promoted",
    receipt: receipt(commandId, "turn.queue.promote", String(turnId)),
    turn: turn(String(turnId), "session_one", "queued"),
  });
};

const answerSend =
  (state: NodeState): Answer =>
  (sent) => {
    const { commandId, sessionId } = parametersOf(sent);
    return succeeded(sent, {
      delivery: "new",
      method: "turn.send",
      receipt: receipt(commandId, "turn.send", "turn_one"),
      turn: turn("turn_one", sessionId, state.running ? "queued" : "running"),
    });
  };

const answerTurnShow: Answer = (sent) =>
  succeeded(sent, {
    method: "turn.show",
    turn: {
      ...turn(String(parametersOf(sent).turnId), "session_one", "queued"),
      input: { text: "A long message, whole.", type: "text" },
    },
  });

const answerSteerConfirm =
  (state: NodeState): Answer =>
  (sent) => {
    if (!state.running) return failedWith(sent, TURN_ENDED);
    const { commandId, turnId } = parametersOf(sent);
    return succeeded(sent, {
      delivery: "new",
      method: "turn.steer.confirm",
      path: "native",
      receipt: receipt(commandId, "turn.steer.confirm", String(turnId)),
      source: turn(String(turnId), "session_one", "running"),
      turn: turn(String(turnId), "session_one", "running"),
    });
  };

const answerSteerPreview =
  (state: NodeState): Answer =>
  (sent) => {
    if (!state.running) return failedWith(sent, TURN_ENDED);
    const { commandId, expectedRevision, input, turnId } = parametersOf(sent);
    return succeeded(sent, {
      commandId,
      expectedRevision,
      input,
      inputDigest: "a".repeat(64),
      method: "turn.steer.preview",
      path: "native",
      proof: "b".repeat(43),
      turnId,
      validUntil: "2026-11-23T08:05:00.000Z",
    });
  };

const answerWorkspaces: Answer = (sent) =>
  listed(sent, "workspace.list", [
    {
      createdAt: AT,
      id: "workspace_main",
      kind: "local-main",
      name: "main",
      projectId: "project_one",
      revision: "1",
      schemaVersion: 1,
      state: "ready",
      updatedAt: AT,
    },
  ]);

/** Each method the Node answers, with the answer it gives. */
const answersOf = (state: NodeState): Record<string, Answer> => ({
  ["session.create"]: answerCreate(state),
  ["session.show"]: answerShow(state),
  ["session.start"]: answerStart,
  ["turn.cancel"]: answerCancel,
  ["turn.queue.edit"]: answerQueueEdit,
  ["turn.queue.list"]: answerQueueList(state),
  ["turn.queue.promote"]: answerQueuePromote,
  ["turn.send"]: answerSend(state),
  ["turn.show"]: answerTurnShow,
  ["turn.steer.confirm"]: answerSteerConfirm(state),
  ["turn.steer.preview"]: answerSteerPreview(state),
  ["workspace.list"]: answerWorkspaces,
});

/** The page's fetch: a queued refusal comes first, then the method's answer. */
const pageOf = (state: NodeState) => {
  const answers = answersOf(state);
  return fakePage((sent) => {
    const method = methodOf(sent);
    const refusal = state.refusals.get(method);
    if (refusal !== undefined && refusal.left > 0) {
      state.refusals.set(method, { ...refusal, left: refusal.left - 1 });
      state.revision = refusal.nextRevision ?? state.revision;
      return failedWith(sent, refusal.error, 409);
    }
    const answer = answers[method];
    return answer === undefined
      ? failedWith(sent, { code: "unknown", message: `No ${method}.` }, 404)
      : answer(sent);
  });
};

const refuserOf =
  (state: NodeState) =>
  (
    method: string,
    {
      error = BUSY,
      nextRevision,
      times = 1,
    }: { error?: typeof BUSY; nextRevision?: string; times?: number } = {},
  ) => {
    state.refusals.set(method, { error, left: times, nextRevision });
  };

/**
 * A Node in memory: it answers each method from `answersOf`, refuses a method
 * once per entry queued with `refuse`, refuses a steer once `endTurn` ended
 * the running turn, and keeps `session.create` idempotent by command id, as
 * the real one does.
 */
export const makeNode = (
  options: {
    readonly revision?: string;
    readonly running?: boolean;
    readonly stopped?: boolean;
  } = {},
) => {
  const state: NodeState = {
    created: new Map(),
    refusals: new Map(),
    revision: options.revision ?? "9",
    running: options.running === true,
    stopped: options.stopped === true,
  };
  const page = pageOf(state);
  return {
    created: state.created,
    endTurn: () => {
      state.running = false;
    },
    methods: () => page.sent.map(methodOf),
    page,
    refuse: refuserOf(state),
    sent: (method: string) =>
      page.sent.filter((sent) => methodOf(sent) === method).map(parametersOf),
  };
};

export const runOn = <TValue, TFailure>(
  node: ReturnType<typeof makeNode>,
  program: Effect.Effect<TValue, TFailure, Connection>,
) =>
  Effect.runPromise(
    Effect.result(program).pipe(
      Effect.provide(
        Layer.succeed(Connection, makeConnection(node.page.platform)),
      ),
    ),
  );

/** The failure of a run that must fail, with its Retry. */
export const failureOf = async <TValue>(
  node: ReturnType<typeof makeNode>,
  program: Effect.Effect<TValue, Retriable<TValue>, Connection>,
) => {
  const result = await runOn(node, program);
  if (result._tag !== "Failure") throw new Error("The run did not fail.");
  return result.failure;
};
