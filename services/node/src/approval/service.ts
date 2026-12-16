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
  MAX_APPROVAL_OPTION_LABEL_BYTES,
  MAX_APPROVAL_QUESTION_BYTES,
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
  approvalRequestDigest,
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
  /**
   * Runs until a worker's ask claims, or the clock expires, every request kept
   * at start. Fork it in the Node's scope after `reconcileAtStart`.
   */
  readonly expireKept: Effect.Effect<void>;
  /**
   * Answers a person gave to questions kept at start that no worker asked
   * again: each waits until the Node hands it to its Session another way.
   */
  readonly heldAnswers: Effect.Effect<readonly Approval[]>;
  readonly list: (
    parameters: ApprovalListParameters,
  ) => Effect.Effect<ApprovalListResult, NodeRuntimeError>;
  /**
   * An effect that completes once the service holds a new answer after this
   * call. Read it before `heldAnswers`, so the reader misses no answer.
   */
  readonly nextHeld: Effect.Effect<Effect.Effect<void>>;
  /**
   * Waits for, then takes, the Sessions whose kept request a person decided or
   * the clock expired since the last take: their queue, held behind the cut
   * turn while it waited, may run again.
   */
  readonly nextKeptSettled: Effect.Effect<readonly string[]>;
  /**
   * Settles what a previous Node run left open, once the start has chosen the
   * Sessions that go on. A request on a cut turn in `continuingTurnIds`, whose
   * Session the start resumed or left a message queued behind that turn, stays
   * pending for its worker's next ask, or closes `expired` if its expiry has
   * passed. The others close `cancelled`, as nobody waits on them. A turn in
   * `waitingTurnIds` the start left for the person: a decision on its request,
   * or the request's expiry, resumes it through `afterKeptSettled`.
   */
  readonly reconcileAtStart: (
    continuingTurnIds: ReadonlySet<string>,
    waitingTurnIds?: ReadonlySet<string>,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Forgets a held answer the Node handed over: no ask claims it after this. */
  readonly releaseHeld: (approvalId: string) => Effect.Effect<void>;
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
  /**
   * Runs once a person decides, or the clock expires, a request kept at start
   * on a turn the start left waiting for the person, while no worker has
   * claimed it: a stop cut that turn, so it resumes now.
   */
  readonly afterKeptSettled?: (
    approval: Approval,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly database: DatabaseSync;
  /**
   * The Project rule that decides a request, if one does: the Node records a
   * rule's allow or deny as it records a person's decision, naming the rule;
   * none holds the request for a person. A failure to read the rules leaves it to one.
   */
  readonly rules?: (
    request: WorkerApprovalAsk,
  ) => Effect.Effect<RuleVerdict | undefined, NodeRuntimeError>;
  readonly semaphore: Semaphore.Semaphore;
  /** Reads the Node's stop request; a wait that ends during a stop leaves its request pending. */
  readonly stopping?: Effect.Effect<boolean>;
  readonly ttlMilliseconds?: number;
};

/** A rule's decision: its number in the rules file, and the words that name it. */
export type RuleVerdict = {
  readonly action: "allow" | "deny";
  readonly number: number;
  readonly reason: string;
};

/** A request a previous Node left pending, with the wait that decisions reach. */
type Kept = {
  readonly approval: Approval;
  /** The start left its turn waiting for the person: settling the request resumes it. */
  readonly resumes: boolean;
  readonly waiter: Deferred.Deferred<Approval>;
};

type Context = {
  /** Answers to kept questions no worker claimed, by request id. */
  readonly held: Map<string, Approval>;
  /** Completes when the service holds the next answer; a new one then takes its place. */
  readonly heldSignal: { current: Deferred.Deferred<true> };
  readonly input: ApprovalServiceInput;
  /**
   * Requests kept at start that no worker has claimed. An entry leaves when a
   * worker claims it or at expiry; a decision before the claim waits in `waiter`.
   */
  readonly kept: Map<string, Kept>;
  /** Sessions whose kept request settled since the last take, and the signal that wakes the taker. */
  readonly settled: {
    readonly sessions: Set<string>;
    signal: Deferred.Deferred<true>;
  };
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

const deny = (reason: string, feedback?: string): WorkerApprovalOutcome => ({
  decision: "deny",
  ...(feedback === undefined ? {} : { feedback }),
  reason,
});

const outcomeOf = (approval: Approval): WorkerApprovalOutcome => {
  const { resolution, status } = approval;
  if (status === "approved")
    return { decision: "approve", forSession: resolution?.forSession === true };
  if (status === "answered" && resolution?.answer !== undefined)
    return {
      answer: resolution.answer,
      ...(resolution.answers === undefined
        ? {}
        : { answers: resolution.answers }),
      decision: "answer",
    };
  if (status === "denied" && resolution?.reason !== undefined)
    return deny(resolution.reason, resolution.reason);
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

const EXPIRED = {
  reason: "No person answered in time.",
  status: "expired",
} as const;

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
    : yield* close(context, approval.approvalId, EXPIRED);
});

/** An interrupted wait denies, with a receipt, unless the Node is stopping: a stop is no answer. */
const endInterrupted = (
  context: Context,
  approvalId: string,
  items: SessionItemSink | undefined,
) =>
  Effect.flatMap(context.input.stopping ?? Effect.succeed(false), (stopping) =>
    stopping
      ? Effect.void
      : close(context, approvalId, {
          reason: "The Session or turn ended before a person answered.",
          status: "cancelled",
        }).pipe(
          Effect.tap((closed) =>
            Effect.sync(() => {
              report(items, closed, outcomeOf(closed));
            }),
          ),
          Effect.ignore,
        ),
  );

/**
 * Takes the unexpired kept request this ask repeats unchanged: its digest, under
 * the kept request's own id and turn, is the row's. A claim leaves the entry.
 */
const claimKept = (
  context: Context,
  request: WorkerApprovalAsk,
  now: number,
): Kept | undefined => {
  const claimed = [...context.kept.values()].find(
    ({ approval }) =>
      approval.sessionId === request.sessionId &&
      Date.parse(approval.expiresAt) > now &&
      approvalRequestDigest({
        ...request,
        approvalId: approval.approvalId,
        turnId: approval.turnId,
      }) === approval.requestDigest,
  );
  if (claimed !== undefined) {
    context.kept.delete(claimed.approval.approvalId);
    context.held.delete(claimed.approval.approvalId);
  }
  return claimed;
};

/** What a hold waits on: the kept request its ask repeats, else a fresh id. */
type Held = {
  readonly approvalId: string;
  readonly kept?: Approval;
  readonly waiter: Deferred.Deferred<Approval>;
};

const register = (context: Context, request: WorkerApprovalAsk) =>
  Effect.acquireRelease(
    Effect.gen(function* (): Effect.fn.Return<Held> {
      const claimed = claimKept(
        context,
        request,
        yield* Clock.currentTimeMillis,
      );
      if (claimed !== undefined)
        return {
          approvalId: claimed.approval.approvalId,
          kept: claimed.approval,
          waiter: claimed.waiter,
        };
      const approvalId = yield* newApprovalId;
      const waiter = yield* Deferred.make<Approval>();
      context.waiters.set(approvalId, waiter);
      return { approvalId, waiter };
    }),
    ({ approvalId }) =>
      Effect.sync(() => {
        context.waiters.delete(approvalId);
      }),
  );

const openIn =
  (
    context: Context,
    { subject: _subject, ...request }: WorkerApprovalAsk,
    approvalId: string,
  ) =>
  (now: string) =>
    openApproval(
      context.input.database,
      { ...request, approvalId },
      {
        expiresAt: new Date(Date.parse(now) + context.ttl).toISOString(),
        now,
      },
    );

/** The rule that decides the request; an unreadable rules file decides nothing. */
const ruleVerdict = (context: Context, request: WorkerApprovalAsk) =>
  (context.input.rules?.(request) ?? Effect.undefined).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.approval_rules_unreadable",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", request.sessionId],
        ]),
      ).pipe(Effect.andThen(Effect.undefined)),
    ),
  );

