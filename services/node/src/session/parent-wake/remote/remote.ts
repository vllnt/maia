import {
  type ApprovalListResult,
  MAX_BRIDGE_STREAMS,
  type SessionAttachFrame,
  type SessionEventsListResult,
  type TurnShowResult,
} from "@maiaos/protocol";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  FiberMap,
  Option,
  Queue,
  Semaphore,
  Stream,
} from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ObservationCommitSignal } from "../../../storage/journal/index.js";
import type {
  ChildWakeDatabaseOperations,
  ChildWakeEvent,
  RemoteChildWakeEvent,
  RemoteChildWatch,
} from "../storage/index.js";

/**
 * What the parent's Node reads of a child on another Node, through that
 * Node's own operations, as the person whose ssh reaches it (D-236 amended:
 * a read, never a change).
 */
export type RemoteChildReader = {
  /** The child's pending questions and approvals. */
  readonly approvals: (
    node: string,
    childSessionId: string,
  ) => Effect.Effect<ApprovalListResult, NodeRuntimeError>;
  /** One page of the child's events after `afterSessionCursor`. */
  readonly events: (
    node: string,
    input: { readonly afterSessionCursor: string; readonly sessionId: string },
  ) => Effect.Effect<SessionEventsListResult, NodeRuntimeError>;
  /**
   * The child's live frames, which tell the parent's Node when to read; the
   * reads alone decide what the parent owes.
   */
  readonly follow: (
    node: string,
    childSessionId: string,
  ) => Stream.Stream<SessionAttachFrame, NodeRuntimeError>;
  /** One ended turn of the child, with its result. */
  readonly turn: (
    node: string,
    turnId: string,
  ) => Effect.Effect<TurnShowResult, NodeRuntimeError>;
};

/** The most bytes of a child's result or request a wake carries; a longer one ends in `…`. */
export const MAX_REMOTE_CHILD_DETAIL_BYTES = 2000;

/** A UTF-8 byte that continues a character (binary 10xxxxxx) rather than starting one. */
const continues = (byte = 0): boolean => byte >= 128 && byte < 192;

/** `text` within the bound, cut before a whole character. */
export const remoteChildDetail = (text: string): string => {
  const bytes = Buffer.from(text);
  if (bytes.byteLength <= MAX_REMOTE_CHILD_DETAIL_BYTES) return text;
  const limit = MAX_REMOTE_CHILD_DETAIL_BYTES - Buffer.byteLength("…");
  const end =
    [0, 1, 2, 3]
      .map((back) => limit - back)
      .find((at) => !continues(bytes[at])) ?? limit;
  return `${bytes.subarray(0, end).toString("utf8")}…`;
};

/** What an ended turn reports: its result, or why it failed. */
const turnDetail = (shown: TurnShowResult): string => {
  const { turn } = shown;
  if (turn.state === "completed") return turn.responseText;
  return "failureReason" in turn ? `Failure: ${turn.failureReason}` : "";
};

/** How often the parent's Node reads its children on other Nodes. */
export const REMOTE_CHILD_READ_INTERVAL = Duration.seconds(5);

type Item = SessionEventsListResult["items"][number];

/** The wake an ended turn of the child owes its parent, if the event ends one. */
const turnWakeOf = (item: Item): ChildWakeEvent | undefined => {
  if (
    item.eventType === "turn.completed" ||
    item.eventType === "turn.interrupted"
  )
    return {
      childTurnId: item.payload.turnId,
      reason: "turn",
      state: item.eventType === "turn.completed" ? "completed" : "interrupted",
    };
  if (item.eventType === "turn.failed")
    return {
      childTurnId: item.payload.turnId,
      reason: "turn",
      state:
        "state" in item.payload && item.payload.state === "outcome-unknown"
          ? "outcome-unknown"
          : "failed",
    };
  return undefined;
};

/**
 * The wakes one page of a child's events owes its parent, and the cursor the
 * next read starts after: the page's next cursor, else its last event's, else
 * the one the read sent.
 */
