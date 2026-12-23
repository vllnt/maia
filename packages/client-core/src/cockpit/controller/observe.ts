import { Duration, Effect, Schedule } from "effect";

import { NODE_AUTH, NODE_CONNECTING } from "../../node-registry/index.js";
import { type CockpitError, read } from "../client/index.js";
import {
  applyAttention,
  DEFAULT_PORTFOLIO_LIMITS,
  loadPortfolioIndex,
  mergeFresher,
  type PortfolioIndex,
} from "../portfolio/index.js";

import {
  type CockpitDependencies,
  type Link,
  publish,
  readNow,
  type Ref,
} from "./state.js";

/** Observation cap of `session.observe` without IDs (protocol policy). */
export const OBSERVE_CAP = 64;

/** A failed load or a lost change feed retries after 2 s, doubling to 30 s, until the Node answers. */
export const RECONNECT_BACKOFF = Schedule.min([
  Schedule.exponential(Duration.seconds(2)),
  Schedule.spaced(Duration.seconds(30)),
]);

/** The credential is valid, but its role may not make this request. */
const refusesRole = (error: CockpitError): boolean =>
  error.reason === "denied" &&
  (error.code === "authorization_failed" || error.code === "role_denied");

/** The Node authorizes the credential but refused this request, so it answered. */
const answeredBy = (error: CockpitError): boolean =>
  error.reason === "refused" ||
  error.reason === "unavailable" ||
  refusesRole(error);

/** The Node, or the client's own check, rejects the credential. */
const rejectsCredential = (error: CockpitError): boolean =>
  error.reason === "denied" &&
  (error.code === "authentication_failed" ||
    error.code === "credential_invalid");

/**
 * What one exchange says about the Node. An answer, even a refusal, counts as
 * contact. No answer marks the Node connecting or unreachable, with its
 * reason. A rejected credential marks it `auth`: the Desktop bridge reads the
 * descriptor for every request, so the rejection is on a fresh one. A local
 * outcome, such as a declined sheet, says nothing about the Node.
 */
const recordOutcome = (deps: CockpitDependencies, error: CockpitError) => {
  if (error.code === NODE_CONNECTING)
    return deps.registry.recordFailure(deps.nodeId, NODE_CONNECTING);
  if (error.reason === "offline" || error.reason === "outcome_unknown")
    return deps.registry.recordFailure(
      deps.nodeId,
      error.detail ?? error.code ?? error.reason,
    );
  if (rejectsCredential(error))
    return deps.registry.recordFailure(deps.nodeId, NODE_AUTH);
  return answeredBy(error)
    ? deps.registry.recordContact(deps.nodeId)
    : Effect.void;
};

const recorded = <TValue>(
  deps: CockpitDependencies,
  effect: Effect.Effect<TValue, CockpitError>,
) =>
  effect.pipe(
    Effect.tap(() => Effect.ignore(deps.registry.recordContact(deps.nodeId))),
    Effect.tapError((error) => Effect.ignore(recordOutcome(deps, error))),
  );

/** A role that may not observe leaves the copy fresh; any other failed read leaves it stale. */
const unobserved = (ref: Ref, error: CockpitError) =>
  refusesRole(error)
    ? Effect.void
    : publish(ref, (state) => ({ ...state, stale: true }));

export const observeOnce = (deps: CockpitDependencies, ref: Ref) =>
  recorded(
    deps,
    read("session.observe", (options) =>
      deps.client.observeSessions({}, options),
    ),
  ).pipe(
    Effect.flatMap((result) =>
      Effect.flatMap(readNow, (answered) =>
        publish(ref, (state) => ({
          ...state,
          ...(state.status === "error" ? {} : answered),
          index: applyAttention(state.index, result.items),
          observedAt: result.observedAt,
          runtimeCoverage:
            result.items.length >= OBSERVE_CAP ? "partial" : "complete",
          runtimes: new Map(
            result.items.flatMap((item) =>
              item.runtime === undefined
                ? []
                : [[item.sessionId, item.runtime] as const],
            ),
          ),
        })),
      ),
    ),
    Effect.catch((error) => unobserved(ref, error)),
  );

const loadFailed = (ref: Ref, error: CockpitError) =>
  publish(ref, (state) => ({
    ...state,
    error: error.reason,
    stale: true,
    status: "error",
  })).pipe(Effect.andThen(Effect.fail(error)));

const loadSucceeded = (ref: Ref, index: PortfolioIndex) =>
  Effect.flatMap(readNow, (answered) =>
    publish(ref, ({ error: _error, ...state }) => ({
      ...state,
      ...answered,
      index: mergeFresher(state.index, index),
      status: "ready",
    })),
  );

/**
 * One whole-Node load, alone in flight, then one runtime read, even after a
 * failure. A failure publishes first, then fails the attempt, so a caller may
 * retry it. A runtime read does not freshen an index that failed.
 */
export const loadIndex = (deps: Link, ref: Ref) =>
  deps.loads
    .withPermits(1)(
      recorded(
        deps,
        loadPortfolioIndex(
          deps.client,
          deps.nodeId,
          deps.limits ?? DEFAULT_PORTFOLIO_LIMITS,
        ),
      ).pipe(
        Effect.matchEffect({
          onFailure: (error) => loadFailed(ref, error),
          onSuccess: (index) => loadSucceeded(ref, index),
        }),
      ),
    )
    .pipe(
      Effect.tapError(() => observeOnce(deps, ref)),
      Effect.andThen(observeOnce(deps, ref)),
    );

/** Loads the Node until it answers, whatever failed, waiting the backoff between attempts. */
export const connect = (deps: Link, ref: Ref, load = loadIndex(deps, ref)) =>
  load.pipe(Effect.retry(RECONNECT_BACKOFF));
