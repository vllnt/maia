import type {
  Approval,
  ApprovalRespondParameters,
  Session,
  SessionDiffResult,
  TurnInterruptParameters,
  TurnSendParameters,
} from "@maiaos/sdk";
import {
  Clock,
  Effect,
  Fiber,
  Option,
  Queue,
  Ref,
  Result,
  Semaphore,
  type Stream,
  SubscriptionRef,
} from "effect";

import {
  type CockpitClient,
  type CockpitError,
  type CockpitErrorReason,
  confirmMutation,
  mutate,
  PLATFORM_DENIED,
  read,
} from "../cockpit/index.js";
import { nextCompactId } from "../id-generator/index.js";

import {
  followLive,
  initialLiveState,
  type LiveState,
  type SessionAttach,
} from "./live.js";
import type { TimelineLoad, TimelineSource, TimelineTurn } from "./timeline.js";

/** What the last composer action left behind, for an honest status line. */
export type SessionViewNotice =
  | {
      readonly action: "approve" | "deny" | "interrupt" | "send";
      readonly kind: "accepted";
    }
  | {
      readonly action: "approve" | "deny" | "interrupt" | "send" | "wait";
      readonly code?: string;
      readonly kind: "failed";
      readonly reason: CockpitErrorReason;
    }
  /** An approval the Node already settled, or settled other than asked. */
  | { readonly kind: "approval-settled"; readonly status: Approval["status"] }
  | { readonly kind: "settled" }
  | { readonly kind: "still-running" };

/**
 * The focused Session. The draft lives in this view's memory and is
 * never written to disk, the Node or another Session. A send whose outcome
 * is unknown keeps its exact request, so a retry repeats that command.
 */
export type SessionViewState = {
  readonly busy?: "approval" | "interrupt" | "load" | "send";
  /** The account's name, read once; the summary falls back to its ID. */
  readonly connectionName?: string;
  /** What a coding Session changed against its base (`session.diff --stat`). */
  readonly diff?: SessionDiffResult;
  readonly diffError?: CockpitErrorReason;
  readonly draft: string;
  readonly error?: CockpitErrorReason;
  /** The live item stream, when this client has an attach transport. */
  readonly live?: LiveState;
  readonly notice?: SessionViewNotice;
  /** When the view last heard from the Node, in epoch milliseconds. */
  readonly observedAt?: number;
  /** An interrupt prepared for confirmation, bound to one turn revision. */
  readonly pendingInterrupt?: TurnInterruptParameters;
  /** The oldest cursor the Node still holds, when it pruned earlier history. */
  readonly prunedBefore?: string;
  readonly session?: Session;
  readonly source: TimelineSource["kind"];
  readonly turns: readonly TimelineTurn[];
  /** An answer whose outcome is unknown; answering again repeats the same command. */
  readonly uncertainApproval?: ApprovalRespondParameters;
  readonly uncertainSend?: TurnSendParameters;
  /** Whether a wait is long-polling the open turns. */
  readonly waiting?: boolean;
};

export type SessionView = {
  readonly cancelInterrupt: Effect.Effect<void>;
  readonly changes: Stream.Stream<SessionViewState>;
  readonly current: Effect.Effect<SessionViewState>;
  /**
   * Follows the live item stream until interrupted, waiting for a refresh
   * after it ends; it returns at once when the view has no attach transport.
   */
  readonly follow: Effect.Effect<void>;
  /** Runs the prepared interrupt, the exact request a person confirmed. */
  readonly interrupt: Effect.Effect<void>;
  /** Prepares the interrupt of the newest open turn, if there is one. */
  readonly prepareInterrupt: Effect.Effect<void>;
  /** Rereads the Session; an ended live stream attaches again. */
  readonly refresh: Effect.Effect<void>;
  /**
   * Approves or denies one pending approval: it reads the request a person
   * answers, then responds bound to its digest. The native sheet confirms.
   */
  readonly respondApproval: (
    approvalId: string,
    decision: "approve" | "deny",
  ) => Effect.Effect<void>;
  readonly send: Effect.Effect<void>;
  readonly setDraft: (text: string) => Effect.Effect<void>;
  /** Long-polls the open turns; `rounds` bounds the total wait. */
  readonly wait: (rounds?: number) => Effect.Effect<void>;
};