export const turnWakesOf = (
  page: SessionEventsListResult,
  after: string,
): { readonly cursor: string; readonly events: readonly ChildWakeEvent[] } => ({
  cursor: page.nextSessionCursor ?? page.items.at(-1)?.sessionCursor ?? after,
  events: page.items.flatMap((item) => {
    const wake = turnWakeOf(item);
    return wake === undefined ? [] : [wake];
  }),
});

/**
 * The wakes a child's pending questions and approvals owe its parent, each
 * with the text a person reads; each one wakes the parent once.
 */
export const requestWakesOf = (
  list: ApprovalListResult,
): readonly RemoteChildWakeEvent[] =>
  list.items
    .filter((approval) => approval.status === "pending")
    .map((approval) => ({
      approvalId: approval.approvalId,
      childDetail: remoteChildDetail(
        approval.questions?.map(({ question }) => question).join("\n") ??
          approval.summary,
      ),
      reason: approval.kind === "question" ? "question" : "approval",
    }));

/** Each ended turn's wake, with the result the child's Node reports for it. */
const withResults = (
  services: RemoteWakeServices,
  node: string,
  events: readonly ChildWakeEvent[],
) =>
  Effect.forEach(
    events,
    (event): Effect.Effect<RemoteChildWakeEvent, NodeRuntimeError> =>
      event.reason === "turn"
        ? Effect.map(
            services.reader.turn(node, event.childTurnId),
            (shown): RemoteChildWakeEvent => ({
              ...event,
              childDetail: remoteChildDetail(turnDetail(shown)),
            }),
          )
        : Effect.succeed(event),
  );

type RemoteWakeServices = {
  readonly database: Pick<
    ChildWakeDatabaseOperations,
    "listRemoteChildWatches" | "recordRemoteChildRead"
  >;
  readonly reader: RemoteChildReader;
};

/** Reads one child on another Node and records what it owes its parent; returns the wakes it found. */
const readChild = (services: RemoteWakeServices, watch: RemoteChildWatch) =>
  Effect.gen(function* () {
    const { childSessionId, cursor, node } = watch;
    const page = yield* services.reader.events(node, {
      afterSessionCursor: cursor,
      sessionId: childSessionId,
    });
    const requests = yield* services.reader.approvals(node, childSessionId);
    const turns = turnWakesOf(page, cursor);
    const events = [
      ...(yield* withResults(services, node, turns.events)),
      ...requestWakesOf(requests),
    ];
    yield* services.database.recordRemoteChildRead({
      cursor: turns.cursor,
      events,
      watch,
    });
    return events.length;
  }).pipe(
    Effect.catch((error: NodeRuntimeError) =>
      Effect.logWarning(
        "maia.node.remote_child_read_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["node", watch.node],
        ]),
      ).pipe(Effect.as(0)),
    ),
  );

/**
 * One read of every watched child on another Node. A Node that does not
 * answer keeps its children's cursors, so the next read finds what this one
 * missed. Returns the count of wakes the read found.
 */
export const readRemoteChildren = Effect.fn("ParentWake.readRemoteChildren")(
  function* (services: RemoteWakeServices) {
    return yield* readWatches(
      services,
      yield* services.database.listRemoteChildWatches(),
    );
  },
);

const readWatches = (
  services: RemoteWakeServices,
  watches: readonly RemoteChildWatch[],
) =>
  Effect.map(
    Effect.forEach(watches, (watch) => readChild(services, watch)),
    (found) => found.reduce((sum, count) => sum + count, 0),
  );

/**
 * Whether a frame of a child's stream calls for a read now: a new
 * subscription, which may follow a gap, a turn's end, or a question or
 * approval the child opened. The child's Node records a settled turn and a
 * new request before it streams them, so the read finds them; a turn whose
 * prompt failed may stream first, and the interval read finds it.
 */
export const callsForRead = (frame: SessionAttachFrame): boolean =>
  frame.kind === "attached" ||
  (frame.kind === "records" &&
    frame.data.records.some(
      (record) =>
        record.type === "turn.completed" ||
        (record.type === "item.started" &&
          record.item.kind === "approval_request"),
    ));