/**
 * Opens the request for a person, unless a Project rule decides it: then
 * one write records the request and the rule's decision, with the receipt
 * a person's decision gets, and its actor names the rule.
 */
const openOrDecide = Effect.fn("Approval.openOrDecide")(function* (
  context: Context,
  request: WorkerApprovalAsk,
  approvalId: string,
) {
  const opening = openIn(context, request, approvalId);
  const verdict = yield* ruleVerdict(context, request);
  if (verdict === undefined)
    return { opened: yield* write(context, opening), ruled: undefined };
  return yield* write(context, (now) => {
    const opened = opening(now);
    const { approval } = respondToApproval(context.input.database, {
      actorId: `tool-rule:${String(verdict.number)}`,
      method: "approval.respond",
      now,
      parameters: {
        approvalId,
        commandId: `approval.rule.${approvalId}`,
        requestDigest: opened.requestDigest,
        ...(verdict.action === "allow"
          ? { decision: "approve" }
          : { decision: "deny", reason: verdict.reason }),
      },
    });
    return { opened, ruled: approval };
  });
});

/**
 * Waits on the kept request this ask repeats, else records a new one and
 * waits; once held, no interruption can skip the denial that closes it.
 */
const hold = Effect.fn("Approval.hold")(function* (
  context: Context,
  request: WorkerApprovalAsk,
  items: SessionItemSink | undefined,
): Effect.fn.Return<WorkerApprovalOutcome, NodeRuntimeError, Scope.Scope> {
  const decided = yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const held = yield* register(context, request);
      const { opened, ruled } =
        held.kept === undefined
          ? yield* openOrDecide(context, request, held.approvalId)
          : { opened: held.kept, ruled: undefined };
      report(items, opened);
      if (ruled !== undefined) return ruled;
      return yield* restore(wait(context, opened, held.waiter)).pipe(
        Effect.onInterrupt(() =>
          endInterrupted(context, held.approvalId, items),
        ),
      );
    }),
  );
  const outcome = outcomeOf(decided);
  report(items, decided, outcome);
  return outcome;
});

