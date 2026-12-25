import type { FailureDetail } from "@maiaos/protocol";
import { Deferred, Duration, Effect } from "effect";

import {
  makeNodeRuntimeError,
  makeProviderUsageLimitError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { processResourcePolicy } from "../../../runtime/process/resource/contract/index.js";
import type {
  ConversationSettlement,
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
} from "../../conversation/index.js";
import type { CodexTurnUsage } from "../items/index.js";
import { codexRejection } from "../rejection/index.js";
import type { CodexRpcRecord } from "../session-channel/index.js";
import {
  codexErrorNotification,
  codexFailureDetail,
  completedCodexItem,
  completedCodexTurn,
  isCodexUsageLimit,
  startedCodexTurn,
  steeredCodexTurnId,
} from "../session-protocol/index.js";

/**
 * How long Codex may keep retrying its model provider with no progress on
 * the turn before Maia fails the turn; Codex's own retries can run for
 * minutes against an endpoint that refuses connections.
 */
const RETRY_WINDOW = Duration.seconds(30);

/**
 * How long Codex has to confirm it stopped a turn. Without that confirmation
 * a turn Maia failed keeps an unknown outcome, and a turn a person stopped
 * ends with its worker. With `STOP_TEARDOWN_MS` and 5 s for a slow host, it
 * stays within the SDK's `TURN_INTERRUPT_DEADLINE_MS`, so the Node answers
 * a person's interrupt first.
 */
export const STOP_WINDOW_MS = 6900;

/**
 * The longest a stopped worker's process tree has to end before the interrupt
 * answers: the process host's own wait for its helper's cleanup proof, so this
 * deadline never cuts that wait short.
 */
export const STOP_TEARDOWN_MS =
  processResourcePolicy.hostCleanupWaitMilliseconds;

export const STOP_WINDOW = Duration.millis(STOP_WINDOW_MS);

export const FORCED_STOP =
  "Codex did not stop the turn within the stop window; Maia stopped its worker.";

export type TurnState = {
  /** Done when Maia fails a turn Codex still runs, such as a refused key. */
  readonly declared: Deferred.Deferred<FailureDetail>;
  /** Codex sent this turn's `turn/completed`. */
  ended: boolean;
  /** The failure Codex reported before it ended the turn. */
  failure?: FailureDetail;
  /** The error Maia stopped the worker with once the stop window ran out. */
  forcedStop?: NodeRuntimeError;
  /** Requests waiting on a person; while one waits, no retry window runs. */
  held: number;
  lastText: string;
  limited: boolean;
  /** The model the Session names, so a refusal of it says which. */
  readonly model?: string;
  /** Done when the running retry window ends because the turn progressed. */
  progressed: Deferred.Deferred<void>;
  replayable: boolean;
  /** Codex retried since the turn last progressed. */
  retried: boolean;
  /** Done at the first retry after progress: a retry window starts. */
  retrying: Deferred.Deferred<void>;
  /** Done when a person asks Codex to stop the turn. */
  readonly stopped: Deferred.Deferred<void>;
  /** When the stop window ends, from the first wait on Codex's stop. */
  stopUntil?: number;
  turnId?: string;
  /** The conversation's usage count, which reads every turn record first. */
  readonly usage: CodexTurnUsage;
};

/** A turn Codex said it failed: definite, with Codex's reason in Maia's words. */
export const codexTurnFailure = (failure: FailureDetail): NodeRuntimeError =>
  new NodeRuntimeError({
    code:
      failure.code === "authentication_failed"
        ? "authentication_failed"
        : "transport_failed",
    failure,
    message: failure.message,
    retryable: false,
  });

/** The turn's own error first; an earlier `error` notification otherwise. */
const completionFailure = (
  state: TurnState,
  completion: NonNullable<ReturnType<typeof completedCodexTurn>>,
): FailureDetail =>
  completion.error === undefined || completion.error === null
    ? (state.failure ?? codexFailureDetail(completion.error, state.model))
    : codexFailureDetail(completion.error, state.model);

const codexUsageLimitFailure = (replayable: boolean) =>
  Effect.fail(makeProviderUsageLimitError("codex", { replayable }));

const settleFromCompletion = (
  state: TurnState,
  parameters: unknown,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> | undefined => {
  const completion = completedCodexTurn(parameters);
  if (completion === undefined || completion.id !== state.turnId) return;
  if (completion.status === "completed") {
    const tokenUsage = state.usage.settlement();
    return Effect.succeed({
      ...(state.model === undefined ? {} : { model: state.model }),
      responseText: state.lastText,
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
    });
  }
  if (
    completion.status === "failed" &&
    (isCodexUsageLimit(completion) ||
      (completion.error == undefined && state.limited))
  )
    return codexUsageLimitFailure(state.replayable);
  if (completion.status === "failed")
    return Effect.fail(codexTurnFailure(completionFailure(state, completion)));
  return Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      `The Codex turn ended as ${completion.status}.`,
    ),
  );
};

