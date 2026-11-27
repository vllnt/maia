import type {
  Session,
  SessionRemoteChild,
  SessionShowResult,
  SessionSpawnRecordParameters,
  SessionSpawnRecordResult,
  SessionStopResult,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { FLEET_ASK_DEADLINE_MS } from "../fleet-events/index.js";

import type {
  ChildSupervision,
  SupervisionAnswer,
} from "./session-supervision.js";

type Answer<TValue, TRequirements> = Effect.Effect<
  SupervisionAnswer<TValue>,
  never,
  TRequirements
>;

/** The calls supervision makes on the Node that holds a child. */
export type ChildNodeCalls<TRequirements> = {
  readonly showSession: (
    sessionId: string,
  ) => Answer<SessionShowResult, TRequirements>;
  readonly stopSession: (input: {
    readonly expectedRevision: string;
    readonly sessionId: string;
  }) => Answer<SessionStopResult, TRequirements>;
};

/** The calls supervision makes on the Node that holds the parent; the caller supplies each record's command ID. */
export type ParentNodeCalls<TRequirements> = {
  readonly record: (
    parameters: Omit<SessionSpawnRecordParameters, "commandId">,
  ) => Answer<SessionSpawnRecordResult, TRequirements>;
  readonly showSession: (
    sessionId: string,
  ) => Answer<SessionShowResult, TRequirements>;
};

/** The calls that reach a child's Node, by the name the parent's Node recorded; none when this client has no such Node. */
export type ChildNodes<TRequirements> = (
  node: string,
) => ChildNodeCalls<TRequirements> | undefined;

type Supervised<TRequirements> = Answer<
  readonly ChildSupervision[],
  TRequirements
>;

/** One child under supervision: the parent's Node and the child as that Node recorded it. */
type Supervising<TRequirements> = {
  readonly child: SessionRemoteChild;
  readonly parent: ParentNodeCalls<TRequirements>;
  readonly parentSessionId: string;
};

const ENDED: ReadonlySet<Session["state"]> = new Set(["failed", "stopped"]);

/**
 * A cancel retries a Node that gives no reply, or a busy answer, with backoff
 * from 250 ms doubling to at most 2 s, until the fleet ask deadline (12 s,
 * D-141).
 */
const CANCEL_BACKOFF = Schedule.min([
  Schedule.exponential("250 millis"),
  Schedule.spaced("2 seconds"),
]);

const answered = <TValue>(answer: SupervisionAnswer<TValue>): boolean =>
  answer.ok || !answer.error.retryable;

/**
 * One cancel attempt: the child's state from its Node, then a stop at that
 * revision unless it has ended already. Its Node's answer, or no reply.
 */
const stopOnce = <TRequirements>(
  calls: ChildNodeCalls<TRequirements>,
  sessionId: string,
): Answer<Session, TRequirements> =>
  Effect.flatMap(calls.showSession(sessionId), (shown) => {
    if (!shown.ok) return Effect.succeed(shown);
    const { session } = shown.value;
    if (ENDED.has(session.state))
      return Effect.succeed({ ok: true as const, value: session });
    return Effect.map(
      calls.stopSession({ expectedRevision: session.revision, sessionId }),
      (stopped): SupervisionAnswer<Session> =>
        stopped.ok ? { ok: true, value: stopped.value.session } : stopped,
    );
  });

/**
 * Stops a child on its Node, retrying while that Node gives no reply or a
 * retryable refusal, until the fleet ask deadline. None: no answer by the
 * deadline, which never means stopped.
 */
export const stopChildWithinDeadline = <TRequirements>(
  calls: ChildNodeCalls<TRequirements>,
  sessionId: string,
): Effect.Effect<
  Option.Option<SupervisionAnswer<Session>>,
  never,
  TRequirements
> =>
  stopOnce(calls, sessionId).pipe(
    Effect.repeat({ schedule: CANCEL_BACKOFF, until: answered }),
    Effect.map((answer) =>
      answered(answer) ? Option.some(answer) : Option.none(),
    ),
    Effect.timeoutOrElse({
      duration: FLEET_ASK_DEADLINE_MS,
      orElse: () => Effect.succeed(Option.none()),
    }),
  );

const NO_NODE = {
  code: "node_unavailable",
  message: "This client has no Node by that name registered.",
  retryable: true,
} as const;

const silent = (
  child: SessionRemoteChild,
): Omit<ChildSupervision, "outcome"> => ({
  error: {
    code: "node_unavailable",
    message: `Node ${child.node} did not answer within ${String(FLEET_ASK_DEADLINE_MS / 1000)} seconds.`,
    retryable: true,
  },
  node: child.node,
  sessionId: child.sessionId,
});

/** Records an outcome on the parent's Node; a record the parent's Node refused comes back with its error. */
const recorded = <TRequirements>(
  { child, parent, parentSessionId }: Supervising<TRequirements>,
  change: Pick<SessionSpawnRecordParameters, "outcome" | "state">,
) =>
  parent.record({
    childSessionId: child.sessionId,
    node: child.node,
    parentSessionId,
    ...change,
  });

/** No answer by the deadline: the parent's Node marks the child orphaned, never stopped; a mark it refused leaves the child unreachable, with that refusal. */
const orphan = <TRequirements>(
  supervising: Supervising<TRequirements>,
): Effect.Effect<ChildSupervision, never, TRequirements> =>
  Effect.map(
    recorded(supervising, { outcome: "orphaned" }),
    (record): ChildSupervision =>
      record.ok
        ? {
            ...silent(supervising.child),
            outcome: "orphaned",
            ...(record.value.child.orphanedAt === undefined
              ? {}
              : { orphanedAt: record.value.child.orphanedAt }),
          }
        : {
            ...silent(supervising.child),
            error: record.error,
            outcome: "unreachable",
          },
  );

/** Its Node answered: the parent's Node reconciles an ended orphan with that state, and a refusal comes back as one. */
const replied = <TRequirements>(
  supervising: Supervising<TRequirements>,
  answer: SupervisionAnswer<Session>,
): Effect.Effect<ChildSupervision, never, TRequirements> => {
  const { child } = supervising;
  const at = { node: child.node, sessionId: child.sessionId };
  if (!answer.ok)
    return Effect.succeed({ ...at, error: answer.error, outcome: "refused" });
  const { state } = answer.value;
  if (child.state !== "orphaned" || !ENDED.has(state))
    return Effect.succeed({ ...at, outcome: "stopped", state });
  return Effect.map(
    recorded(supervising, { outcome: "reconciled", state }),
    (record): ChildSupervision =>
      record.ok
        ? { ...at, outcome: "reconciled", state }
        : { ...at, error: record.error, outcome: "refused", state },
  );
};

/** Still silent at reconciliation: the child stays orphaned since its first mark. */
const stillOrphaned = (
  child: SessionRemoteChild,
  error?: ChildSupervision["error"],
): ChildSupervision => ({
  ...silent(child),
  ...(error === undefined ? {} : { error }),
  outcome: "unreachable",
  ...(child.orphanedAt === undefined ? {} : { orphanedAt: child.orphanedAt }),
});

/**
 * Supervises each child the parent's Node recorded, among those `which`
 * keeps, at once; `each` decides one child's outcome.
 */
const superviseRecorded = <TRequirements>(
  parent: ParentNodeCalls<TRequirements>,
  parentSessionId: string,
  supervise: {
    readonly each: (
      supervising: Supervising<TRequirements>,
    ) => Effect.Effect<ChildSupervision, never, TRequirements>;
    readonly which: (child: SessionRemoteChild) => boolean;
  },
): Supervised<TRequirements> =>
  Effect.flatMap(
    parent.showSession(parentSessionId),
    (shown): Supervised<TRequirements> =>
      shown.ok
        ? Effect.forEach(
            (shown.value.remoteChildren ?? []).filter(supervise.which),
            (child) => supervise.each({ child, parent, parentSessionId }),
            { concurrency: "unbounded" },
          ).pipe(
            Effect.map((outcomes) => ({ ok: true as const, value: outcomes })),
          )
        : Effect.succeed(shown),
  );

/**
 * Cancels every child the parent has on other Nodes (D-236). The client asks
 * each child's Node to stop it, retried with backoff until the fleet ask
 * deadline; a Node that gave no answer by then has its child marked orphaned
 * on the parent's Node, with a receipt and an event, and never counted as
 * stopped. An orphan whose Node answers again with an ended state comes out
 * reconciled in the same pass.
 */
export const cancelRemoteChildren = <TRequirements>(
  parent: ParentNodeCalls<TRequirements>,
  childNodes: ChildNodes<TRequirements>,
  parentSessionId: string,
): Supervised<TRequirements> =>
  superviseRecorded(parent, parentSessionId, {
    each: (supervising) => {
      const calls = childNodes(supervising.child.node);
      if (calls === undefined) return orphan(supervising);
      return Effect.flatMap(
        stopChildWithinDeadline(calls, supervising.child.sessionId),
        Option.match({
          onNone: () => orphan(supervising),
          onSome: (answer) => replied(supervising, answer),
        }),
      );
    },
    which: () => true,
  });

/**
 * Reconciles the parent's orphaned children (D-236): for each, the client
 * reads its real state from its Node, applies the pending cancel when it
 * still runs, and clears the orphan mark with a receipt once that Node
 * reports it ended. An orphan whose Node gives no reply stays orphaned.
 */
export const reconcileRemoteChildren = <TRequirements>(
  parent: ParentNodeCalls<TRequirements>,
  childNodes: ChildNodes<TRequirements>,
  parentSessionId: string,
): Supervised<TRequirements> =>
  superviseRecorded(parent, parentSessionId, {
    each: (supervising) => {
      const { child } = supervising;
      const calls = childNodes(child.node);
      if (calls === undefined)
        return Effect.succeed(stillOrphaned(child, NO_NODE));
      return Effect.flatMap(
        stopChildWithinDeadline(calls, child.sessionId),
        Option.match({
          onNone: () => Effect.succeed(stillOrphaned(child)),
          onSome: (answer) => replied(supervising, answer),
        }),
      );
    },
    which: ({ state }) => state === "orphaned",
  });

/**
 * Links a child the client created on another Node to its parent, on the
 * Node that holds the parent (D-236): that Node lists it with the parent and
 * marks it orphaned if a later cancel gets no answer.
 */
export const linkRemoteChild = <TRequirements>(
  parent: ParentNodeCalls<TRequirements>,
  link: {
    readonly childSessionId: string;
    readonly node: string;
    readonly parentSessionId: string;
  },
): Answer<SessionSpawnRecordResult, TRequirements> =>
  parent.record({ ...link, outcome: "linked" });
