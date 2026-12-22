import {
  Cause,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Redacted,
  Ref,
  type Scope,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type Account,
  accountFor,
  type Attempt,
  type ClaudeLoginDependencies,
  type ClaudeLoginService,
  type ClaudeLoginTarget,
  confirm,
  type Context,
  loginExit,
} from "./login-process.js";
import {
  ended,
  notFinished,
  nothingWaiting,
  partialCode,
  replaced,
} from "./sign-in-link.js";

type Failure = {
  /** A defect's whole cause, for the log; a typed error or an interruption has none. */
  readonly defect?: string;
  readonly error: NodeRuntimeError;
};

/** Why a sign-in ended: its own error, or a plain one for an interruption or a defect. */
const failureOf = (
  exit: Exit.Exit<void, NodeRuntimeError>,
): Failure | undefined => {
  if (Exit.isSuccess(exit)) return undefined;
  if (Cause.hasInterruptsOnly(exit.cause)) return { error: ended() };
  const error = Cause.squash(exit.cause);
  return error instanceof NodeRuntimeError
    ? { error }
    : { defect: Cause.pretty(exit.cause), error: notFinished() };
};

/**
 * Settles the link and the outcome once and drops a code that never went
 * out. A sign-in that a newer start replaced, or that `end` ended, already
 * holds its reason. The log carries the error and a defect's cause: neither
 * holds the code, which travels as a `Redacted` value and in the CLI's
 * input alone.
 */
const settle =
  (attempt: Attempt) => (exit: Exit.Exit<void, NodeRuntimeError>) => {
    const failure = failureOf(exit);
    // The outcome settles before the code clears: a completion that lands
    // between the two sees the outcome and drops its own code.
    const cleared = Ref.set(attempt.code, Option.none());
    if (failure === undefined)
      return Deferred.done(attempt.outcome, Exit.void).pipe(
        Effect.andThen(cleared),
      );
    const { defect, error } = failure;
    return Deferred.fail(attempt.link, error).pipe(
      Effect.andThen(Deferred.fail(attempt.outcome, error)),
      Effect.andThen(cleared),
      Effect.andThen(
        Effect.logWarning("Claude Code sign-in ended without signing in.").pipe(
          Effect.annotateLogs({
            errorCode: error.code,
            errorMessage: error.message,
            ...(defect === undefined ? {} : { cause: defect }),
          }),
        ),
      ),
    );
  };

/** The whole sign-in: the CLI in its own scope, then the status read. */
const signIn = (context: Context, attempt: Attempt) =>
  loginExit(context, attempt).pipe(
    Effect.flatMap((code) =>
      code === 0 ? confirm(context, attempt) : Effect.fail(notFinished()),
    ),
    Effect.onExit(settle(attempt)),
    Effect.ignore,
  );

/** Gives each sign-in of the account that still runs its reason, then ends its CLI and waits until it ends. */
const stopRunning = (
  account: Account,
  reason: NodeRuntimeError,
  loginId?: string,
) =>
  Effect.forEach(
    [...account.running].filter(
      ([id]) => loginId === undefined || id === loginId,
    ),
    ([id, fiber]) => {
      const attempt = account.attempts.get(id);
      account.running.delete(id);
      const settled =
        attempt === undefined
          ? Effect.void
          : Deferred.fail(attempt.link, reason).pipe(
              Effect.andThen(Deferred.fail(attempt.outcome, reason)),
            );
      return settled.pipe(Effect.andThen(Fiber.interrupt(fiber)));
    },
    { discard: true },
  );

/** Forgets sign-ins a minute past their expiry. */
const prune = (account: Account) =>
  DateTime.now.pipe(
    Effect.flatMap((now) =>
      Effect.sync(() => {
        account.attempts.forEach((attempt, loginId) => {
          if (DateTime.isGreaterThan(now, attempt.keptUntil))
            account.attempts.delete(loginId);
        });
      }),
    ),
  );

const makeOutcome: Effect.Effect<Attempt["outcome"]> = Deferred.make();
const makeSignal: Effect.Effect<Attempt["codeArrived"]> = Deferred.make();

