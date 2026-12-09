import {
  DEFAULT_SESSION_STALL_AFTER_SECONDS,
  EXECUTOR_IDS,
  type Session,
  type SessionAttention,
  type SessionListParameters,
  type SessionListResult,
  type SessionObservation,
  type SessionObserveParameters,
  type SessionObserveResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type {
  ConversationActivity,
  ExecutorRegistry,
  RuntimeSessionObservation,
  RuntimeTurnObservation,
} from "../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../harness/pi-managed/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionListAttentionContext } from "../storage/index.js";

import { type ReadHeldTasks, withHeldTasks } from "./held.js";
import { PERSON_ACTOR_ID } from "./triage/index.js";

const MAX_OBSERVED_SESSIONS = 64;

type RuntimeView = NonNullable<SessionObservation["runtime"]>;
type ObservedRuntime = RuntimeView["runtime"];

/** The durable facts behind a Session's attention value. */
export type SessionAttentionFacts = {
  /** The Session runs, but its latest turn failed or its outcome is unknown. */
  readonly lastTurnFailed: boolean;
  /** A recorded question for the Session, external or from its worker, is still open. */
  readonly openQuestion: boolean;
  /** The worker waits on a person to approve a command, patch or tool call. */
  readonly pendingApproval?: boolean;
  /** A Run ledger dispatch on the Session waits for settlement: its turns ended. */
  readonly settledUnreviewed: boolean;
  readonly state: Session["state"];
  readonly usageLimitSnoozed?: boolean;
};

export type SessionObserveServices = {
  readonly attention?: (
    sessionIds: readonly string[],
  ) => Effect.Effect<
    ReadonlyMap<string, SessionAttentionFacts>,
    NodeRuntimeError
  >;
  readonly executors?: ExecutorRegistry;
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
  [EXECUTOR_IDS.pi, services.pi?.observeSessions],
  ...(services.executors?.registrations ?? []).map(
    ({ id, runtime }) => [id, runtime?.observeSessions] as const,
  ),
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
 * then a pending approval, an open question, a running Session whose last
 * turn failed, a stalled turn and last a settled Run ledger dispatch nobody
 * reviewed.
 */
export const sessionAttention = (
  facts: SessionAttentionFacts | undefined,
  health?: RuntimeView["health"],
): SessionAttention | undefined => {
  if (facts?.usageLimitSnoozed === true) return undefined;
  if (facts?.state === "failed") return "failed";
  if (facts?.state === "waiting-approval" || facts?.pendingApproval === true)
    return "approval_pending";
  if (facts?.openQuestion === true) return "question";
  if (facts?.lastTurnFailed === true) return "turn_failed";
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

/** A listed Session's open goal, as `session.list` carries it. */
type ListedGoal = NonNullable<SessionListResult["goals"]>[number];

export type SessionListServices = SessionObserveServices & {
  /** The open goals of listed Sessions; absent lists no goals. */
  readonly goals?: (
    sessionIds: readonly string[],
  ) => Effect.Effect<readonly ListedGoal[], NodeRuntimeError>;
  readonly heldTasks: ReadHeldTasks;
  readonly listSessions: (
    parameters: SessionListParameters,
    attention: SessionListAttentionContext,
  ) => Effect.Effect<SessionListResult, NodeRuntimeError>;
  /** The person who reads the list, for their unread marks and snoozes; absent for a Session's own list. */
  readonly reader?: string;
};

/** The reads `session.list` takes from the Node database; every caller wires them here. */
export const sessionListReads = (database: {
  readonly board: { readonly heldTasks: ReadHeldTasks };
  readonly listSessions: SessionListServices["listSessions"];
  readonly readOpenGoals: NonNullable<SessionListServices["goals"]>;
  readonly runLedger: {
    readonly attention: NonNullable<SessionListServices["attention"]>;
  };
}) => ({
  attention: database.runLedger.attention,
  goals: database.readOpenGoals,
  heldTasks: database.board.heldTasks,
  listSessions: database.listSessions,
});

/** A person's list reads: the list carries their unread marks and leaves out what they snoozed unless asked. */
export const personListReads = (
  database: Parameters<typeof sessionListReads>[0],
) => ({ ...sessionListReads(database), reader: PERSON_ACTOR_ID });

/** Each live Session's health over the default stall window. */
const liveHealth = (services: SessionObserveServices, now: number) =>
  Effect.map(
    collect(services),
    (observed) =>
      new Map(
        observed.map((item) => {
          const { health } = describeRuntime(item, {
            now,
            stallAfterMilliseconds: DEFAULT_SESSION_STALL_AFTER_SECONDS * 1000,
          });
          return [item.live.sessionId, health] as const;
        }),
      ),
  );

const stalledIn = (
  health: ReadonlyMap<string, RuntimeView["health"]>,
): readonly string[] =>
  [...health]
    .filter(([, value]) => value === "stalled")
    .map(([sessionId]) => sessionId);

/** The attention of each listed Session that needs a person. */
const attentionOf = (
  items: readonly Pick<Session, "id">[],
  facts: ReadonlyMap<string, SessionAttentionFacts>,
  health: ReadonlyMap<string, RuntimeView["health"]>,
) =>
  items.flatMap((session) => {
    const attention = sessionAttention(
      facts.get(session.id),
      health.get(session.id),
    );
    return attention === undefined
      ? []
      : [{ attention, sessionId: session.id }];
  });

/** The open goals of the listed Sessions; none without the read or a Session. */
const openGoalsOf = (
  services: Pick<SessionListServices, "goals">,
  items: readonly Pick<Session, "id">[],
) =>
  services.goals === undefined || items.length === 0
    ? Effect.succeed([])
    : services.goals(items.map((session) => session.id));

/**
 * One page of Sessions with the attention value of each listed Session that
 * needs a person, by the rule and default stall window of `session.observe`
 * (the attention filter keeps the same Sessions), and the open goal of each
 * listed Session that has one.
 */
export const listSessionsWithAttention = Effect.fn("Session.list")(function* (
  services: SessionListServices,
  parameters: SessionListParameters,
): Effect.fn.Return<SessionListResult, NodeRuntimeError> {
  const now = yield* Clock.currentTimeMillis;
  const health = yield* liveHealth(services, now);
  const page = yield* Effect.flatMap(
    services.listSessions(parameters, {
      now: iso(now),
      ...(services.reader === undefined ? {} : { reader: services.reader }),
      stalledSessionIds: stalledIn(health),
    }),
    (stored) => withHeldTasks(services.heldTasks, stored),
  );
  const facts =
    services.attention === undefined || page.items.length === 0
      ? new Map<string, SessionAttentionFacts>()
      : yield* services.attention(page.items.map((session) => session.id));
  const goals = yield* openGoalsOf(services, page.items);
  return {
    ...page,
    ...(goals.length === 0 ? {} : { goals }),
    attention: attentionOf(page.items, facts, health),
  };
});
