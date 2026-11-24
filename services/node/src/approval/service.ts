import type { DatabaseSync } from "node:sqlite";

import {
  type Approval,
  APPROVAL_TTL_MILLISECONDS,
  type ApprovalListParameters,
  type ApprovalListResult,
  type ApprovalRespondParameters,
  type ApprovalRespondResult,
  approvalRespondResultSchema,
  type ApprovalShowResult,
  type CommandReceipt,
  MAX_APPROVAL_SUMMARY_BYTES,
} from "@maiaos/protocol";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  Random,
  type Scope,
  type Semaphore,
} from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import type {
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
  WorkerApprovals,
} from "../harness/conversation/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SessionItemSink } from "../session/stream/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import {
  approvalSessionId,
  closeApproval,
  listApprovals,
  openApproval,
  pendingApprovalIds,
  readApproval,
} from "./records.js";
import {
  type ApprovalAuthorization,
  type ApprovalResolution,
  type ApprovalRespondMethod,
  respondToApproval,
} from "./respond.js";

/** A decision's outcome: the resolved request and the receipt that names it. */
export type ApprovalAnswer = {
  readonly approval: Approval;
  readonly delivery: "duplicate" | "new";
  readonly receipt: CommandReceipt;
};

/** Worker requests a person answers, and the waits of the workers that raised them. */
export type ApprovalService = WorkerApprovals & {
  /** Denies every request a previous Node run left open; nobody waits on them. */
  readonly cancelAbandoned: Effect.Effect<number, NodeRuntimeError>;
  readonly list: (
    parameters: ApprovalListParameters,
  ) => Effect.Effect<ApprovalListResult, NodeRuntimeError>;
  /**
   * `respond` for a decision whose receipt carries another operation's method,
   * as an inbox item's answer does: the same checks, commit and hand-off to the
   * waiting worker.
   */
  readonly resolve: (
    actorId: string,
    parameters: ApprovalRespondParameters,
    method: ApprovalRespondMethod,
  ) => Effect.Effect<ApprovalAnswer, NodeRuntimeError>;
  /**
   * A decision: committed with a receipt, then handed to the waiting worker.
   * A person's needs no authorization; any other actor's carries the one that
   * admits it, run inside the same critical section as the commit.
   */
  readonly respond: (
    actorId: string,
    parameters: ApprovalRespondParameters,
    authorize?: ApprovalAuthorization,
  ) => Effect.Effect<ApprovalRespondResult, NodeRuntimeError>;
  /** The Session an approval belongs to, read without decoding the record. */
  readonly sessionOf: (
    approvalId: string,
  ) => Effect.Effect<string, NodeRuntimeError>;
  readonly show: (
    approvalId: string,
  ) => Effect.Effect<ApprovalShowResult, NodeRuntimeError>;
};

export type ApprovalServiceInput = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
  readonly ttlMilliseconds?: number;
};

type Context = {
  readonly input: ApprovalServiceInput;
  readonly ttl: number;
  readonly waiters: Map<string, Deferred.Deferred<Approval>>;
};

const HEX_DIGITS = "0123456789abcdef";
const utf8 = new TextEncoder();

/** `approval_<32 hex digits>` drawn from Effect's `Random`, seedable in tests. */
const newApprovalId: Effect.Effect<string> = Effect.map(
  Effect.forEach(Array.from({ length: 32 }), () =>
    Random.nextIntBetween(0, 15),
  ),
  (digits) =>
    `approval_${digits.map((digit) => HEX_DIGITS.charAt(digit)).join("")}`,
);