const HOLD_FAILED = "Maia could not hold the request for a person.";

const longerThan = (text: string | undefined, limit: number): boolean =>
  text !== undefined && utf8.encode(text).byteLength > limit;

/** Why a person could not read the request in full, so the worker can shorten it. */
const tooLong = ({ questions, summary }: WorkerApprovalAsk) => {
  if (longerThan(summary, MAX_APPROVAL_SUMMARY_BYTES))
    return "The request is too long to show a person.";
  const options = (questions ?? []).flatMap(({ options }) => options ?? []);
  if (
    options.some(({ label }) =>
      longerThan(label, MAX_APPROVAL_OPTION_LABEL_BYTES),
    )
  )
    return `An option label is too long to show a person; keep each to ${String(MAX_APPROVAL_OPTION_LABEL_BYTES)} bytes.`;
  return options.some(({ description }) =>
    longerThan(description, MAX_APPROVAL_QUESTION_BYTES),
  )
    ? `An option description is too long to show a person; keep each to ${String(MAX_APPROVAL_QUESTION_BYTES)} bytes.`
    : undefined;
};

/** A request nobody can read in full, or any failure, denies. */
const ask =
  (context: Context): WorkerApprovals["ask"] =>
  (request, items) => {
    const unshown = tooLong(request);
    return unshown === undefined
      ? Effect.scoped(hold(context, request, items)).pipe(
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
        )
      : Effect.succeed(deny(unshown));
  };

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

/**
 * Hands the decision to the worker that waits on the request, if one runs. An
 * answer to a kept question no worker claimed yet is also held, so it reaches
 * the Session even when no worker asks again.
 */
const wake = (context: Context, { approval }: ApprovalResolution) => {
  if (context.kept.has(approval.approvalId) && approval.status === "answered") {
    context.held.set(approval.approvalId, approval);
    const signal = context.heldSignal.current;
    context.heldSignal.current = Deferred.makeUnsafe<true>();
    Deferred.doneUnsafe(signal, Effect.succeed(true));
  }
  const waiter = context.waiters.get(approval.approvalId);
  return waiter === undefined
    ? Effect.void
    : Deferred.succeed(waiter, approval);
};

/** Names the Session whose kept request settled, and wakes the taker. */
const markSettled = (context: Context, sessionId: string): void => {
  context.settled.sessions.add(sessionId);
  const { signal } = context.settled;
  context.settled.signal = Deferred.makeUnsafe<true>();
  Deferred.doneUnsafe(signal, Effect.succeed(true));
};

/**
 * A person decided, or the clock expired, a kept request no worker claimed: the turn the start
 * left waiting for the person resumes, and its Session's queue may run again.
 * A failed resume leaves the Session cut for a person and fails nothing else.
 */
const settleKept = (
  context: Context,
  kept: Kept,
  approval: Approval,
): Effect.Effect<void> => {
  const after = kept.resumes ? context.input.afterKeptSettled : undefined;
  return (after === undefined ? Effect.void : after(approval)).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.approval_resume_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", approval.sessionId],
          ["turnId", approval.turnId],
        ]),
      ),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        markSettled(context, approval.sessionId);
      }),
    ),
  );
};

/**
 * A new decision on a kept request no worker claimed settles it. The decision
 * stays in the kept entry for the resumed worker's unchanged ask.
 */