const OPEN_STATES = new Set(["dispatching", "queued", "running"]);
/** One `turn.wait` holds at most 4 s and 16 turns (protocol policy). */
const WAIT_MILLISECONDS = 4000;
const WAIT_TURNS = 16;

type Ref = SubscriptionRef.SubscriptionRef<SessionViewState>;
type Context = {
  readonly attach?: SessionAttach;
  readonly client: CockpitClient;
  readonly gate: Semaphore.Semaphore;
  readonly ref: Ref;
  /** Turn-change rereads: one at a time, and one more when asked meanwhile. */
  readonly rereads: Ref.Ref<"dirty" | "idle" | "running">;
  /** Asks an ended live stream to attach again; it keeps one ask at most. */
  readonly restarts: Queue.Queue<true>;
  readonly sessionId: string;
  readonly timeline: TimelineSource;
  readonly waiting: Ref.Ref<Option.Option<Fiber.Fiber<void>>>;
};

const failed = (
  action: "approve" | "deny" | "interrupt" | "send" | "wait",
  error: CockpitError,
): SessionViewNotice => ({
  action,
  ...(error.code === undefined ? {} : { code: error.code }),
  kind: "failed",
  reason: error.reason,
});

const openTurns = (state: SessionViewState) =>
  state.turns.filter((turn) => OPEN_STATES.has(turn.state));

const observed = (context: Context) =>
  Effect.flatMap(Clock.currentTimeMillis, (observedAt) =>
    SubscriptionRef.update(context.ref, (state) => ({ ...state, observedAt })),
  );

/** One page of accounts names the Session's own; a miss keeps the ID. */
const readConnectionName = (context: Context, session: Session) =>
  Effect.gen(function* () {
    const connectionId = session.executor?.connectionId;
    const state = yield* SubscriptionRef.get(context.ref);
    if (connectionId === undefined || state.connectionName !== undefined)
      return;
    const page = yield* read("connection.list", (options) =>
      context.client.listConnections({ limit: 100 }, options),
    );
    const name = page.items.find(
      (connection) => connection.connectionId === connectionId,
    )?.name;
    if (name !== undefined)
      yield* SubscriptionRef.update(context.ref, (current) => ({
        ...current,
        connectionName: name,
      }));
  }).pipe(Effect.ignore);

/** The changed files of a coding Session; a reading Session has no worktree. */
const readDiff = (context: Context, session: Session) =>
  session.worktree === undefined
    ? Effect.void
    : read("session.diff", (options) =>
        context.client.diffSession(
          { sessionId: context.sessionId, stat: true },
          options,
        ),
      ).pipe(
        Effect.match({
          onFailure: (error) => (state: SessionViewState) => ({
            ...state,
            diffError: error.reason,
          }),
          onSuccess:
            (diff) =>
            ({
              diffError: _error,
              ...state
            }: SessionViewState): SessionViewState => ({ ...state, diff }),
        }),
        Effect.flatMap((change) => SubscriptionRef.update(context.ref, change)),
      );

/** A fresh read replaces the turns and the pruned marker, and clears an error. */
const withTimeline =
  (session: Session, { prunedBefore, turns }: TimelineLoad) =>
  ({
    error: _error,
    prunedBefore: _pruned,
    ...state
  }: SessionViewState): SessionViewState => ({
    ...state,
    ...(prunedBefore === undefined ? {} : { prunedBefore }),
    session,
    turns,
  });

const refresh = (context: Context) =>
  Effect.gen(function* () {
    const shown = yield* read("session.show", (options) =>
      context.client.showSession({ sessionId: context.sessionId }, options),
    );
    const loaded = yield* context.timeline.load(context.sessionId);
    yield* SubscriptionRef.update(
      context.ref,
      withTimeline(shown.session, loaded),
    );
    yield* observed(context);
    yield* Effect.all(
      [
        readDiff(context, shown.session),
        readConnectionName(context, shown.session),
      ],
      { concurrency: 2, discard: true },
    );
  }).pipe(
    Effect.catch((error) =>
      SubscriptionRef.update(context.ref, (state) => ({
        ...state,
        error: error.reason,
      })),
    ),
  );

