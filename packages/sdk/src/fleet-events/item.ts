import type { EventEnvelope, EventsWatchSubscribe } from "@maiaos/protocol";

import type { StreamRelay } from "../stream/index.js";

/**
 * The public journal kinds of the fleet stream: Session status, turn state
 * (a Session's activity), how a coding Session's worktree setup and teardown
 * ended, inbox items (approvals and questions that wait for a person),
 * goal-drift states (D-353) and Node health.
 */
export const FLEET_EVENT_KINDS = [
  "approval.requested",
  "approval.resolved",
  "drift.raised",
  "drift.settled",
  "interaction.answered",
  "interaction.cancelled",
  "interaction.created",
  "node.memory.changed",
  "node.started",
  "node.stopping",
  "session.activity.changed",
  "session.setup.completed",
  "session.status.changed",
  "session.teardown.completed",
] as const;

/** A Node that sends no frame for this long shows `unknown` (the fleet ask deadline, D-141). */
export const FLEET_ASK_DEADLINE_MS = 12_000;

/** The `events.watch` subscribe message without its credential. */
export type FleetSubscribe = Omit<EventsWatchSubscribe, "authentication">;

export type FleetNode = {
  /** The caller's name for this Node, unique in the fleet; every item of the stream carries it. */
  readonly node: string;
  /** The Node's `events.watch` relay; it adds the credential that Node scoped to this client. */
  readonly relay: StreamRelay<FleetSubscribe>;
};

/**
 * Why events may be missing or repeated. `pruned`, `cursor_expired` and
 * `position_pruned`: the journal expired events the stream had not read.
 * `epoch_changed` and `position_ahead`: the Node replaced its journal, so earlier
 * positions mean nothing. `restarted`: the stream began again from the oldest
 * retained event, after a Node refused its cursor or its buffer overflowed.
 */
export type FleetGapReason =
  | "cursor_expired"
  | "epoch_changed"
  | "position_ahead"
  | "position_pruned"
  | "pruned"
  | "restarted";

/** What the merged stream yields, each item tagged with its Node. */
export type FleetStreamItem =
  | {
      readonly event: EventEnvelope;
      readonly kind: "event";
      readonly node: string;
    }
  | {
      readonly kind: "gap";
      readonly node: string;
      readonly reason: FleetGapReason;
    }
  | {
      readonly kind: "node";
      readonly node: string;
      readonly state: "live" | "unknown";
    };