const write = <TValue>(
  context: Context,
  operation: (now: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  wrapStoreWrite(context.input.semaphore, Effect.void, operation);

const close = (
  context: Context,
  approvalId: string,
  closing: {
    readonly reason: string;
    readonly status: "cancelled" | "expired";
  },
) =>
  write(context, (now) =>
    closeApproval(context.input.database, { approvalId, now, ...closing }),
  );

const deny = (reason: string): WorkerApprovalOutcome => ({
  decision: "deny",
  reason,
});

const outcomeOf = (approval: Approval): WorkerApprovalOutcome => {
  const { resolution, status } = approval;
  if (status === "approved")
    return { decision: "approve", forSession: resolution?.forSession === true };
  if (status === "answered" && resolution?.answer !== undefined)
    return { answer: resolution.answer, decision: "answer" };
  if (resolution?.reason !== undefined) return deny(resolution.reason);
  return deny(
    status === "denied"
      ? "A person denied this request."
      : `The request was ${status}.`,
  );
};

/** The `approval_request` item a viewer of the Session sees, open then decided. */
const report = (
  items: SessionItemSink | undefined,
  approval: Approval,
  outcome?: WorkerApprovalOutcome,
): void => {
  const item = {
    approvalId: approval.approvalId,
    kind: "approval_request" as const,
    summary: approval.summary,
  };
  if (outcome === undefined) {
    items?.itemStarted({ item, key: approval.approvalId });
    return;
  }
  const approved = outcome.decision !== "deny";
  items?.itemCompleted({
    item: { ...item, decision: approved ? "approved" : "declined" },
    key: approval.approvalId,
    status: approved ? "completed" : "declined",
  });
};

/** Waits for whatever the row records first: a decision, else the expiry. */
const wait = Effect.fn("Approval.wait")(function* (
  context: Context,
  approval: Approval,
  waiter: Deferred.Deferred<Approval>,
) {
  const now = yield* Clock.currentTimeMillis;
  const remaining = Math.max(0, Date.parse(approval.expiresAt) - now);
  const decided = yield* Deferred.await(waiter).pipe(
    Effect.timeoutOption(Duration.millis(remaining)),
  );
  return Option.isSome(decided)
    ? decided.value
    : yield* close(context, approval.approvalId, {
        reason: "No person answered in time.",
        status: "expired",
      });
});

/** An interrupted wait (stop, turn end) denies, with a receipt. */
const cancelOnInterrupt = (
  context: Context,
  approvalId: string,
  items: SessionItemSink | undefined,
) =>
  close(context, approvalId, {
    reason: "The Session or turn ended before a person answered.",
    status: "cancelled",
  }).pipe(
    Effect.tap((closed) =>
      Effect.sync(() => {
        report(items, closed, outcomeOf(closed));
      }),
    ),
    Effect.ignore,
  );

const register = (context: Context, approvalId: string) =>
  Effect.acquireRelease(
    Effect.tap(Deferred.make<Approval>(), (waiter) =>
      Effect.sync(() => context.waiters.set(approvalId, waiter)),
    ),
    () =>
      Effect.sync(() => {
        context.waiters.delete(approvalId);
      }),
  );

const open = (
  context: Context,
  request: WorkerApprovalAsk,
  approvalId: string,
) =>
  write(context, (now) =>
    openApproval(
      context.input.database,
      { ...request, approvalId },
      {
        expiresAt: new Date(Date.parse(now) + context.ttl).toISOString(),
        now,
      },
    ),
  );

/**
 * Records the request, then waits; once recorded, no interruption can skip
 * the denial that closes it.
 */
const hold = Effect.fn("Approval.hold")(function* (
  context: Context,
  request: WorkerApprovalAsk,
  items: SessionItemSink | undefined,
): Effect.fn.Return<WorkerApprovalOutcome, NodeRuntimeError, Scope.Scope> {
  const approvalId = yield* newApprovalId;
  const waiter = yield* register(context, approvalId);
  const decided = yield* Effect.uninterruptibleMask((restore) =>
    open(context, request, approvalId).pipe(
      Effect.tap((approval) =>
        Effect.sync(() => {
          report(items, approval);
        }),
      ),
      Effect.flatMap((approval) =>
        restore(wait(context, approval, waiter)).pipe(
          Effect.onInterrupt(() =>
            cancelOnInterrupt(context, approvalId, items),
          ),
        ),
      ),
    ),
  );
  const outcome = outcomeOf(decided);
  report(items, decided, outcome);
  return outcome;
});

const HOLD_FAILED = "Maia could not hold the request for a person.";

/** A request nobody can read in full, or any failure, denies. */
const ask =
  (context: Context): WorkerApprovals["ask"] =>
  (request, items) =>
    utf8.encode(request.summary).byteLength > MAX_APPROVAL_SUMMARY_BYTES
      ? Effect.succeed(deny("The request is too long to show a person."))
      : Effect.scoped(hold(context, request, items)).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "maia.node.approval_hold_failed",
              new Map<string, unknown>([
                ["code", error.code],
                ["sessionId", request.sessionId],
              ]),
            ).pipe(
              Effect.as(
                deny(
                  error.code === "approval_pending_limit"
                    ? error.message
                    : HOLD_FAILED,
                ),
              ),
            ),
          ),
          Effect.catchDefect(() => Effect.succeed(deny(HOLD_FAILED))),
        );