type RereadState = "dirty" | "idle" | "running";
const rereadAgain: readonly [boolean, RereadState] = [true, "running"];
const rereadDone: readonly [boolean, RereadState] = [false, "idle"];
const rereadLater: readonly [boolean, RereadState] = [false, "dirty"];

/** Rereads until no turn change arrived during the last read. */
const rereadWhileDirty = (context: Context): Effect.Effect<void> =>
  refresh(context).pipe(
    Effect.andThen(
      Ref.modify(context.rereads, (state) =>
        state === "dirty" ? rereadAgain : rereadDone,
      ),
    ),
    Effect.flatMap((again) =>
      again ? rereadWhileDirty(context) : Effect.void,
    ),
  );

/**
 * Asks for a reread after a turn change. A replay that changes each
 * turns causes two reads at most; the reread ends with the follow fiber.
 */
const requestReread = (context: Context) =>
  Ref.modify(context.rereads, (state) =>
    state === "idle" ? rereadAgain : rereadLater,
  ).pipe(
    Effect.flatMap((start) =>
      start ? Effect.forkChild(rereadWhileDirty(context)) : Effect.void,
    ),
    Effect.asVoid,
  );

const updateLive =
  (context: Context) => (change: (live: LiveState) => LiveState) =>
    SubscriptionRef.update(context.ref, (state) => ({
      ...state,
      live: change(state.live ?? initialLiveState),
    })).pipe(Effect.andThen(observed(context)));

/** An ended stream connects again from its cursor, as when it opened. */
const reopened = ({ failure: _failure, ...live }: LiveState): LiveState => ({
  ...live,
  status: "connecting",
});

/**
 * Folds the live stream into the view; a started or settled turn rereads
 * it. After the stream ends, a refresh attaches it again.
 */
const follow = (context: Context) =>
  context.attach === undefined
    ? Effect.void
    : followLive({
        attach: context.attach,
        onTurns: requestReread(context),
        read: SubscriptionRef.get(context.ref).pipe(
          Effect.map((state) => state.live ?? initialLiveState),
        ),
        sessionId: context.sessionId,
        update: updateLive(context),
      }).pipe(Effect.andThen(Queue.take(context.restarts)), Effect.forever);

/**
 * Asks an ended live stream to attach again. It marks the stream
 * connecting in the same update, so a second refresh asks nothing more.
 */
const restartEnded = (context: Context) =>
  SubscriptionRef.modify(context.ref, (state) =>
    state.live?.status === "ended"
      ? ([true, { ...state, live: reopened(state.live) }] as const)
      : ([false, state] as const),
  ).pipe(
    Effect.flatMap((ended) =>
      ended ? Queue.offer(context.restarts, true) : Effect.void,
    ),
    Effect.asVoid,
  );

/** Runs one action at a time and clears `busy` whatever happens. */
const exclusive = (
  context: Context,
  busy: NonNullable<SessionViewState["busy"]>,
  effect: Effect.Effect<void>,
) =>
  context.gate.withPermits(1)(
    SubscriptionRef.update(context.ref, (state) => ({ ...state, busy })).pipe(
      Effect.andThen(effect),
      Effect.ensuring(
        SubscriptionRef.update(
          context.ref,
          ({ busy: _busy, ...state }) => state,
        ),
      ),
    ),
  );

const sendRequest = (state: SessionViewState, sessionId: string) =>
  Effect.gen(function* () {
    if (state.uncertainSend !== undefined) return state.uncertainSend;
    const text = state.draft.trim();
    if (text === "" || state.session === undefined) return;
    return {
      commandId: yield* nextCompactId("command"),
      expectedRevision: state.session.revision,
      input: { text, type: "text" as const },
      sessionId,
    };
  });

type SendOutcome = Awaited<ReturnType<CockpitClient["sendTurn"]>>;