/**
 * Codex retries a lost provider connection on its own; a credential Codex
 * says the provider refused never recovers, so Maia fails the turn at once.
 */
const observeCodexError = (state: TurnState, parameters: unknown): void => {
  if (isCodexUsageLimit(parameters)) {
    state.limited = true;
    return;
  }
  const reported = codexErrorNotification(parameters, state.model);
  if (reported === undefined) return;
  state.limited = false;
  state.failure = reported.failure;
  if (!reported.willRetry) return;
  if (reported.refusedCredential) {
    Deferred.doneUnsafe(state.declared, Effect.succeed(reported.failure));
    return;
  }
  if (state.retried || state.held > 0) return;
  state.retried = true;
  Deferred.doneUnsafe(state.retrying, Effect.void);
};

/** Progress ends the running retry window; the next retry starts a new one. */
const markProgress = (state: TurnState): void => {
  if (!state.retried) return;
  state.retried = false;
  Deferred.doneUnsafe(state.progressed, Effect.void);
  state.progressed = Deferred.makeUnsafe();
  state.retrying = Deferred.makeUnsafe();
};

const itemCanReplay = (parameters: unknown): boolean => {
  const item = completedCodexItem(parameters);
  return (
    item !== undefined &&
    ["agentMessage", "reasoning", "userMessage"].includes(item.type)
  );
};

const observeTurnRecord = (
  state: TurnState,
  record: CodexRpcRecord,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> | undefined => {
  if (record.kind !== "notification") return;
  const parameters: unknown = record.params;
  if (record.method === "error") {
    observeCodexError(state, parameters);
    return;
  }
  if (record.method === "turn/completed") {
    const settlement = settleFromCompletion(state, parameters);
    if (settlement !== undefined) state.ended = true;
    return settlement;
  }
  if (
    (record.method === "item/started" || record.method === "item/completed") &&
    !itemCanReplay(parameters)
  )
    state.replayable = false;
  markProgress(state);
  if (record.method === "item/completed") {
    const item = completedCodexItem(parameters);
    if (item?.type === "agentMessage" && item.text !== undefined)
      state.lastText = item.text;
  }
  return;
};

/** The failure classes Codex keeps retrying: a lost connection, a 429 or a 5xx. */
const RETRIED_FAILURES: ReadonlySet<string> = new Set([
  "connection_failed",
  "provider_unavailable",
  "rate_limited",
]);

/** Why Codex kept retrying: its last retried class, or a lost connection. */
const retriedFailure = (state: TurnState): FailureDetail =>
  state.failure !== undefined && RETRIED_FAILURES.has(state.failure.code)
    ? state.failure
    : {
        code: "connection_failed",
        message: "Codex could not reach the model provider.",
      };

/**
 * Declares the turn failed once a whole retry window passed from the first
 * retry after the turn last progressed; progress ends the window at once.
 * The declaration is the turn's, so a person's interrupt that waits on the
 * turn again goes straight to the same stop window.
 */
export const retryDeadline = (state: TurnState): Effect.Effect<FailureDetail> =>
  Effect.suspend(() => {
    const { progressed, retrying } = state;
    return Deferred.await(retrying).pipe(
      Effect.andThen(
        Effect.raceFirst(
          Effect.sleep(RETRY_WINDOW).pipe(Effect.as(true)),
          Deferred.await(progressed).pipe(Effect.as(false)),
        ),
      ),
    );
  }).pipe(
    Effect.flatMap((expired) =>
      expired
        ? Effect.sync(() => {
            Deferred.doneUnsafe(
              state.declared,
              Effect.succeed(retriedFailure(state)),
            );
          }).pipe(Effect.andThen(Deferred.await(state.declared)))
        : retryDeadline(state),
    ),
  );

export type TurnDeferreds = {
  readonly accepted: Deferred.Deferred<string, NodeRuntimeError>;
  readonly settled: Deferred.Deferred<ConversationSettlement, NodeRuntimeError>;
  /** Steers waiting for Codex's answer, by the ID of their `turn/steer` request. */
  readonly steers: Map<number, Deferred.Deferred<void, NodeRuntimeError>>;
};

/** Codex's answer to a `turn/steer`: the running turn took the input, or a rejection. */
const steerAnswer = (
  state: TurnState,
  record: Extract<CodexRpcRecord, { readonly kind: "response" }>,
): Effect.Effect<void, NodeRuntimeError> => {
  if (record.error !== undefined)
    return codexRejection("turn/steer", record.error);
  return steeredCodexTurnId(record.result) === state.turnId
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "Codex did not steer the running turn.",
        ),
      );
};