const resumeKept = (
  context: Context,
  { approval, persisted }: ApprovalResolution,
): Effect.Effect<void> => {
  const kept = context.kept.get(approval.approvalId);
  return persisted.duplicate || kept === undefined
    ? Effect.void
    : settleKept(context, kept, approval);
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
    // Resume first: the kept-answer delivery then finds the resume queued and
    // leaves the answer to the resumed worker's unchanged ask.
    Effect.tap((resolution) => resumeKept(context, resolution)),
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

const RESTARTED = {
  reason: "The Node restarted before a person answered.",
  status: "cancelled",
} as const;

/** Keeps each request for its worker's next ask, with the wait that decisions reach. */
const keepAll = (
  context: Context,
  kept: readonly Approval[],
  waitingTurnIds: ReadonlySet<string>,
): void => {
  kept.forEach((approval) => {
    const waiter = Deferred.makeUnsafe<Approval>();
    context.kept.set(approval.approvalId, {
      approval,
      resumes: waitingTurnIds.has(approval.turnId),
      waiter,
    });
    context.waiters.set(approval.approvalId, waiter);
  });
};

const reconcileAtStart =
  (context: Context): ApprovalService["reconcileAtStart"] =>
  (continuingTurnIds, waitingTurnIds = new Set()) =>
    write(context, (now) =>
      pendingApprovalIds(context.input.database).flatMap((approvalId) => {
        const approval = readApproval(context.input.database, approvalId);
        const continues = continuingTurnIds.has(approval.turnId);
        if (continues && Date.parse(approval.expiresAt) > Date.parse(now))
          return [approval];
        closeApproval(context.input.database, {
          approvalId,
          now,
          ...(continues ? EXPIRED : RESTARTED),
        });
        return [];
      }),
    ).pipe(
      Effect.tap((kept) =>
        Effect.sync(() => {
          keepAll(context, kept, waitingTurnIds);
        }),
      ),
      Effect.asVoid,
    );

/**
 * Closes a kept request nobody claimed by its expiry, and forgets it and any
 * decision it holds. A held answer stays until the Node hands it over.
 */
const expireUnclaimed = Effect.fn("Approval.expireKept")(function* (
  context: Context,
  approval: Approval,
): Effect.fn.Return<void> {
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.sleep(
    Duration.millis(Math.max(0, Date.parse(approval.expiresAt) - now)),
  );
  if (context.held.has(approval.approvalId)) return;
  const kept = context.kept.get(approval.approvalId);
  if (kept === undefined) return;
  context.kept.delete(approval.approvalId);
  context.waiters.delete(approval.approvalId);
  yield* Effect.ignore(close(context, approval.approvalId, EXPIRED));
  yield* settleKept(context, kept, approval);
});

/** Takes the Sessions named since the last take, once there is one. */
const nextKeptSettled = (context: Context): Effect.Effect<readonly string[]> =>
  Effect.suspend(() =>
    context.settled.sessions.size > 0
      ? Effect.void
      : Deferred.await(context.settled.signal),
  ).pipe(
    Effect.map(() => {
      const sessions = [...context.settled.sessions];
      context.settled.sessions.clear();
      return sessions;
    }),
  );

/** The answers to kept questions no worker claimed, and their hand-over. */
const heldOperations = (
  context: Context,
): Pick<ApprovalService, "heldAnswers" | "nextHeld" | "releaseHeld"> => ({
  heldAnswers: Effect.sync(() => [...context.held.values()]),
  nextHeld: Effect.sync(() =>
    Effect.asVoid(Deferred.await(context.heldSignal.current)),
  ),
  releaseHeld: (approvalId) =>
    Effect.sync(() => {
      context.held.delete(approvalId);
      if (context.kept.delete(approvalId)) context.waiters.delete(approvalId);
    }),
});

const expireKept = (context: Context): Effect.Effect<void> =>
  Effect.suspend(() =>
    Effect.forEach(
      Array.from(context.kept.values(), ({ approval }) => approval),
      (approval) => expireUnclaimed(context, approval),
      { concurrency: "unbounded", discard: true },
    ),
  );

const makeContext = (input: ApprovalServiceInput): Context => ({
  held: new Map(),
  heldSignal: { current: Deferred.makeUnsafe<true>() },
  input,
  kept: new Map(),
  settled: { sessions: new Set(), signal: Deferred.makeUnsafe<true>() },
  ttl: input.ttlMilliseconds ?? APPROVAL_TTL_MILLISECONDS,
  waiters: new Map(),
});

/**
 * Durable approvals over the Node database plus the in-memory waits of
 * running workers. The database decides: a wait ends with whatever its row
 * records first, a person's decision, the expiry or the end of its turn. A
 * Node stop is none of them: the row stays pending for the next start.
 */
export const makeApprovalService = (
  input: ApprovalServiceInput,
): ApprovalService => {
  const context = makeContext(input);
  return {
    ask: ask(context),
    expireKept: expireKept(context),
    ...heldOperations(context),
    list: (parameters) =>
      wrapStoreRead(() => ({
        items: listApprovals(input.database, parameters),
        method: "approval.list" as const,
      })),
    nextKeptSettled: nextKeptSettled(context),
    reconcileAtStart: reconcileAtStart(context),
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
