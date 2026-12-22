import { MaiaClientError } from "@maiaos/sdk";
import { BridgeError } from "@maiaos/sdk/node/effect";
import { Effect } from "effect";

import { RemoteCommandError } from "../../command/index.js";
import { RemoteInstallError } from "../step/index.js";

/** Session states a restart must not end: the Session still exists and can run. */
export const LIVE_STATE_LIST = [
  "idle",
  "interrupted",
  "recovering",
  "running",
  "starting",
  "waiting-approval",
] as const;
const LIVE_STATES: ReadonlySet<string> = new Set(LIVE_STATE_LIST);

/** Session states that settle on their own after a restart. */
const SETTLING_STATES = new Set(["recovering", "starting"]);

/** Session ID to state, as the Node listed them. */
export type SessionStates = ReadonlyMap<string, string>;

/** The Sessions an update must bring back: the ones alive before the swap. */
export const liveSessions = (listed: SessionStates): readonly string[] =>
  [...listed].filter(([, state]) => LIVE_STATES.has(state)).map(([id]) => id);

export type SessionCheck =
  | { readonly _tag: "Back" }
  | { readonly _tag: "Lost"; readonly problems: readonly string[] }
  | { readonly _tag: "Settling"; readonly pending: readonly string[] };

const problemOf = (id: string, state: string | undefined): string[] => {
  if (state === undefined) return [`${id} is no longer alive`];
  return LIVE_STATES.has(state) ? [] : [`${id} is ${state}`];
};

/**
 * Whether every Session that was alive before the swap is alive after it,
 * under the same ID. A Session that is missing, failed or stopped has gone; one
 * still starting or recovering has not gone yet.
 */
export const checkSessionsBack = (
  before: readonly string[],
  after: SessionStates,
): SessionCheck => {
  const problems = before.flatMap((id) => problemOf(id, after.get(id)));
  if (problems.length > 0) return { _tag: "Lost", problems };
  const pending = before.filter((id) =>
    SETTLING_STATES.has(after.get(id) ?? ""),
  );
  return pending.length === 0
    ? { _tag: "Back" }
    : { _tag: "Settling", pending };
};

/** The problems as one sentence; Session IDs are Maia's own, never host text. */
export const describeLost = (problems: readonly string[]): string =>
  `After the restart these Sessions did not come back: ${problems.slice(0, 5).join("; ")}${problems.length > 5 ? `; and ${String(problems.length - 5)} more` : ""}.`;

/** Client codes that mean the Node did not answer this time. A refusal, a synthesized `transport_failure` and an unknown frame code are not among them. */
const RETRYABLE_CLIENT_CODES: ReadonlySet<string> = new Set([
  "deadline_exceeded",
  "outcome_unknown",
  "saturated",
]);

/** Bridge reasons that mean no Node answered yet, as against a bridge that speaks another protocol. */
const RETRYABLE_BRIDGE_REASONS: ReadonlySet<string> = new Set([
  "closed",
  "deadline_exceeded",
  "node_unavailable",
]);

const MAXIMUM_CAUSE = 200;

type ReadCause = { readonly retryable: boolean; readonly why: string };

/** Why a read failed: a client error gives its code and its own message, capped; a bridge or command error gives its reason, with no bridge or host text. */
const causeOf = (error: unknown): ReadCause => {
  if (error instanceof MaiaClientError) {
    return {
      retryable: RETRYABLE_CLIENT_CODES.has(error.code),
      why: `${error.code}: ${error.message.slice(0, MAXIMUM_CAUSE)}`,
    };
  }
  if (error instanceof BridgeError) {
    return {
      retryable: RETRYABLE_BRIDGE_REASONS.has(error.reason),
      why: error.reason,
    };
  }
  if (error instanceof RemoteCommandError) {
    return {
      retryable: error.reason === "deadline_exceeded",
      why: error.reason,
    };
  }
  return { retryable: false, why: "an unknown failure" };
};

