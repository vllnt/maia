import {
  type Session,
  SESSION_CHILD_ORPHANED_ERROR_CODE,
  SESSION_SPAWN_CAP_BOUNDS,
  SESSION_SPAWN_CAP_ERROR_CODES,
  type SessionListResult,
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
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import { FLEET_ASK_DEADLINE_MS } from "../fleet-events/index.js";
import { withAdmittedResumeClaim } from "../request/effect.js";

import {
  type ChildSupervision,
  type DescendantSupervision,
  NO_REPLY_CODE,
  orphanRecordOf,
  type SupervisedResumeClaim,
  type SupervisionAnswer,
  type UnansweredNode,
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

/** One page of a Session's direct children on one Node, in any state. */
type ChildrenPage = {
  readonly afterCursor?: string;
  readonly limit: number;
  readonly parentSessionId: string;
};

/** The calls supervision makes on one Node: any Node may hold a Session of the subtree, and so its children and their links. */
export type SupervisedNodeCalls<TRequirements> = ChildNodeCalls<TRequirements> &
  ParentNodeCalls<TRequirements> & {
    readonly listChildren: (
      page: ChildrenPage,
    ) => Answer<Pick<SessionListResult, "items" | "nextCursor">, TRequirements>;
  };

/** The calls that reach the Node a client registered under `name`; none for a name it has not registered. */
type NodeByName<TRequirements> = (
  name: string,
) => SupervisedNodeCalls<TRequirements> | undefined;

/** The Nodes a client reaches: every name it registered, its own Node included, and the calls that reach each. */
export type SupervisedFleet<TRequirements> = {
  readonly names: readonly string[];
  readonly node: NodeByName<TRequirements>;
};

/** A Session of the subtree and the Node that holds it. */
type Held = { readonly node: string; readonly sessionId: string };

/** A Session the walk lists the children of; `cancelling` when the pass cancels everything below it. */
type Walked = Held & { readonly cancelling: boolean };

type Supervised<TRequirements> = Answer<
  readonly DescendantSupervision[],
  TRequirements
>;

/** One child under supervision: the parent's Node and the child as that Node recorded it. */
type Supervising<TRequirements> = {
  readonly child: SessionRemoteChild;
  readonly parent: ParentNodeCalls<TRequirements>;
  readonly parentSessionId: string;
};

/**
 * One Session the walk found below `parent`: on the Node that listed it, or
 * the Node its parent's Node recorded for it. `supervising` when the
 * parent's Node recorded it, `listed` when its own Node listed it.
 */
type Found<TRequirements> = Walked & {
  readonly listed?: Session;
  readonly parent: Walked;
  readonly supervising?: Supervising<TRequirements>;
};

const ENDED: ReadonlySet<Session["state"]> = new Set(["failed", "stopped"]);

/** The children of one Session a Node lists per request; the walk reads every page. */
const CHILDREN_PAGE = 100;

/** The walk lists four Sessions' children, and four Nodes for each, at a time; a level sends four single stops at a time. */
const LIST_CONCURRENCY = 4;

/** A Node refuses a spawn deeper than this below the root of a tree, so no subtree it admitted goes further. */
const MAX_DEPTH = SESSION_SPAWN_CAP_BOUNDS.depth.maximum;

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
 * Whether a Node gave a verdict: its result, or a refusal in its own code,
 * retryable or not. No reply and a mutation whose outcome is unknown are that
 * Node's silence, never a refusal from it.
 */
const heard = <TValue>(answer: SupervisionAnswer<TValue>): boolean =>
  answer.ok ||
  (answer.error.code !== NO_REPLY_CODE &&
    answer.error.code !== "outcome_unknown");

/**
 * Stops a child on its Node, retrying while that Node gives no reply or a
 * retryable refusal, until the fleet ask deadline. At the deadline the last
 * verdict that Node gave stands: a Session that answered busy to the end is
 * refused with its Node's code. None: that Node was silent to the end, which
 * never means stopped.
 */
export const stopChildWithinDeadline = <TRequirements>(
  calls: ChildNodeCalls<TRequirements>,
  sessionId: string,
): Effect.Effect<
  Option.Option<SupervisionAnswer<Session>>,
  never,
  TRequirements
> =>
  Effect.gen(function* () {
    const last = yield* Ref.make(Option.none<SupervisionAnswer<Session>>());
    const answer = yield* stopOnce(calls, sessionId).pipe(
      Effect.tap((attempt) => Ref.set(last, Option.some(attempt))),
      Effect.repeat({ schedule: CANCEL_BACKOFF, until: answered }),
      Effect.map(Option.some),
      Effect.timeoutOrElse({
        duration: FLEET_ASK_DEADLINE_MS,
        orElse: () => Ref.get(last),
      }),
    );
    return Option.filter(answer, heard);
  });

type SupervisionError = NonNullable<ChildSupervision["error"]>;

const noReply = (node: string): SupervisionError => ({
  code: NO_REPLY_CODE,
  message: `Node ${node} did not answer within ${String(FLEET_ASK_DEADLINE_MS / 1000)} seconds.`,
  retryable: true,
});

/** A Node name the parent's Node recorded that this client has not registered: nothing to ask, so no reply. */
const unregistered = (node: string): SupervisionError => ({
  code: NO_REPLY_CODE,
  message: `Node ${node} is not registered on this client.`,
  retryable: true,
});

const silent = (
  child: SessionRemoteChild,
  error: SupervisionError = noReply(child.node),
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
  why: SupervisionError,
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
 * What a recorded child with no answer comes out as: orphaned on its
 * parent's Node, or with `kept` (an orphan a reconciliation finds silent
 * again) unreachable under its first mark.
 */
const unansweredAs =
  <TRequirements>(supervising: Supervising<TRequirements>, kept: boolean) =>
  (
    why: SupervisionError,
  ): Effect.Effect<ChildSupervision, never, TRequirements> =>
    kept
      ? Effect.succeed(stillOrphaned(supervising.child, why))
      : orphan(supervising, why);

/** One Node's answer by the fleet ask deadline; none by then is no reply. */
const within = <TValue, TRequirements>(
  node: string,
  ask: Answer<TValue, TRequirements>,
): Answer<TValue, TRequirements> =>
  Effect.timeoutOrElse(ask, {
    duration: FLEET_ASK_DEADLINE_MS,
    orElse: () => Effect.succeed({ error: noReply(node), ok: false as const }),
  });

/** Every direct child of a Session on one Node, in any state, across pages. */
const listedOn = <TRequirements>(
  calls: SupervisedNodeCalls<TRequirements>,
  page: ChildrenPage,
): Answer<readonly Session[], TRequirements> =>
  Effect.flatMap(
    calls.listChildren(page),
    (answer): Answer<readonly Session[], TRequirements> => {
      if (!answer.ok) return Effect.succeed(answer);
      const { items, nextCursor } = answer.value;
      if (nextCursor === undefined)
        return Effect.succeed({ ok: true, value: items });
      return Effect.map(
        listedOn(calls, { ...page, afterCursor: nextCursor }),
        (rest) =>
          rest.ok ? { ok: true, value: [...items, ...rest.value] } : rest,
      );
    },
  );

/**
 * The Nodes a walk asks, the children of one Session it reads per request,
 * and whether the pass reconciles: it then cancels below the root once that
 * root has ended and not before, keeps the first mark of an orphan it finds
 * silent again, and names no Session its Node lists as ended.
 */
type Walk<TRequirements> = {
  readonly fleet: SupervisedFleet<TRequirements>;
  readonly pageSize: number;
  readonly reconciling: boolean;
};

/** What each of `names` lists as the children of one Session, by the fleet ask deadline. */
const listedBy = <TRequirements>(
  { fleet, pageSize }: Walk<TRequirements>,
  names: readonly string[],
  parentSessionId: string,
) =>
  Effect.forEach(
    names,
    (name) => {
      const calls = fleet.node(name);
      return Effect.map(
        calls === undefined
          ? Effect.succeed({ error: unregistered(name), ok: false as const })
          : within(name, listedOn(calls, { limit: pageSize, parentSessionId })),
        (answer) => ({ answer, name }),
      );
    },
    { concurrency: LIST_CONCURRENCY },
  );

/** The children a Session's own Node recorded on other Nodes, or that Node when its read gave no answer; nothing from a quiet Node. */
const linkedBy = <TRequirements>(
  fleet: SupervisedFleet<TRequirements>,
  { node, sessionId: parentSessionId }: Held,
  quiet: ReadonlySet<string>,
): Effect.Effect<
  {
    readonly links: readonly Supervising<TRequirements>[];
    readonly unanswered: readonly UnansweredNode[];
  },
  never,
  TRequirements
> => {
  const holder = quiet.has(node) ? undefined : fleet.node(node);
  if (holder === undefined)
    return Effect.succeed({ links: [], unanswered: [] });
  return Effect.map(
    within(node, holder.showSession(parentSessionId)),
    (shown) => ({
      links: shown.ok
        ? (shown.value.remoteChildren ?? []).map((child) => ({
            child,
            parent: holder,
            parentSessionId,
          }))
        : [],
      unanswered: shown.ok ? [] : [{ error: shown.error, node }],
    }),
  );
};

/**
 * One child of `parent`, on the Node the pass asks for it: the Node that
 * listed it, which holds it, or with no listing the Node its parent's Node
 * recorded. A record keeps the Node name the client that spawned the child
 * registered, which this client may not have: the line and the orphan mark
 * of a recorded child carry that name, and the ask goes to `node`. The pass
 * cancels below a child when it cancels below its parent, or when the child
 * is an orphan: the cancel its Node never answered still owes a stop to
 * everything below it.
 */
const foundAs = <TRequirements>(
  parent: Walked,
  { node, sessionId }: Held,
  supervising?: Supervising<TRequirements>,
): Found<TRequirements> => ({
  cancelling: parent.cancelling || supervising?.child.state === "orphaned",
  node,
  parent,
  sessionId,
  ...(supervising === undefined ? {} : { supervising }),
});

/** Sessions listed and recorded under one parent, as one list: a child both listed and recorded is one child. */
const foundBelow = <TRequirements>(
  parent: Walked,
  listed: readonly { readonly name: string; readonly session: Session }[],
  links: readonly Supervising<TRequirements>[],
): readonly Found<TRequirements>[] => [
  ...listed.map(({ name, session }) => ({
    ...foundAs(
      parent,
      { node: name, sessionId: session.id },
      links.find(({ child }) => child.sessionId === session.id),
    ),
    listed: session,
  })),
  ...links
    .filter(({ child }) =>
      listed.every(({ session }) => session.id !== child.sessionId),
    )
    .map((supervising) => foundAs(parent, supervising.child, supervising)),
];

/**
 * The direct children of one Session: those its own Node lists under it,
 * those every other Node lists when the pass cancels below it, and those its
 * own Node recorded on other Nodes. Beside them, each Node that gave no answer.
 */
const childrenOf = <TRequirements>(
  walk: Walk<TRequirements>,
  parent: Walked,
  quiet: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    const others = parent.cancelling ? walk.fleet.names : [];
    const lists = yield* listedBy(
      walk,
      [...new Set([parent.node, ...others])].filter((name) => !quiet.has(name)),
      parent.sessionId,
    );
    const { links, unanswered } = yield* linkedBy(walk.fleet, parent, quiet);
    const listed = lists.flatMap(({ answer, name }) =>
      answer.ok ? answer.value.map((session) => ({ name, session })) : [],
    );
    const unlisted: readonly UnansweredNode[] = lists.flatMap(
      ({ answer, name }) =>
        answer.ok ? [] : [{ error: answer.error, node: name }],
    );
    return {
      children: foundBelow(parent, listed, links),
      unanswered: [...unlisted, ...unanswered],
    };
  });

/** A Session the walk refuses to go past: the pass names it, asks it nothing and walks nothing below it. */
const notWalked = <TRequirements>(
  { node, parent, sessionId }: Found<TRequirements>,
  why: string,
): DescendantSupervision => ({
  error: {
    code: SESSION_SPAWN_CAP_ERROR_CODES.depth,
    message: `Session ${sessionId} was not asked: ${why}.`,
    retryable: false,
  },
  node,
  outcome: "refused",
  parentSessionId: parent.sessionId,
  sessionId,
});

/** One stop of a child its own Node listed, at the revision listed: that Node's answer, or why it gave none. */
const stopListed = <TRequirements>(
  calls: ChildNodeCalls<TRequirements> | undefined,
  node: string,
  { id, revision }: Session,
): Effect.Effect<ChildSupervision, never, TRequirements> =>
  Effect.map(
    calls?.stopSession({ expectedRevision: revision, sessionId: id }) ??
      Effect.succeed({ error: unregistered(node), ok: false as const }),
    (stopped): ChildSupervision =>
      stopped.ok
        ? {
            node,
            outcome: "stopped",
            sessionId: id,
            state: stopped.value.session.state,
          }
        : {
            error: stopped.error,
            node,
            outcome: heard(stopped) ? "refused" : "unreachable",
            sessionId: id,
          },
  );

/**
 * One found Session's outcome; none for a Session the pass walks through
 * without a stop: one it does not cancel, or one that had ended. The pass
 * asks a child its parent's Node recorded with the retry until the fleet ask
 * deadline, once: on the Node that listed it when one did, else on the Node
 * recorded. Any other child gets one stop on the Node that listed it, four
 * of a level at a time (`stops`). With no answer by the deadline the parent's
 * Node marks the child orphaned, and an orphan a reconciliation finds silent
 * again keeps its first mark. A reconciliation asks nothing of a recorded
 * child its Node lists as ended, except an orphan, whose mark it still owes.
 */
const superviseFound = <TRequirements>(
  { fleet, reconciling }: Walk<TRequirements>,
  found: Found<TRequirements>,
  stops: Semaphore.Semaphore,
): Effect.Effect<Option.Option<ChildSupervision>, never, TRequirements> => {
  const { cancelling, listed, node, sessionId, supervising } = found;
  if (!cancelling) return Effect.succeedNone;
  const calls = fleet.node(node);
  const ended = listed !== undefined && ENDED.has(listed.state);
  if (supervising === undefined)
    return listed === undefined || ended
      ? Effect.succeedNone
      : Effect.asSome(
          Semaphore.withPermit(stops, stopListed(calls, node, listed)),
        );
  const orphaned = supervising.child.state === "orphaned";
  if (reconciling && ended && !orphaned) return Effect.succeedNone;
  const unanswered = unansweredAs(supervising, reconciling && orphaned);
  if (calls === undefined) return Effect.asSome(unanswered(unregistered(node)));
  return Effect.asSome(
    Effect.flatMap(
      stopChildWithinDeadline(calls, sessionId),
      Option.match({
        onNone: () => unanswered(noReply(node)),
        onSome: (answer) => replied(supervising, answer),
      }),
    ),
  );
};

/** A found Session's line beside the Node the pass asked for it. */
type Asked = { readonly line: DescendantSupervision; readonly node: string };

/**
 * The outcome of each Session of a level. The retried cancels run together:
 * each waits out a silent Node, so a bound would add its 12 s per group. The
 * single stops of listed children run `LIST_CONCURRENCY` at a time.
 */
const superviseLevel = <TRequirements>(
  walk: Walk<TRequirements>,
  fresh: readonly Found<TRequirements>[],
): Effect.Effect<readonly Asked[], never, TRequirements> =>
  Effect.gen(function* () {
    const stops = yield* Semaphore.make(LIST_CONCURRENCY);
    const asked = yield* Effect.forEach(
      fresh,
      (child) =>
        Effect.map(
          superviseFound(walk, child, stops),
          Option.match({
            onNone: (): Asked[] => [],
            onSome: (outcome) => [
              {
                line: { ...outcome, parentSessionId: child.parent.sessionId },
                node: child.node,
              },
            ],
          }),
        ),
      { concurrency: "unbounded" },
    );
    return asked.flat();
  });

/** One level of a subtree: the Sessions to list the children of, each Session met so far and each Node that gave no answer. */
type Level = {
  readonly depth: number;
  readonly parents: readonly Walked[];
  readonly quiet: ReadonlySet<string>;
  readonly seen: ReadonlySet<string>;
};

/** Each Node once, in the order the walk met it. */
const oncePerNode = (
  nodes: readonly UnansweredNode[],
): readonly UnansweredNode[] =>
  nodes.filter(
    ({ node }, index) =>
      nodes.findIndex((other) => other.node === node) === index,
  );

/**
 * What one level holds: each Node that gave no answer, once; the Sessions
 * the walk meets for the first time; and those it refuses to go past, a
 * Session met twice (a cycle) and one deeper than the spawn depth bound.
 */
const discoverLevel = <TRequirements>(
  walk: Walk<TRequirements>,
  { depth, parents, quiet, seen }: Level,
) =>
  Effect.gen(function* () {
    const levels = yield* Effect.forEach(
      parents,
      (parent) => childrenOf(walk, parent, quiet),
      { concurrency: LIST_CONCURRENCY },
    );
    const found = levels.flatMap(({ children }) => children);
    const first = found.filter(
      ({ sessionId }, index) =>
        !seen.has(sessionId) &&
        found.findIndex((other) => other.sessionId === sessionId) === index,
    );
    const tooDeep = depth > MAX_DEPTH;
    return {
      fresh: tooDeep ? [] : first,
      refused: [
        ...found
          .filter((child) => !first.includes(child))
          .map((child) => notWalked(child, "this subtree holds it twice")),
        ...(tooDeep ? first : []).map((child) =>
          notWalked(child, `it is more than ${String(MAX_DEPTH)} spawns down`),
        ),
      ],
      unanswered: oncePerNode(levels.flatMap((level) => level.unanswered)),
    };
  });

/** The Nodes the next level lists and reads no more: those that gave no answer to a listing, a read or a cancel, by the name the pass asked them under. */
const quietAfter = (
  quiet: ReadonlySet<string>,
  unanswered: readonly UnansweredNode[],
  asked: readonly Asked[],
): ReadonlySet<string> =>
  new Set([
    ...quiet,
    ...unanswered.map(({ node }) => node),
    ...asked.flatMap(({ line, node }) =>
      "outcome" in line &&
      line.outcome !== "orphaned" &&
      line.outcome !== "unreachable"
        ? []
        : [node],
    ),
  ]);

/**
 * Supervises a subtree level by level (D-389): the walk lists the children
 * of a level once that level has its outcomes, so a stopped Session spawns
 * no more below it. It names a Node that gave no answer once and lists and
 * reads it no more, and it goes past no Session `discoverLevel` refused, so
 * it ends.
 */
const walkLevel = <TRequirements>(
  walk: Walk<TRequirements>,
  level: Level,
): Effect.Effect<readonly DescendantSupervision[], never, TRequirements> =>
  Effect.gen(function* () {
    if (level.parents.length === 0) return [];
    const { fresh, refused, unanswered } = yield* discoverLevel(walk, level);
    const asked = yield* superviseLevel(walk, fresh);
    const below = yield* walkLevel(walk, {
      depth: level.depth + 1,
      parents: fresh,
      quiet: quietAfter(level.quiet, unanswered, asked),
      seen: new Set([...level.seen, ...fresh.map((child) => child.sessionId)]),
    });
    const outcomes = asked.map(({ line }) => line);
    return [...unanswered, ...outcomes, ...refused, ...below];
  });

/**
 * Walks the subtree below `root`, once the Node that holds it shows it: a
 * refusal of that read refuses the whole pass. A cancel stops everything
 * below `root`; a reconciliation does once `root` has ended, since nothing
 * below an ended Session may run, whatever marks its Node recorded.
 */
const superviseSubtree = <TRequirements>(
  walk: Walk<TRequirements>,
  root: Held,
): Supervised<TRequirements> =>
  Effect.flatMap(
    walk.fleet.node(root.node)?.showSession(root.sessionId) ??
      Effect.succeed({ error: unregistered(root.node), ok: false as const }),
    (shown): Supervised<TRequirements> =>
      shown.ok
        ? Effect.map(
            walkLevel(walk, {
              depth: 1,
              parents: [
                {
                  ...root,
                  cancelling:
                    !walk.reconciling || ENDED.has(shown.value.session.state),
                },
              ],
              quiet: new Set(),
              seen: new Set([root.sessionId]),
            }),
            (value) => ({ ok: true as const, value }),
          )
        : Effect.succeed(shown),
  );

/**
 * Cancels every Session below `root`, at any depth and on every Node
 * (D-236, D-389); `root` has stopped already. The pass asks a child its
 * parent's Node recorded on another Node with retries and backoff until the
 * fleet ask deadline, and the child gets no other ask: on the Node that
 * lists it, or with no listing on the Node recorded. With no answer by then
 * the parent's Node marks the child orphaned, with a receipt and an event, and the pass never counts
 * it as stopped. An orphan whose Node answers again with an ended state comes
 * out reconciled in the same pass. Any other child that has not ended gets
 * one stop on the Node that listed it. The pass names no Session that had
 * ended, and still walks that Session's own children.
 */
export const cancelSubtree = <TRequirements>(
  fleet: SupervisedFleet<TRequirements>,
  root: Held,
  pageSize: number = CHILDREN_PAGE,
): Supervised<TRequirements> =>
  superviseSubtree({ fleet, pageSize, reconciling: false }, root);

/**
 * Reconciles the subtree below `root`, at any depth (D-236, D-389). Once
 * `root` has ended the pass asks every Node again, as `cancelSubtree` does,
 * and trusts no record of an earlier cancel (D-405): a Session that refused its
 * stop, or one a Node that went silent mid-walk left running, gets its stop
 * now, and the pass names one that still gives no verdict. It sends no stop to a
 * Session that had ended and names none, so a pass over a subtree that has
 * all stopped returns nothing. For each orphan, the client reads its real
 * state from its Node, applies the pending cancel when it still runs, and
 * clears the orphan mark on its parent's Node with a receipt once that Node
 * reports it ended. An orphan whose Node gives no reply stays orphaned.
 * Below a `root` that still runs the pass cancels below an orphan alone,
 * which the cancel that orphaned it never reached; elsewhere it follows each
 * Session to the Node that holds it, where its children and their orphan
 * marks are.
 */
export const reconcileSubtree = <TRequirements>(
  fleet: SupervisedFleet<TRequirements>,
  root: Held,
  pageSize: number = CHILDREN_PAGE,
): Supervised<TRequirements> =>
  superviseSubtree({ fleet, pageSize, reconciling: true }, root);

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

/** A resume as `resumeSupervised` sends it: no parent claim but the one it made. */
export type SupervisedResume = Omit<ResumeRequest, "parent"> & {
  readonly parent?: SupervisedResumeClaim;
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
    parameters: SupervisedResume,
  ) => Answer<TResult, TRequirements>;
  readonly showSession: (
    sessionId: string,
  ) => Answer<SessionShowResult, TRequirements>;
};

/** Marks a claim as made here, after the wait for reconciliation: the one place a `SupervisedResumeClaim` comes from. */
const supervisedClaimOf = (
  claim: NonNullable<SessionResumeParameters["parent"]>,
): SupervisedResumeClaim => claim as SupervisedResumeClaim;

/**
 * Resumes a Session, and is the one place a client attaches a parent claim to
 * a resume (D-236, D-336). A Node refuses an ended child's resume without
 * that claim, so every resume of an ended child passes here: it waits for
 * reconciliation (`requireReconciled`), then carries `claim`. It drops any
 * claim in `parameters`, so a caller's own never skips the wait, and no
 * client method takes a claim this function did not mark. The request
 * boundary admits the marked claim for this resume alone, while it leaves. A
 * Session with no parent, one still live, or one its Node does not show
 * resumes with no claim, and that Node decides.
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
    if (claim.value === undefined)
      return yield* calls.resumeSession(parameters);
    return yield* withAdmittedResumeClaim(
      supervisedClaimOf(claim.value),
      parameters.sessionId,
      (parent) => calls.resumeSession({ ...parameters, parent }),
    );
  });
