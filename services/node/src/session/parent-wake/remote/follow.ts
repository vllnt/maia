import { MAX_BRIDGE_STREAMS, type SessionAttachFrame } from "@maiaos/protocol";
import {
  Cause,
  Effect,
  Exit,
  FiberMap,
  Option,
  type Semaphore,
  Stream,
} from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { RemoteChildWatch } from "../storage/index.js";

import { REMOTE_CHILD_READ_INTERVAL, type RemoteChildReader } from "./reads.js";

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
export type Following = {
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
export const syncFollowers = (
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
