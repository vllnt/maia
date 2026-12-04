import { Duration, Effect, FiberSet } from "effect";

import {
  isTransientRuntimeFailure,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** What a runtime's scheduler keeps for the retries of its recovering Sessions. */
export type ResumeRetryState = {
  readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>;
  /** The newest activation of each Session; an older wait finds another token and ends. */
  readonly generations: Map<string, symbol>;
  readonly runtimeName: string;
  readonly sharedAdmission: {
    readonly stopping: Effect.Effect<boolean>;
  };
};

/** The part of an activation that its retries read. */
export type ResumeOwner = {
  /** Records that the tries ran out, with the last try's error; the Session stays recovering. */
  readonly onExhausted?: (
    cause: NodeRuntimeError,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onUnavailable?: (
    attempt: number,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly request: { readonly attempt?: number; readonly kind: string };
  readonly sessionId: string;
};

export const RESUME_ATTEMPTS = 4;
const RESUME_BACKOFF = Duration.seconds(2);

/** Which try of a recovering resume this activation is. */
export const attemptOf = ({ request }: ResumeOwner): number =>
  request.kind === "resume" ? (request.attempt ?? 1) : 1;

/** A try that left its Session recovering: its activation's token and its error. */
type FailedTry = {
  readonly cause: NodeRuntimeError;
  readonly token: symbol;
};

/** Names why the try failed by its error's code and fixed message, never its content. */
const logUnavailable = (
  state: ResumeRetryState,
  owner: ResumeOwner,
  { cause, exhausted }: { cause: NodeRuntimeError; exhausted: boolean },
) =>
  Effect.logWarning(
    `maia.node.${state.runtimeName}_activation_unavailable`,
    new Map<string, unknown>([
      ["attempt", attemptOf(owner)],
      ["attempts", RESUME_ATTEMPTS],
      ["code", cause.code],
      ["exhausted", exhausted],
      ["message", cause.message],
      ...(exhausted
        ? [["remedy", `maia session resume ${owner.sessionId}`] as const]
        : []),
      ["sessionId", owner.sessionId],
    ]),
  );

/** The record is a courtesy to readers: a failed write leaves a log line, not a failed Session. */
const recordExhaustion = (
  state: ResumeRetryState,
  sessionId: string,
  record: Effect.Effect<void, NodeRuntimeError>,
) =>
  record.pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `maia.node.${state.runtimeName}_recovery_reason_unrecorded`,
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", sessionId],
        ]),
      ),
    ),
  );

/**
 * Waits after a try that left the Session recovering, then hands the next try
 * to the activation's owner, which repeats its own checks. Runs after the
 * try closed its scope and freed its admission, so the failed process has ended
 * before the next one starts. A newer activation of the Session, a stop of the Node and
 * a Session that is no longer recovering each cancel the wait. When the tries
 * run out the Session stays recovering for the next start or an explicit
 * resume.
 */
export const retryAfterWait = Effect.fn("Conversation.retryAfterWait")(
  function* (
    state: ResumeRetryState,
    owner: ResumeOwner,
    { cause, token }: FailedTry,
  ) {
    const attempt = attemptOf(owner);
    const { onExhausted, onUnavailable, sessionId } = owner;
    const exhausted = onUnavailable === undefined || attempt >= RESUME_ATTEMPTS;
    yield* logUnavailable(state, owner, { cause, exhausted });
    if (onUnavailable === undefined) return;
    if (exhausted) {
      // A newer activation of the Session owns its state.
      if (
        onExhausted !== undefined &&
        state.generations.get(sessionId) === token
      )
        yield* recordExhaustion(state, sessionId, onExhausted(cause));
      return;
    }
    yield* Effect.sleep(Duration.times(RESUME_BACKOFF, attempt));
    const current = state.generations.get(sessionId) === token;
    if (current && !(yield* state.sharedAdmission.stopping))
      yield* onUnavailable(attempt + 1);
  },
);

export const releaseGeneration = (
  state: ResumeRetryState,
  sessionId: string,
  token: symbol,
) =>
  Effect.sync(() => {
    if (state.generations.get(sessionId) === token)
      state.generations.delete(sessionId);
  });

/**
 * A resume that capacity refuses for now is not lost: the Session stays
 * recovering and the next try waits like one whose process ended, so a brief
 * refusal ends in a try and a lasting one in the same bounded set of tries. A
 * new Session's start fails to its caller instead. Answers false after it
 * starts the wait, and fails with `error` when the owner takes no retry.
 */
export const waitForCapacity =
  (state: ResumeRetryState, owner: ResumeOwner, token: symbol) =>
  (error: NodeRuntimeError) => {
    const { onUnavailable, request, sessionId } = owner;
    if (
      request.kind !== "resume" ||
      onUnavailable === undefined ||
      !isTransientRuntimeFailure(error)
    )
      return Effect.fail(error);
    return Effect.suspend(() => {
      state.generations.set(sessionId, token);
      return FiberSet.run(
        state.fibers,
        retryAfterWait(state, owner, { cause: error, token }).pipe(
          Effect.ensuring(releaseGeneration(state, sessionId, token)),
        ),
      );
    }).pipe(Effect.as(false));
  };