const newAttempt = (
  context: Context,
  target: ClaudeLoginTarget,
): Effect.Effect<Attempt, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { executable } = yield* context.dependencies.resolveExecutable();
    const uuid = yield* context.random.uuidV4();
    const now = yield* DateTime.now;
    const { minutes } = context.dependencies;
    return {
      code: yield* Ref.make(Option.none<Redacted.Redacted>()),
      codeArrived: yield* makeSignal,
      executable,
      expiresAt: DateTime.add(now, { minutes }),
      keptUntil: DateTime.add(now, { minutes: minutes + 1 }),
      link: yield* Deferred.make<string, NodeRuntimeError>(),
      loginId: `login_${uuid.replaceAll("-", "")}`,
      outcome: yield* makeOutcome,
      root: target.root,
      temporaryDirectory: target.temporaryDirectory,
    };
  });

const start = Effect.fn("ClaudeLogin.start")(function* (
  context: Context,
  target: ClaudeLoginTarget,
) {
  const account = accountFor(context, target.connectionId);
  yield* prune(account);
  // A start that cannot resolve the approved binary leaves the waiting sign-in alone.
  const attempt = yield* newAttempt(context, target);
  // The older CLI ends before the new one starts: two never share one root.
  yield* stopRunning(account, replaced());
  account.attempts.set(attempt.loginId, attempt);
  account.running.set(
    attempt.loginId,
    yield* Effect.forkIn(signIn(context, attempt), context.scope),
  );
  // A start cut short before its link ends its own CLI.
  const authUrl = yield* Deferred.await(attempt.link).pipe(
    Effect.onInterrupt(() => stopAttempt(account, attempt.loginId)),
  );
  return {
    authUrl,
    expiresAt: DateTime.formatIso(attempt.expiresAt),
    loginId: attempt.loginId,
  };
});

const complete = Effect.fn("ClaudeLogin.complete")(function* (
  context: Context,
  request: {
    readonly authorizationCode: Redacted.Redacted;
    readonly connectionId: string;
    readonly loginId: string;
  },
) {
  const account = context.accounts.get(request.connectionId);
  if (account !== undefined) yield* prune(account);
  const attempt = account?.attempts.get(request.loginId);
  if (attempt === undefined) return yield* Effect.fail(nothingWaiting());
  const settled = yield* Deferred.isDone(attempt.outcome);
  const arrived = yield* Deferred.isDone(attempt.codeArrived);
  if (!settled && !arrived) {
    if (!Redacted.value(request.authorizationCode).includes("#"))
      return yield* Effect.fail(partialCode());
    yield* Ref.set(attempt.code, Option.some(request.authorizationCode));
    yield* Deferred.done(attempt.codeArrived, Exit.void);
    // A sign-in that settled meanwhile never takes the code: drop it here.
    if (yield* Deferred.isDone(attempt.outcome))
      yield* Ref.set(attempt.code, Option.none());
  }
  return yield* Deferred.await(attempt.outcome);
});

/** Ends one sign-in and its CLI, and forgets it. */
const stopAttempt = (account: Account, loginId: string) =>
  stopRunning(account, ended(), loginId).pipe(
    Effect.andThen(
      Effect.sync(() => {
        account.attempts.delete(loginId);
      }),
    ),
  );

const end = (context: Context, connectionId: string, loginId: string) =>
  Effect.suspend(() => {
    const account = context.accounts.get(connectionId);
    return account === undefined ? Effect.void : stopAttempt(account, loginId);
  });

/**
 * Claude Code's sign-in for a Maia-managed account, finished by a code the
 * person pastes. The CLI keeps the PKCE verifier and writes the credential in
 * the account's own root; Maia sees the link and passes the code through
 * once, keeping neither. Sign-ins live in memory and in the caller's scope,
 * so a Node restart ends them and the person starts again.
 */
export const makeClaudeLoginService = (
  dependencies: ClaudeLoginDependencies,
): Effect.Effect<
  ClaudeLoginService,
  never,
  Scope.Scope | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const context: Context = {
      accounts: new Map(),
      dependencies,
      random: yield* SecureRandom.SecureRandom,
      scope: yield* Effect.scope,
    };
    return {
      complete: (connectionId, loginId, authorizationCode) =>
        complete(context, { authorizationCode, connectionId, loginId }),
      end: (connectionId, loginId) => end(context, connectionId, loginId),
      serialize: (connectionId, effect) =>
        Effect.suspend(() =>
          accountFor(context, connectionId).lock.withPermits(1)(effect),
        ),
      start: (target) => start(context, target),
    };
  });

export type {
  ClaudeLoginDependencies,
  ClaudeLoginService,
  ClaudeLoginTarget,
  ClaudeSignInStatus,
} from "./login-process.js";
export { claudeSignInLink } from "./sign-in-link.js";