const afterSend =
  (
    request: TurnSendParameters,
    outcome: Result.Result<SendOutcome, CockpitError>,
  ) =>
  ({
    uncertainSend: _uncertain,
    ...state
  }: SessionViewState): SessionViewState =>
    Result.isSuccess(outcome)
      ? {
          ...state,
          draft: state.draft.trim() === request.input.text ? "" : state.draft,
          notice: { action: "send", kind: "accepted" },
        }
      : {
          ...state,
          notice: failed("send", outcome.failure),
          ...(outcome.failure.reason === "outcome_unknown"
            ? { uncertainSend: request }
            : {}),
        };

const send = (context: Context) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(context.ref);
    const request = yield* sendRequest(state, context.sessionId);
    if (request === undefined) return;
    const outcome = yield* Effect.result(
      mutate("turn.send", (options) =>
        context.client.sendTurn(request, options),
      ),
    );
    yield* SubscriptionRef.update(context.ref, afterSend(request, outcome));
    if (Result.isSuccess(outcome)) yield* refresh(context);
  });

/**
 * Prepares an interrupt of the newest open turn at the Session's revision,
 * the one `turn.interrupt` takes, not the turn's own. A pending request
 * survives an unknown outcome, so the retry repeats its command.
 */
const prepareInterrupt = (context: Context) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(context.ref);
    if (state.pendingInterrupt !== undefined) return;
    const running = openTurns(state).at(-1);
    if (running === undefined || state.session === undefined) return;
    const request = {
      commandId: yield* nextCompactId("command"),
      expectedRevision: state.session.revision,
      turnId: running.turnId,
    };
    yield* SubscriptionRef.update(context.ref, (current) => ({
      ...current,
      pendingInterrupt: request,
    }));
  });

const interrupt = (context: Context) =>
  Effect.gen(function* () {
    const request = (yield* SubscriptionRef.get(context.ref)).pendingInterrupt;
    if (request === undefined) return;
    yield* stopWaiting(context);
    const outcome = yield* Effect.result(
      mutate("turn.interrupt", (options) =>
        context.client.interruptTurn(request, options),
      ),
    );
    const unknown =
      Result.isFailure(outcome) && outcome.failure.reason === "outcome_unknown";
    yield* SubscriptionRef.update(
      context.ref,
      ({ pendingInterrupt: _pending, ...state }) => ({
        ...state,
        notice: Result.isSuccess(outcome)
          ? ({ action: "interrupt", kind: "accepted" } as const)
          : failed("interrupt", outcome.failure),
        ...(unknown ? { pendingInterrupt: request } : {}),
      }),
    );
    yield* refresh(context);
  });

/** Drops a prepared interrupt unless its outcome is unknown. */
const cancelInterrupt = (context: Context) =>
  SubscriptionRef.update(context.ref, (state) => {
    const { pendingInterrupt: _pending, ...rest } = state;
    return state.notice?.kind === "failed" &&
      state.notice.action === "interrupt" &&
      state.notice.reason === "outcome_unknown"
      ? state
      : rest;
  });

const waitOnce = (context: Context, turnIds: readonly string[]) =>
  read("turn.wait", (options) =>
    context.client.waitTurns(
      {
        mode: "any",
        turnIds: [...turnIds],
        waitMilliseconds: WAIT_MILLISECONDS,
      },
      options,
    ),
  );

const waitRounds = (context: Context, rounds: number) =>
  Effect.gen(function* () {
    const turnIds = openTurns(yield* SubscriptionRef.get(context.ref))
      .slice(-WAIT_TURNS)
      .map((turn) => turn.turnId);
    if (turnIds.length === 0) return;
    const result = yield* waitOnce(context, turnIds).pipe(
      Effect.repeat({
        times: Math.max(0, rounds - 1),
        until: (answer) => answer.satisfied,
      }),
      Effect.result,
    );
    const notice: SessionViewNotice =
      result._tag === "Failure"
        ? failed("wait", result.failure)
        : { kind: result.success.satisfied ? "settled" : "still-running" };
    yield* SubscriptionRef.update(context.ref, (state) => ({
      ...state,
      notice,
    }));
    yield* refresh(context);
  });

/** Interrupts a running wait; send and interrupt never queue behind it. */
const stopWaiting = (context: Context) =>
  Ref.getAndSet(context.waiting, Option.none()).pipe(
    Effect.flatMap((fiber) =>
      Option.isSome(fiber) ? Fiber.interrupt(fiber.value) : Effect.void,
    ),
  );