/** The code of a stream the child's Node can never serve: its bridge streams no Session. */
export const STREAMS_UNSUPPORTED_CODE = "command_not_implemented";

/**
 * The code of a stream the bridge refused for want of a free stream: a slot
 * frees once the other Node ends a stream the loop stopped.
 */
export const STREAMS_SATURATED_CODE = "saturated";

/**
 * The watches the parent's Node follows live: the last linked of each Node
 * that streams, up to the streams one bridge carries, since an older child
 * has often ended. The interval read covers the others.
 */
export const followedWatches = (
  watches: readonly RemoteChildWatch[],
  unstreamed: ReadonlySet<string> = new Set(),
): readonly RemoteChildWatch[] => {
  const counts = new Map<string, number>();
  return [...watches].reverse().filter(({ node }) => {
    const count = counts.get(node) ?? 0;
    counts.set(node, count + 1);
    return !unstreamed.has(node) && count < MAX_BRIDGE_STREAMS;
  });
};

const followKey = ({ childSessionId, node }: RemoteChildWatch) =>
  `${node}/${childSessionId}`;

/**
 * The live followers, the reader they stream through, the ring that wakes the
 * read loop, the Nodes whose bridge streams no Session, and the permit that
 * keeps one read of the watches and its sync together.
 */
type Following = {
  readonly followers: FiberMap.FiberMap<string>;
  readonly permit: Semaphore.Semaphore;
  readonly reader: RemoteChildReader;
  readonly ring: Effect.Effect<void>;
  readonly unstreamed: Set<string>;
};

/** A stream that ended with a failure but no error of the reader's: a defect. */
const brokenEnd = (node: string, cause: Cause.Cause<NodeRuntimeError>) =>
  Effect.as(
    Effect.logWarning(
      "maia.node.remote_child_follow_failed",
      new Map<string, unknown>([
        ["cause", Cause.pretty(cause)],
        ["node", node],
      ]),
    ),
    true,
  );

/**
 * A stream the reader failed: a Node whose bridge streams no Session joins
 * the unstreamed ones, which the interval read covers; a full bridge frees a
 * stream soon, so it logs at debug level.
 */
const failedEnd = (
  { unstreamed }: Following,
  node: string,
  failure: NodeRuntimeError,
): Effect.Effect<boolean> => {
  const fields = new Map<string, unknown>([
    ["code", failure.code],
    ["message", failure.message],
    ["node", node],
  ]);
  if (failure.code === STREAMS_SATURATED_CODE)
    return Effect.as(
      Effect.logDebug("maia.node.remote_child_follow_failed", fields),
      true,
    );
  if (failure.code !== STREAMS_UNSUPPORTED_CODE)
    return Effect.as(
      Effect.logWarning("maia.node.remote_child_follow_failed", fields),
      true,
    );
  unstreamed.add(node);
  return Effect.as(
    Effect.logWarning("maia.node.remote_child_follow_unsupported", fields),
    false,
  );
};

/** Logs why a stream ended and whether to follow its child again. */
const followsAgain = (
  following: Following,
  { node }: RemoteChildWatch,
  ended: Exit.Exit<void, NodeRuntimeError>,
): Effect.Effect<boolean> => {
  if (Exit.isSuccess(ended) || Cause.hasInterruptsOnly(ended.cause))
    return Effect.succeed(true);
  const failure = Option.getOrUndefined(Cause.findErrorOption(ended.cause));
  return failure === undefined
    ? brokenEnd(node, ended.cause)
    : failedEnd(following, node, failure);
};

/**
 * One stream of one child: each frame that calls for a read rings the loop,
 * and its end rings once more. Returns whether to subscribe again, after the
 * read interval.
 */
const followOnce = (following: Following, watch: RemoteChildWatch) =>
  Effect.gen(function* () {
    const { reader, ring, unstreamed } = following;
    if (unstreamed.has(watch.node)) return false;
    const ended = yield* reader.follow(watch.node, watch.childSessionId).pipe(
      Stream.filter(callsForRead),
      Stream.runForEach(() => ring),
      Effect.exit,
    );
    yield* ring;
    if (!(yield* followsAgain(following, watch, ended))) return false;
    yield* Effect.sleep(REMOTE_CHILD_READ_INTERVAL);
    return true;
  });

