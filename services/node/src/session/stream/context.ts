import type {
  FailureDetail,
  SessionStreamRecord,
  SessionTurnStatus,
} from "@maiaos/protocol";
import {
  type Cause,
  Data,
  type Effect,
  Metric,
  type Queue,
  type Scope,
} from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { SessionStreamDatabaseOperations } from "./database-operations.js";
import type {
  SessionItemSink,
  SessionStreamPosition,
  SessionStreamState,
} from "./state/index.js";

/** One active Session's writer: the scheduler reports turns, the adapter items. */
export type SessionStreamIngest = {
  readonly items: SessionItemSink;
  /**
   * Ends once every item this ingest still derives from a reported one is in
   * the stream; a turn's owner waits for it before it completes the turn.
   */
  readonly settled?: Effect.Effect<void>;
  readonly turnCompleted: (
    status: SessionTurnStatus,
    failure?: FailureDetail,
  ) => void;
  readonly turnStarted: (turnId: string) => void;
  /**
   * Closes the open items of a turn whose agent process ended, with what they
   * streamed, and leaves the turn open: it continues as itself.
   */
  readonly turnSuspended: () => void;
};

/** An attachment fell further behind than its queue bounds allow. */
export class SessionAttachOverflow extends Data.TaggedError(
  "SessionAttachOverflow",
) {}

export type QueuedRecord = {
  readonly bytes: number;
  readonly record: SessionStreamRecord;
};

export type Subscriber = {
  bytes: number;
  readonly queue: Queue.Queue<QueuedRecord, Cause.Done | SessionAttachOverflow>;
};

export type Entry = {
  ingests: number;
  readonly state: SessionStreamState;
  readonly subscribers: Set<Subscriber>;
};

export type SessionStreamCatchUp = {
  readonly mode: "replay" | "snapshot";
  readonly records: readonly SessionStreamRecord[];
};

/** One attachment: the position it synchronizes to, its catch-up and its live records. */
export type SessionStreamAttachment = {
  /**
   * Records after `afterSequence` up to the position, or, without a cursor or
   * past the replay bounds, a bounded snapshot the client restarts from.
   */
  readonly catchUp: (
    afterSequence?: number,
  ) => Effect.Effect<SessionStreamCatchUp, NodeRuntimeError>;
  readonly position: SessionStreamPosition;
  /** The next 1 to 64 live records after the position, in sequence order. */
  readonly take: Effect.Effect<
    readonly SessionStreamRecord[],
    Cause.Done | SessionAttachOverflow
  >;
};

export type SessionStreamHub = {
  readonly attach: (
    sessionId: string,
  ) => Effect.Effect<SessionStreamAttachment, NodeRuntimeError, Scope.Scope>;
  /** The Node instance that assigns sequences; a new epoch means a restart. */
  readonly epoch: string;
  /**
   * With `worktree`, the Session's working directory, the ingest also
   * reports the HTML pages the agent writes there.
   */
  readonly openIngest: (
    sessionId: string,
    worktree?: string,
  ) => Effect.Effect<SessionStreamIngest, NodeRuntimeError, Scope.Scope>;
  /**
   * Settles the turns the stop cut that the start did not continue. Call it
   * once the start has continued the turns it may, before any Session runs.
   */
  readonly settleCut: Effect.Effect<void, NodeRuntimeError>;
};

export type SessionStreamStore = Pick<
  SessionStreamDatabaseOperations,
  | "appendSessionStreamRecords"
  | "listSessionStreamRecords"
  | "listSessionStreamTail"
  | "measureSessionStreamRange"
  | "readSessionStreamHead"
  | "readSessionStreamItemStarts"
  | "settleDanglingSessionStreams"
>;

export const durableCommits = Metric.counter(
  "maia_node_session_stream_durable_commits_total",
);
export const durableDrops = Metric.counter(
  "maia_node_session_stream_durable_drops_total",
);
export const attachOverflows = Metric.counter(
  "maia_node_session_stream_attach_overflows_total",
);

export const recordBytes = (record: SessionStreamRecord): number =>
  Buffer.byteLength(JSON.stringify(record), "utf8");

export const uniqueBySequence = (
  records: readonly SessionStreamRecord[],
): SessionStreamRecord[] =>
  [
    ...new Map(records.map((record) => [record.sequence, record])).values(),
  ].sort((left, right) => left.sequence - right.sequence);

export type HubContext = {
  readonly durableWake: Queue.Queue<true>;
  readonly entries: Map<string, Entry>;
  readonly epoch: string;
  /** Consecutive durable commits that failed for every Session; it slows retries. */
  readonly failures: { count: number };
  /** The last sequence each Session used in this epoch, kept after its entry retires. */
  readonly lastAssigned: Map<string, number>;
  readonly liveWake: Queue.Queue<true>;
  readonly now: () => string;
  readonly pendingLive: Set<Entry>;
  /** Turns a stop cut whose journal turn stays open: the next start of one is its resume. */
  readonly resumable: Set<string>;
  /** Whether the Node is stopping: an ingest it ends leaves its turn open. */
  readonly stopping: Effect.Effect<boolean>;
  readonly store: SessionStreamStore;
};
