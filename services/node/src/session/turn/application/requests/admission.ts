import type { Session } from "@maiaos/protocol";
import { GOAL_BUDGET_EXHAUSTED_ERROR_CODE } from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import { requirePrompterForHostSession } from "../../../host-authority/index.js";
import {
  turnSendRequestDigest,
  turnSendResultFromCommand,
} from "../../storage/index.js";

import {
  type CheckedSendRequest,
  requireAttachmentSupport,
  selectTurnRuntime,
  type Sender,
  type TurnRequest,
  type TurnRequestDatabase,
  type TurnRequestServices,
  wakeQueuedTurn,
} from "./runtime/index.js";

export const decodePersistedTurnSend = Effect.fn("Turn.decodePersistedSend")(
  (
    commandId: string,
    persisted: Parameters<typeof turnSendResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted turn-send result is invalid.",
        ),
      try: () => turnSendResultFromCommand(commandId, persisted),
    }),
);

/** The turn a `turn.send` already queued under its command ID for this input, as a retry reconciles with it; none before. */
export const findPersistedTurnSend = Effect.fn("Turn.findPersistedSend")(
  function* (
    database: TurnRequestDatabase,
    request: Extract<TurnRequest, { readonly method: "turn.send" }>,
    actorId: string,
  ) {
    const existing = yield* database.findCommand({
      actorId,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest: turnSendRequestDigest(request.parameters),
    });
    if (existing === undefined) return;
    return yield* decodePersistedTurnSend(
      request.parameters.commandId,
      existing,
    );
  },
);

const persistOrReplayTurn = Effect.fn("Turn.persistOrReplay")(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
  sender: Sender,
) {
  const existing = yield* findPersistedTurnSend(
    database,
    request,
    sender.actorId,
  );
  if (existing !== undefined) return existing;
  return yield* database.sendTurn({
    ...sender,
    parameters: request.parameters,
    requestDigest: turnSendRequestDigest(request.parameters),
  });
});

/** The Session states a stop ends; a stopped or archived Session has nothing to end. */
const STOPPABLE_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "recovering",
  "running",
  "starting",
]);

/**
 * Stops a Session whose goal spent its budget, as a person's stop would: the
 * durable stop commits, then the runtime ends. The stop's command ID names
 * the Session revision, so a retry finds its receipt instead of a second stop.
 */
const stopForGoalBudget = Effect.fn("Turn.stopForGoalBudget")(function* (
  services: TurnRequestServices,
  session: Session,
  actorId: string,
) {
  const { launches, stopSessionByNode } = services.database;
  if (stopSessionByNode !== undefined && STOPPABLE_STATES.has(session.state))
    yield* stopSessionByNode({
      actorId,
      parameters: {
        commandId: `goal_budget_${session.id}_${session.revision}`,
        expectedRevision: session.revision,
        sessionId: session.id,
      },
    });
  const stillStopped = services.database
    .showSession(session.id)
    .pipe(Effect.map((shown) => shown.session.state === "stopped"));
  if (launches !== undefined) yield* launches.cancel(session.id, stillStopped);
  if (session.executor === undefined || services.executors === undefined)
    return;
  const runtime = yield* services.executors.runtime(session.executor.kind);
  yield* runtime.stopSession(session.id, stillStopped);
});

/**
 * Counts a new turn against the Session's goal budget (X2b). The Node refuses
 * a turn past the budget and stops the Session: the goal stands at `budget`
 * until a person or the parent clears it.
 */
export const admitGoalBudget = Effect.fn("Turn.admitGoalBudget")(function* (
  services: TurnRequestServices,
  sessionId: string,
  actorId: string,
) {
  const spend = services.database.spendGoalBudget;
  if (spend === undefined || (yield* spend(sessionId)) !== "exhausted") return;
  const { session } = yield* services.database.showSession(sessionId);
  yield* stopForGoalBudget(services, session, actorId);
  return yield* Effect.fail(
    makeNodeRuntimeError(
      GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
      "The Session's goal spent its budget, so the Node stopped the Session; clear the goal and set a new one to continue.",
    ),
  );
});

/**
 * Brings a Session that does not run back first, then selects the runtime
 * that runs the turn and checks the queue's refusals, writing no turn.
 */
const admitSend = Effect.fn("Turn.admitSend")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  { actorId, usageLimitTurnId }: Pick<Sender, "actorId" | "usageLimitTurnId">,
) {
  const { sessionId } = request.parameters;
  const resumeStopRevision =
    services.resumeForSend === undefined
      ? undefined
      : yield* services.resumeForSend(request.parameters, {
          actorId,
          requireHarness: selectTurnRuntime(services, sessionId),
          ...(usageLimitTurnId === undefined ? {} : { usageLimitTurnId }),
        });
  const runtime = yield* selectTurnRuntime(services, sessionId);
  yield* services.memoryHeadroom ?? Effect.void;
  yield* services.database.checkTurnSend?.(
    request.parameters,
    resumeStopRevision,
    usageLimitTurnId,
  ) ?? Effect.void;
  return { resumeStopRevision, runtime };
});

/**
 * Queues a turn whose text the guard checked, or replays the one its command
 * ID recorded. `interruptRunning` belongs to a `delivery: "now"` send whose
 * turn the Node then interrupts. It checks the queue's refusals before the
 * goal budget counts the turn, so a refused turn, retried or not, spends no
 * budget.
 */
export const queueCheckedTurn = Effect.fn("Turn.queueChecked")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  sender: Sender,
) {
  const { attachments, sessionId } = request.parameters;
  const { actorId, spendsGoalBudget } = sender;
  yield* requirePrompterForHostSession(services.database, sessionId, actorId);
  const replayed = yield* findPersistedTurnSend(
    services.database,
    request,
    actorId,
  );
  if (replayed !== undefined) return replayed;
  if (attachments !== undefined)
    yield* requireAttachmentSupport(services, sessionId);
  const { resumeStopRevision, runtime } = yield* admitSend(
    services,
    request,
    sender,
  );
  if (spendsGoalBudget !== false)
    yield* admitGoalBudget(services, sessionId, actorId);
  const result = yield* persistOrReplayTurn(services.database, request, {
    ...sender,
    resumeStopRevision,
  });
  yield* wakeQueuedTurn(runtime, sessionId);
  return result;
});

/**
 * Queues a turn behind the running one and the turns already waiting;
 * `session.command.*` queues a repository command's prompt through it.
 */
export const queueTurnRequest = (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): ReturnType<typeof queueCheckedTurn> =>
  queueCheckedTurn(services, request, { actorId, interruptRunning: false });

/** Queues a confirmed command line as `queueTurnRequest` does; it runs alone, so a Session that holds its source's turns keeps them for the next message. */
export const queueCommandTurn = (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): ReturnType<typeof queueCheckedTurn> =>
  queueCheckedTurn(services, request, {
    actorId,
    interruptRunning: false,
    runsCommand: true,
  });

/** Queues a command line that mirrors a person's goal change into the harness: as `queueCommandTurn`, spending none of the goal's budget. */
export const queueGoalMirrorTurn = (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): ReturnType<typeof queueCheckedTurn> =>
  queueCheckedTurn(services, request, {
    actorId,
    interruptRunning: false,
    runsCommand: true,
    spendsGoalBudget: false,
  });
