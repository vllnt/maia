import {
  type Session,
  SESSION_CHILD_ORPHANED_ERROR_CODE,
  type SessionRemoteChild,
  type SessionResumeParameters,
  type SessionResumeResult,
  type SessionShowResult,
  type SessionSpawnRecordParameters,
  type SessionSpawnRecordResult,
  type SessionStopResult,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { FLEET_ASK_DEADLINE_MS } from "../fleet-events/index.js";

import {
  type ChildSupervision,
  orphanRecordOf,
  type SupervisionAnswer,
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

/**
 * Whether a Node answered. A refusal is an answer; no reply, a retryable
 * refusal and a mutation whose outcome is unknown (the client lost its reply) are
 * not, so the cancel asks again and never stops on a guess.
 */
const answered = <TValue>(answer: SupervisionAnswer<TValue>): boolean =>
  answer.ok ||
  (!answer.error.retryable && answer.error.code !== "outcome_unknown");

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

type SupervisionError = NonNullable<ChildSupervision["error"]>;

const noReply = (child: SessionRemoteChild): SupervisionError => ({
  code: "node_unavailable",
  message: `Node ${child.node} did not answer within ${String(FLEET_ASK_DEADLINE_MS / 1000)} seconds.`,
  retryable: true,
});

/** A Node name the parent's Node recorded that this client has not registered: nothing to ask, so no reply. */
const unregistered = (child: SessionRemoteChild): SupervisionError => ({
  code: "node_unavailable",
  message: `Node ${child.node} is not registered on this client.`,
  retryable: true,
});

const silent = (
  child: SessionRemoteChild,
  error: SupervisionError = noReply(child),
): Omit<ChildSupervision, "outcome"> => ({
  error,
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
  why: SupervisionError = noReply(supervising.child),
): Effect.Effect<ChildSupervision, never, TRequirements> =>
  Effect.map(
    recorded(supervising, { outcome: "orphaned" }),
    (record): ChildSupervision =>
      record.ok
        ? {
            ...silent(supervising.child, why),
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
  error?: SupervisionError,
): ChildSupervision => ({
  ...silent(child, error),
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
      if (calls === undefined)
        return orphan(supervising, unregistered(supervising.child));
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
        return Effect.succeed(stillOrphaned(child, unregistered(child)));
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

/** What each Node this client reaches answered to a `session.show` of a child's parent. */
type ParentShows<TRequirements> = (
  parentSessionId: string,
) => Answer<
  readonly SupervisionAnswer<Pick<SessionShowResult, "remoteChildren">>[],
  TRequirements
>;

/** The refusal of an orphan's resume: it names the child's Node and its parent. */
const orphaned = (
  id: string,
  parentSessionId: string,
  { node, orphanedAt }: NonNullable<ReturnType<typeof orphanRecordOf>>,
) => ({
  error: {
    code: SESSION_CHILD_ORPHANED_ERROR_CODE,
    message: `Session ${id} is orphaned on Node ${node} since ${orphanedAt ?? "-"}: its parent's cancel got no answer. Reconcile its parent, ${parentSessionId}, once that Node answers.`,
    retryable: false,
  },
  ok: false as const,
});

/**
 * A resume of an ended child on its parent's behalf waits for
 * reconciliation (D-236): refused while the Node that holds the parent, among
 * the answers `parentShows` reads from every Node this client reaches, marks
 * the child orphaned. It fails closed: while no Node shows the parent and one
 * gave no answer, that Node may hold the mark, so its error refuses the
 * resume. A child with no parent, or one still live, needs no read. The
 * child's own Node cannot hold the mark, so `resumeSupervised` asks this
 * before every resume that carries a parent claim.
 */
export const requireReconciled = <TRequirements>(
  parentShows: ParentShows<TRequirements>,
  {
    id,
    parentSessionId,
    state,
  }: Pick<Session, "id" | "parentSessionId" | "state">,
): Answer<void, TRequirements> => {
  if (parentSessionId === undefined || !ENDED.has(state))
    return Effect.succeed({ ok: true, value: undefined });
  return Effect.map(parentShows(parentSessionId), (answers) => {
    if (!answers.ok) return answers;
    const shown = answers.value.flatMap((answer) =>
      answer.ok ? [answer.value] : [],
    );
    const silent = answers.value.find((answer) => !answered(answer));
    if (shown.length === 0 && silent?.ok === false)
      return {
        error: {
          ...silent.error,
          message: `Session ${id} cannot resume before a Node that may hold its parent, ${parentSessionId}, answers: ${silent.error.message}`,
        },
        ok: false,
      };
    const orphan = orphanRecordOf(shown, id);
    if (orphan === undefined) return { ok: true, value: undefined };
    return orphaned(id, parentSessionId, orphan);
  });
};

/** A resume as a client asks it; its transport may supply the command ID. */
export type ResumeRequest = Omit<SessionResumeParameters, "commandId"> & {
  readonly commandId?: string;
};

/**
 * The calls a resume makes: on the Node that holds the Session, and on every
 * Node this client reaches for its parent. `TResult` is the resume's result
 * as the caller's transport types it.
 */
export type ResumeCalls<TRequirements, TResult = SessionResumeResult> = {
  /**
   * What an ended child carries of its parent (D-336): the parent, and its
   * children on every Node but the child's. None sends no claim, and the
   * child's Node then refuses the resume.
   */
  readonly claim: (
    child: Session,
  ) => Answer<SessionResumeParameters["parent"], TRequirements>;
  readonly parentShows: ParentShows<TRequirements>;
  readonly resumeSession: (
    parameters: ResumeRequest,
  ) => Answer<TResult, TRequirements>;
  readonly showSession: (
    sessionId: string,
  ) => Answer<SessionShowResult, TRequirements>;
};

/**
 * Resumes a Session, and is the one place a client attaches a parent claim to
 * a resume (D-236, D-336). A Node refuses an ended child's resume without
 * that claim, so every resume of an ended child passes here: it waits for
 * reconciliation (`requireReconciled`), then carries `claim`. It drops any
 * claim in `parameters`, so a caller's own never skips the wait. A Session
 * with no parent, one still live, or one its Node does not show resumes with
 * no claim, and that Node decides.
 */
export const resumeSupervised = <TRequirements, TResult = SessionResumeResult>(
  calls: ResumeCalls<TRequirements, TResult>,
  { parent: _dropped, ...parameters }: ResumeRequest,
): Answer<TResult, TRequirements> =>
  Effect.gen(function* () {
    const shown = yield* calls.showSession(parameters.sessionId);
    const child = shown.ok ? shown.value.session : undefined;
    if (child?.parentSessionId === undefined || !ENDED.has(child.state))
      return yield* calls.resumeSession(parameters);
    const reconciled = yield* requireReconciled(calls.parentShows, child);
    if (!reconciled.ok) return reconciled;
    const claim = yield* calls.claim(child);
    if (!claim.ok) return claim;
    return yield* calls.resumeSession({
      ...parameters,
      ...(claim.value === undefined ? {} : { parent: claim.value }),
    });
  });
