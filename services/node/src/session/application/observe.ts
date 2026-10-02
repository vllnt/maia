import {
  DEFAULT_SESSION_STALL_AFTER_SECONDS,
  type Session,
  type SessionAttention,
  type SessionObservation,
  type SessionObserveParameters,
  type SessionObserveResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type {
  ConversationActivity,
  ExecutorRuntimes,
  RuntimeSessionObservation,
  RuntimeTurnObservation,
} from "../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

const MAX_OBSERVED_SESSIONS = 64;

type RuntimeView = NonNullable<SessionObservation["runtime"]>;
type ObservedRuntime = RuntimeView["runtime"];

/** The durable facts behind a Session's attention value. */
export type SessionAttentionFacts = {
  /** A recorded external question for the Session is still open. */
  readonly openQuestion: boolean;
  /** A Run ledger dispatch on the Session waits for settlement: its turns ended. */
  readonly settledUnreviewed: boolean;
  readonly state: Session["state"];
};

export type SessionObserveServices = {
  readonly attention?: (
    sessionIds: readonly string[],
  ) => Effect.Effect<
    ReadonlyMap<string, SessionAttentionFacts>,
    NodeRuntimeError
  >;
  readonly executors?: ExecutorRuntimes;
  readonly pi?: PiManagedRuntimeService;
};

type Observed = {
  readonly kind: ObservedRuntime;
  readonly live: RuntimeSessionObservation;
};

type ObserveClock = {
  readonly now: number;
  readonly stallAfterMilliseconds: number;
};

const sources = (
  services: SessionObserveServices,
): readonly (readonly [
  ObservedRuntime,
  PiManagedRuntimeService["observeSessions"],
])[] => [
  ["pi", services.pi?.observeSessions],
  ["codex-cli", services.executors?.("codex-cli")?.observeSessions],
  ["claude-code", services.executors?.("claude-code")?.observeSessions],
];

const collect = (services: SessionObserveServices) =>
  Effect.forEach(sources(services), ([kind, observe]) =>
    (observe ?? Effect.succeed([])).pipe(
      Effect.map((items) => items.map((live): Observed => ({ kind, live }))),
    ),
  ).pipe(Effect.map((groups) => groups.flat()));

const iso = (milliseconds: number): string =>
  new Date(milliseconds).toISOString();

const describeActivity = (
  activity: ConversationActivity | undefined,
  idleMilliseconds: number,
): RuntimeView["activity"] => ({
  declinedRequests: activity?.declinedRequests ?? 0,
  eventCount: activity?.eventCount ?? 0,
  idleMilliseconds,
  ...(activity?.lastEventAt === undefined
    ? {}
    : { lastEventAt: iso(activity.lastEventAt) }),
  ...(activity?.lastEventKind === undefined
    ? {}
    : { lastEventKind: activity.lastEventKind }),
});

const describeTurn = (
  turn: RuntimeTurnObservation,
  now: number,
): NonNullable<RuntimeView["turn"]> => ({
  elapsedMilliseconds: Math.max(0, now - turn.startedAt),
  runtimeTurnId: turn.runtimeTurnId,
  startedAt: iso(turn.startedAt),
  turnId: turn.turnId,
});

const health = (
  live: RuntimeSessionObservation,
  idleMilliseconds: number,
  clock: ObserveClock,
): RuntimeView["health"] => {
  if (live.turn === undefined) return "idle";
  return idleMilliseconds > clock.stallAfterMilliseconds
    ? "stalled"
    : "working";
};

/**
 * Idle time runs from the latest native record, or from the turn start when
 * the runtime has reported nothing since; a working turn past the window stalls.
 */
export const describeRuntime = (
  { kind, live }: Observed,
  clock: ObserveClock,
): RuntimeView => {
  const { observation, runtimeThreadId, startedAt, turn } = live;
  const since = Math.max(
    observation?.activity.lastEventAt ?? 0,
    turn?.startedAt ?? startedAt,
  );
  const idleMilliseconds = Math.max(0, clock.now - since);
  return {
    activity: describeActivity(observation?.activity, idleMilliseconds),
    health: health(live, idleMilliseconds, clock),
    ...(observation?.process === undefined
      ? {}
      : { process: observation.process }),
    runtime: kind,
    runtimeThreadId,
    startedAt: iso(startedAt),
    ...(turn === undefined ? {} : { turn: describeTurn(turn, clock.now) }),
  };
};

const select = (
  observed: readonly Observed[],
  sessionIds: readonly string[] | undefined,
): readonly (Observed | string)[] => {
  if (sessionIds === undefined)
    return [...observed]
      .sort((left, right) => left.live.startedAt - right.live.startedAt)
      .slice(0, MAX_OBSERVED_SESSIONS);
  const bySession = new Map(
    observed.map((item) => [item.live.sessionId, item]),
  );
  return [...new Set(sessionIds)].map((id) => bySession.get(id) ?? id);
};

/**
 * The most urgent reason to look at a Session now, or none: a failed Session,
 * then a pending approval, an open question, a stalled turn and last a
 * settled Run ledger dispatch nobody reviewed.
 */
export const sessionAttention = (
  facts: SessionAttentionFacts | undefined,
  health?: RuntimeView["health"],
): SessionAttention | undefined => {
  if (facts?.state === "failed") return "failed";
  if (facts?.state === "waiting-approval") return "approval_pending";
  if (facts?.openQuestion === true) return "question";
  if (health === "stalled") return "stalled";
  if (facts?.settledUnreviewed === true) return "settled_unreviewed";
  return undefined;
};

const withAttention = (
  item: SessionObservation,
  facts: ReadonlyMap<string, SessionAttentionFacts>,
): SessionObservation => {
  const attention = sessionAttention(
    facts.get(item.sessionId),
    item.runtime?.health,
  );
  return attention === undefined ? item : { ...item, attention };
};

/** Reads live runtime state; durable Session truth stays in session.show. */
export const observeSessions = Effect.fn("Session.observe")(function* (
  services: SessionObserveServices,
  parameters: SessionObserveParameters,
): Effect.fn.Return<SessionObserveResult, NodeRuntimeError> {
  const now = yield* Clock.currentTimeMillis;
  const stallAfterSeconds =
    parameters.stallAfterSeconds ?? DEFAULT_SESSION_STALL_AFTER_SECONDS;
  const clock = { now, stallAfterMilliseconds: stallAfterSeconds * 1000 };
  const items = select(yield* collect(services), parameters.sessionIds).map(
    (item): SessionObservation =>
      typeof item === "string"
        ? { sessionId: item }
        : {
            runtime: describeRuntime(item, clock),
            sessionId: item.live.sessionId,
          },
  );
  const facts =
    services.attention === undefined || items.length === 0
      ? new Map<string, SessionAttentionFacts>()
      : yield* services.attention(items.map((item) => item.sessionId));
  return {
    items: items.map((item) => withAttention(item, facts)),
    method: "session.observe",
    observedAt: iso(now),
    stallAfterSeconds,
  };
});