/** Long-polls in its own fiber, outside the one-action-at-a-time gate. */
const wait = (context: Context, rounds: number) =>
  Effect.gen(function* () {
    yield* stopWaiting(context);
    yield* SubscriptionRef.update(context.ref, (state) => ({
      ...state,
      waiting: true,
    }));
    const fiber = yield* Effect.forkDetach(
      waitRounds(context, rounds).pipe(
        Effect.ensuring(
          SubscriptionRef.update(
            context.ref,
            ({ waiting: _waiting, ...state }) => state,
          ),
        ),
      ),
    );
    yield* Ref.set(context.waiting, Option.some(fiber));
  });

/** What to do after reading the request: send an answer, or report it settled. */
type PreparedAnswer =
  | { readonly kind: "send"; readonly request: ApprovalRespondParameters }
  | { readonly kind: "settled"; readonly status: Approval["status"] };

/**
 * Returns the uncertain answer to repeat while the request's digest still
 * matches it. A changed request is a new decision: this drops the old
 * answer from the slot.
 */
const reuseOrDropUncertain = (
  context: Context,
  approval: Pick<Approval, "approvalId" | "requestDigest">,
  decision: "approve" | "deny",
) =>
  Effect.gen(function* () {
    const { uncertainApproval } = yield* SubscriptionRef.get(context.ref);
    if (
      uncertainApproval?.approvalId !== approval.approvalId ||
      uncertainApproval.decision !== decision
    )
      return;
    if (uncertainApproval.requestDigest === approval.requestDigest)
      return uncertainApproval;
    yield* SubscriptionRef.update(
      context.ref,
      ({ uncertainApproval: _stale, ...state }) => state,
    );
    return;
  });

/**
 * The answer to send. It reads the request first, every time: the person
 * decides on what the Node shows, and the Desktop gate forgets requests
 * it showed 32 reads ago. The uncertain answer goes again with its command
 * ID, so the Node replays its receipt or says the approval closed. Any
 * other answer needs an open request and a new command bound to the digest
 * the read returned.
 */
const prepareAnswer = (
  context: Context,
  approvalId: string,
  decision: "approve" | "deny",
): Effect.Effect<PreparedAnswer, CockpitError> =>
  Effect.gen(function* () {
    const { approval } = yield* read("approval.show", (options) =>
      context.client.showApproval({ approvalId }, options),
    );
    const repeat = yield* reuseOrDropUncertain(context, approval, decision);
    if (repeat !== undefined) return { kind: "send", request: repeat };
    if (approval.status !== "pending")
      return { kind: "settled", status: approval.status };
    return {
      kind: "send",
      request: {
        approvalId,
        commandId: yield* nextCompactId("command"),
        decision,
        requestDigest: approval.requestDigest,
      },
    };
  });

/**
 * Sends one answer behind the native sheet, waiting as long as the sheet
 * may stay open; an unknown outcome takes the one uncertain-answer slot for
 * the same retry.
 */
const sendApproval = (context: Context, request: ApprovalRespondParameters) =>
  confirmMutation("approval.respond", (options) =>
    context.client.respondToApproval(request, options),
  ).pipe(
    Effect.tapError((error) =>
      error.reason === "outcome_unknown"
        ? SubscriptionRef.update(context.ref, (state) => ({
            ...state,
            uncertainApproval: request,
          }))
        : Effect.void,
    ),
  );

/** Send failures that sent nothing, or may have: an earlier unknown answer stays. */
const UNRESOLVED: ReadonlySet<CockpitErrorReason> = new Set([
  "declined",
  "offline",
  "outcome_unknown",
  "sheet_busy",
]);

/** Whether a send failure leaves an unknown answer to the same request open. */
const unresolved = (error: CockpitError): boolean =>
  UNRESOLVED.has(error.reason) ||
  // Refused by the Desktop or remote bridge before the Node; a replay is idempotent.
  (error.reason === "denied" && error.code === PLATFORM_DENIED);

