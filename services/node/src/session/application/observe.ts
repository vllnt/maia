import {
  DEFAULT_SESSION_STALL_AFTER_SECONDS,
  type SessionObservation,
  type SessionObserveParameters,
  type SessionObserveResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { ExecutorRuntimes } from "../../harness/conversation/index.js";
import type {
  ConversationActivity,
  RuntimeSessionObservation,
  RuntimeTurnObservation,
} from "../../harness/conversation/observation.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/service.js";

const MAX_OBSERVED_SESSIONS = 64;

type RuntimeView = NonNullable<SessionObservation["runtime"]>;
type ObservedRuntime = RuntimeView["runtime"];

export type SessionObserveServices = {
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

/** Reads live runtime state; durable Session truth stays in session.show. */
export const observeSessions = Effect.fn("Session.observe")(function* (
  services: SessionObserveServices,
  parameters: SessionObserveParameters,
): Effect.fn.Return<SessionObserveResult> {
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
  return {
    items,
    method: "session.observe",
    observedAt: iso(now),
    stallAfterSeconds,
  };
});