const answerOf = (
  parameters: ApprovalRespondParameters,
  { approval, persisted }: ApprovalResolution,
): Effect.Effect<ApprovalAnswer, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The approval receipt is invalid.",
      ),
    try: () => ({
      approval,
      delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
      receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
    }),
  });

const respondResult = (
  parameters: ApprovalRespondParameters,
  answer: ApprovalAnswer,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError("internal_error", "The approval result is invalid."),
    try: () =>
      approvalRespondResultSchema.parse({
        ...answer,
        commandId: parameters.commandId,
        method: "approval.respond",
      }),
  });

type Resolving = {
  readonly actorId: string;
  readonly authorize?: ApprovalAuthorization;
  readonly method: ApprovalRespondMethod;
  readonly parameters: ApprovalRespondParameters;
};

/** Hands the decision to the worker that waits on the request, if one runs. */
const wake = (context: Context, { approval }: ApprovalResolution) => {
  const waiter = context.waiters.get(approval.approvalId);
  return waiter === undefined
    ? Effect.void
    : Deferred.succeed(waiter, approval);
};

const resolve = (
  context: Context,
  { authorize, parameters, ...answering }: Resolving,
): Effect.Effect<ApprovalAnswer, NodeRuntimeError> => {
  const unreadable: string[] = [];
  return write(context, (now) =>
    respondToApproval(context.input.database, {
      ...answering,
      ...(authorize === undefined ? {} : { authorize }),
      now,
      parameters,
      unreadable: (error) => unreadable.push(error.message),
    }),
  ).pipe(
    Effect.ensuring(
      Effect.suspend(() =>
        Effect.forEach(unreadable, (message) =>
          Effect.logWarning(
            `A coordinator's answer to ${parameters.approvalId} met an unreadable record: ${message}`,
          ),
        ),
      ),
    ),
    Effect.tap((resolution) => wake(context, resolution)),
    Effect.flatMap((resolution) => answerOf(parameters, resolution)),
  );
};

const respond =
  (context: Context): ApprovalService["respond"] =>
  (actorId, parameters, authorize) =>
    Effect.flatMap(
      resolve(context, {
        actorId,
        ...(authorize === undefined ? {} : { authorize }),
        method: "approval.respond",
        parameters,
      }),
      (answer) => respondResult(parameters, answer),
    );

const resolver =
  (context: Context): ApprovalService["resolve"] =>
  (actorId, parameters, method) =>
    resolve(context, { actorId, method, parameters });

const cancelAbandoned = (context: Context) =>
  write(
    context,
    (now) =>
      pendingApprovalIds(context.input.database).map((approvalId) =>
        closeApproval(context.input.database, {
          approvalId,
          now,
          reason: "The Node restarted before a person answered.",
          status: "cancelled",
        }),
      ).length,
  );

/**
 * Durable approvals over the Node database plus the in-memory waits of
 * running workers. The database decides: a wait ends with whatever its row
 * records first, a person's decision, the expiry or a stop.
 */
export const makeApprovalService = (
  input: ApprovalServiceInput,
): ApprovalService => {
  const context: Context = {
    input,
    ttl: input.ttlMilliseconds ?? APPROVAL_TTL_MILLISECONDS,
    waiters: new Map(),
  };
  return {
    ask: ask(context),
    cancelAbandoned: cancelAbandoned(context),
    list: (parameters) =>
      wrapStoreRead(() => ({
        items: listApprovals(input.database, parameters),
        method: "approval.list" as const,
      })),
    resolve: resolver(context),
    respond: respond(context),
    sessionOf: (approvalId) =>
      wrapStoreRead(() => approvalSessionId(input.database, approvalId)),
    show: (approvalId) =>
      wrapStoreRead(() => ({
        approval: readApproval(input.database, approvalId),
        method: "approval.show" as const,
      })),
  };
};