/** What the Node recorded for an approval, in the composer's words. */
const recorded = (status: Approval["status"]): SessionViewNotice => {
  switch (status) {
    case "approved":
      return { action: "approve", kind: "accepted" };
    case "denied":
      return { action: "deny", kind: "accepted" };
    case "answered":
    case "cancelled":
    case "expired":
    case "pending":
      return { kind: "approval-settled", status };
  }
};

/**
 * After a sent answer: the notice says what the Node recorded, not which
 * button the person pressed. An unknown answer to this approval clears once
 * the Node settles it; one to another approval keeps its slot.
 */
const afterAnswer =
  (
    approvalId: string,
    decision: "approve" | "deny",
    outcome: Result.Result<
      { readonly approval: Pick<Approval, "status"> },
      CockpitError
    >,
  ) =>
  ({ uncertainApproval, ...state }: SessionViewState): SessionViewState => {
    const keep =
      uncertainApproval !== undefined &&
      (uncertainApproval.approvalId !== approvalId ||
        (Result.isFailure(outcome) && unresolved(outcome.failure)));
    return {
      ...state,
      ...(keep ? { uncertainApproval } : {}),
      notice: Result.isSuccess(outcome)
        ? recorded(outcome.success.approval.status)
        : failed(decision, outcome.failure),
    };
  };

const setNotice = (context: Context, notice: SessionViewNotice) =>
  SubscriptionRef.update(context.ref, (state) => ({ ...state, notice }));

/**
 * Reads the request, then answers it. A failed read or a settled request
 * sends nothing and leaves the uncertain answer for the next retry.
 */
const respondApproval = (
  context: Context,
  approvalId: string,
  decision: "approve" | "deny",
) =>
  Effect.gen(function* () {
    const prepared = yield* Effect.result(
      prepareAnswer(context, approvalId, decision),
    );
    if (Result.isFailure(prepared))
      return yield* setNotice(context, failed(decision, prepared.failure));
    const answer = prepared.success;
    if (answer.kind === "settled")
      return yield* setNotice(context, {
        kind: "approval-settled",
        status: answer.status,
      });
    const outcome = yield* Effect.result(sendApproval(context, answer.request));
    yield* SubscriptionRef.update(
      context.ref,
      afterAnswer(approvalId, decision, outcome),
    );
  });

const viewOf = (context: Context): SessionView => ({
  cancelInterrupt: cancelInterrupt(context),
  changes: SubscriptionRef.changes(context.ref),
  current: SubscriptionRef.get(context.ref),
  follow: follow(context),
  interrupt: exclusive(context, "interrupt", interrupt(context)),
  prepareInterrupt: prepareInterrupt(context),
  refresh: restartEnded(context).pipe(
    Effect.andThen(exclusive(context, "load", refresh(context))),
  ),
  respondApproval: (approvalId, decision) =>
    exclusive(
      context,
      "approval",
      respondApproval(context, approvalId, decision),
    ),
  send: stopWaiting(context).pipe(
    Effect.andThen(exclusive(context, "send", send(context))),
  ),
  setDraft: (text) =>
    SubscriptionRef.update(context.ref, (state) => ({ ...state, draft: text })),
  wait: (rounds = 15) => wait(context, rounds),
});

/**
 * One focused Session: its show read, its recent timeline and a composer
 * whose send, interrupt and wait each reach the Node through one SDK
 * operation. Actions run one at a time.
 */
export const makeSessionView = (input: {
  /** The live item stream's transport; without it the timeline is final text. */
  readonly attach?: SessionAttach;
  readonly client: CockpitClient;
  readonly sessionId: string;
  readonly timeline: TimelineSource;
}): Effect.Effect<SessionView> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<SessionViewState>({
      draft: "",
      ...(input.attach === undefined ? {} : { live: initialLiveState }),
      source: input.timeline.kind,
      turns: [],
    });
    const context: Context = {
      ...input,
      gate: yield* Semaphore.make(1),
      ref,
      rereads: yield* Ref.make<"dirty" | "idle" | "running">("idle"),
      restarts: yield* Queue.dropping<true>(1),
      waiting: yield* Ref.make(Option.none<Fiber.Fiber<void>>()),
    };
    return viewOf(context);
  });