/**
 * The failure of one Session list read. A failure that means the Node did not answer
 * (a deadline, no Node behind the bridge, a bridge that closed) is `not_ready`, so the caller asks again; every other one (a refusal, a
 * bridge that speaks another protocol, a malformed answer) is `step_failed`
 * and ends the wait at once. Both name the cause: a client error's code and
 * message (capped at 200 characters), or the reason of a bridge or command error.
 */
export const readFailure = (error: unknown): RemoteInstallError => {
  const cause = causeOf(error);
  return new RemoteInstallError({
    code: cause.retryable ? "not_ready" : "step_failed",
    message: `The Node did not list its Sessions (${cause.why}).`,
  });
};

/**
 * Whether a failure after the swap calls for a rollback. A host setting that
 * would not survive a reboot (`reboot_unsafe`) is the same for the previous
 * release, so rolling back would fail the same check again.
 */
export const rollsBack = (error: RemoteInstallError): boolean =>
  error.code !== "reboot_unsafe";

/** A failure after the swap leaves the new release active and not healthy. */
export const asNotReady = (error: RemoteInstallError) =>
  new RemoteInstallError({
    code: "not_ready",
    message: error.message,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    ...(error.remedy === undefined ? {} : { remedy: error.remedy }),
  });

/** The releases an update moves between. */
export type Releases = { readonly from: string; readonly to: string };

/**
 * The rollback may have switched to the previous release before its own
 * readiness check failed, so `remote rollback` could flip back to the bad
 * release. The remedy sends the operator to check the active release first.
 */
const rollbackFailed = (
  failure: RemoteInstallError,
  rollbackFailure: RemoteInstallError,
  releases: Releases,
) =>
  new RemoteInstallError({
    code: "not_ready",
    detail: `Automatic rollback also failed: ${rollbackFailure.message}`,
    message: failure.message,
    remedy:
      rollbackFailure.remedy ??
      `Check which release is active. If ${releases.to} is active but unhealthy, inspect its logs or reinstall it. Run remote rollback only while ${releases.from} is still active, because it would switch back to ${releases.from} otherwise.`,
  });

/** What a rollback reports: the release it returned to, what its database restore did, and any Session that did not come back. */
export type RollbackOutcome = {
  readonly restore?: string;
  readonly sessions?: string;
  readonly to: string;
};

const rolledBack = (failure: RemoteInstallError, outcome: RollbackOutcome) =>
  new RemoteInstallError({
    code: "rolled_back",
    detail: [failure.message, outcome.restore, outcome.sessions]
      .filter((part) => part !== undefined)
      .join(" "),
    message: `The new release did not become healthy; the host is back on ${outcome.to}.`,
    ...(outcome.sessions === undefined
      ? {}
      : {
          remedy:
            "A failed Session keeps its thread, and its queued turns failed with a recorded reason: run 'maia session resume <session-id>' for it, then send the work again.",
        }),
  });

/**
 * Runs `attempt`, the part of an update that can leave a Node that is not
 * healthy. When it fails the host is still on the new release, so `rollback`
 * returns it to the previous one. The result is always a failure, because the
 * update did not happen: `rolled_back` when the previous release is healthy
 * again, and the original `not_ready` with the rollback's reason when this is
 * not.
 */
export const recoverByRollback = <TValue, TContext, TRollback>(
  attempt: Effect.Effect<TValue, RemoteInstallError, TContext>,
  rollback: Effect.Effect<RollbackOutcome, RemoteInstallError, TRollback>,
  releases: Releases,
): Effect.Effect<TValue, RemoteInstallError, TContext | TRollback> =>
  attempt.pipe(
    Effect.catchIf(
      (error) => error.code === "not_ready",
      (failure) =>
        rollback.pipe(
          Effect.matchEffect({
            onFailure: (rollbackFailure) =>
              Effect.fail(rollbackFailed(failure, rollbackFailure, releases)),
            onSuccess: (outcome) => Effect.fail(rolledBack(failure, outcome)),
          }),
        ),
    ),
  );