/**
 * Follows one child until the loop stops its follower or its Node streams no
 * Session: whatever ended a stream, a new one starts after the read interval.
 */
const followChild = (following: Following, watch: RemoteChildWatch) =>
  followOnce(following, watch).pipe(Effect.repeat({ while: (again) => again }));

/** Starts a follower for each followed watch that has none, and stops the followers of the others. */
const syncFollowers = (
  following: Following,
  watches: readonly RemoteChildWatch[],
) =>
  Effect.gen(function* () {
    const { followers, unstreamed } = following;
    const wanted = new Map(
      followedWatches(watches, unstreamed).map((watch) => [
        followKey(watch),
        watch,
      ]),
    );
    const stale = [...followers]
      .map(([key]) => key)
      .filter((key) => !wanted.has(key));
    yield* Effect.forEach(stale, (key) => FiberMap.remove(followers, key), {
      discard: true,
    });
    yield* Effect.forEach(
      wanted,
      ([key, watch]) =>
        FiberMap.run(followers, key, followChild(following, watch), {
          onlyIfMissing: true,
        }),
      { discard: true },
    );
  });

/**
 * Reads the watches and moves the followers to them under one permit, so a
 * sync from an older list never undoes a newer one.
 */
const followWatched = (services: RemoteWakeServices, following: Following) =>
  following.permit.withPermits(1)(
    services.database
      .listRemoteChildWatches()
      .pipe(Effect.tap((watches) => syncFollowers(following, watches))),
  );

/** One pass of the loop: follow the watched children, read them, and nudge the sender after a read that found a wake. */
const readPass = (
  services: RemoteWakeServices,
  following: Following,
  nudge: Effect.Effect<void>,
) =>
  followWatched(services, following).pipe(
    Effect.flatMap((watches) => readWatches(services, watches)),
    Effect.flatMap((found) => (found > 0 ? nudge : Effect.void)),
    Effect.catch((error: NodeRuntimeError) =>
      Effect.logWarning(
        "maia.node.remote_child_read_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

/**
 * Starts a follower for each child as soon as this Node links it: linking
 * commits a journal event, so the follower set moves with every commit, and
 * the new stream's start calls for the first read.
 */
const followOnCommit = (
  services: RemoteWakeServices,
  following: Following,
  commits: ObservationCommitSignal,
) =>
  Effect.forever(
    Effect.gen(function* () {
      const generation = yield* commits.generation;
      yield* followWatched(services, following).pipe(
        Effect.catch((error: NodeRuntimeError) =>
          Effect.logWarning(
            "maia.node.remote_child_watches_failed",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
      );
      yield* commits.awaitAfter(generation);
    }),
  );

/**
 * Reads the watched children on other Nodes for the life of the caller's
 * scope (row 15), at once when a child's stream calls for it and otherwise
 * every interval, and nudges the parent-wake sender after a read that found a
 * wake. A ring during a read runs one more read. The log records a failed
 * read, and the next read retries.
 */
export const startRemoteChildWakes = (
  services: RemoteWakeServices,
  nudge: Effect.Effect<void>,
  commits: ObservationCommitSignal,
): Effect.Effect<never> =>
  Effect.scoped(
    Effect.gen(function* () {
      const rings = yield* Queue.dropping<true>(1);
      const following: Following = {
        followers: yield* FiberMap.make<string>(),
        permit: yield* Semaphore.make(1),
        reader: services.reader,
        ring: Queue.offer(rings, true).pipe(Effect.asVoid),
        unstreamed: new Set(),
      };
      yield* Effect.forkScoped(followOnCommit(services, following, commits));
      return yield* Effect.forever(
        readPass(services, following, nudge).pipe(
          Effect.andThen(
            Effect.raceFirst(
              Effect.sleep(REMOTE_CHILD_READ_INTERVAL),
              Queue.take(rings),
            ),
          ),
        ),
      );
    }),
  );