/** Codex's answer to `turn/start`: the accepted turn's ID, or a rejection. */
const acceptStart = (
  state: TurnState,
  deferreds: TurnDeferreds,
  record: Extract<CodexRpcRecord, { readonly kind: "response" }>,
): void => {
  const accepted = startedCodexTurn(record.result);
  if (record.error !== undefined || accepted === undefined) {
    Deferred.doneUnsafe(
      deferreds.accepted,
      record.error === undefined
        ? Effect.fail(
            makeNodeRuntimeError("frame_invalid", "Codex rejected the turn."),
          )
        : codexRejection("turn/start", record.error),
    );
    return;
  }
  state.turnId = accepted.id;
  Deferred.doneUnsafe(deferreds.accepted, Effect.succeed(accepted.id));
};

/**
 * Codex answers `thread/compact/start` with an empty result and names the
 * compaction's turn in the `turn/started` that follows it.
 */
const acceptCompaction = (
  state: TurnState,
  deferreds: TurnDeferreds,
  record: CodexRpcRecord,
): boolean => {
  if (record.kind !== "notification" || record.method !== "turn/started")
    return false;
  const started = startedCodexTurn(record.params);
  if (state.turnId !== undefined || started === undefined) return false;
  state.turnId = started.id;
  Deferred.doneUnsafe(deferreds.accepted, Effect.succeed(started.id));
  return true;
};

export const turnRouteHandler =
  (
    state: TurnState,
    deferreds: TurnDeferreds,
    start: { readonly compaction: boolean; readonly id: number },
  ) =>
  (record: CodexRpcRecord): void => {
    const steer =
      record.kind === "response" ? deferreds.steers.get(record.id) : undefined;
    if (record.kind === "response" && steer !== undefined) {
      Deferred.doneUnsafe(steer, steerAnswer(state, record));
      return;
    }
    if (record.kind === "response" && record.id === start.id) {
      if (
        !start.compaction ||
        record.error !== undefined ||
        startedCodexTurn(record.result) !== undefined
      )
        acceptStart(state, deferreds, record);
      return;
    }
    if (start.compaction && acceptCompaction(state, deferreds, record)) return;
    const settlement = observeTurnRecord(state, record);
    if (settlement !== undefined)
      Deferred.doneUnsafe(deferreds.settled, settlement);
  };

/**
 * Holding and answering a request are progress; no window runs between. The
 * count rises when the wait starts and falls when it ends for any reason. A
 * wait that never starts, because its fiber set closed, never counts.
 */
export const whileHeld = (state: TurnState, wait: Effect.Effect<void>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      state.held += 1;
      markProgress(state);
    }),
    () => wait,
    () =>
      Effect.sync(() => {
        state.held -= 1;
        markProgress(state);
      }),
  );

export type HeldRequest = {
  /** What a person reads; none declines the request without asking. */
  readonly ask?: WorkerApprovalAsk;
  readonly result: (outcome?: WorkerApprovalOutcome) => unknown;
};

export const held = (
  ask: undefined | WorkerApprovalAsk,
  result: HeldRequest["result"],
): HeldRequest => (ask === undefined ? { result } : { ask, result });
