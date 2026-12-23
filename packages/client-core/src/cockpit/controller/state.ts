import type { SessionStopResult } from "@maiaos/sdk";
import {
  Clock,
  Effect,
  type Semaphore,
  type Stream,
  SubscriptionRef,
} from "effect";

import type { NodeRegistry } from "../../node-registry/index.js";
import type {
  CockpitClient,
  CockpitError,
  CockpitErrorReason,
} from "../client/index.js";
import {
  type AttentionItem,
  deriveAttention,
  emptyPortfolioIndex,
  type PortfolioIndex,
  type PortfolioLimits,
  type SessionRuntime,
} from "../portfolio/index.js";

/**
 * Everything the cockpit shows, from one Node. `runtimeCoverage` is
 * `partial` when the Node reported its observation cap, so a missing
 * runtime row is not proof that a Session is idle.
 */
export type CockpitState = {
  readonly attention: readonly AttentionItem[];
  readonly error?: CockpitErrorReason;
  readonly index: PortfolioIndex;
  /** When a whole-Node read last succeeded, in `Clock` milliseconds. */
  readonly lastReadAt?: number;
  readonly observedAt?: string;
  /**
   * The rows may lack records, so counts are lower bounds: the Node has not
   * answered yet, or it capped what it returned.
   */
  readonly partial: boolean;
  readonly runtimeCoverage: "complete" | "partial";
  readonly runtimes: ReadonlyMap<string, SessionRuntime>;
  /** The latest whole-Node read failed, so the rows may be older than the Node. */
  readonly stale: boolean;
  readonly status: "error" | "loading" | "ready";
  /** Increments on every published change, for cheap view memoization. */
  readonly version: number;
};

export type CockpitDependencies = {
  readonly client: CockpitClient;
  /** The answering Node process instance, from `node.status`. */
  readonly instance: Effect.Effect<string, CockpitError>;
  readonly limits?: PortfolioLimits;
  readonly nodeId: string;
  readonly registry: NodeRegistry;
};

/** The dependencies with the gate that admits one whole-Node load at a time. */
export type Link = CockpitDependencies & {
  readonly loads: Semaphore.Semaphore;
};

/** Session lifecycle actions the cockpit runs at a revision a person saw. */
export type LifecycleAction = "archive" | "resume" | "stop";

/** One lifecycle action bound to the exact Session revision a person saw. */
export type LifecycleRequest = {
  readonly action: LifecycleAction;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** What every lifecycle answer shares: the Session after it and its receipt. */
export type LifecycleResult = Pick<
  SessionStopResult,
  "delivery" | "receipt" | "session"
>;

export type Cockpit = {
  readonly changes: Stream.Stream<CockpitState>;
  readonly current: Effect.Effect<CockpitState>;
  /**
   * Runs a lifecycle action. After `outcome_unknown`, call again with the
   * same request: the Node answers the original command, never a second one.
   */
  readonly lifecycle: (
    request: LifecycleRequest,
  ) => Effect.Effect<LifecycleResult, CockpitError>;
  /** Prepares a lifecycle action at the revision the cockpit shows now. */
  readonly prepareLifecycle: (
    action: LifecycleAction,
    sessionId: string,
  ) => Effect.Effect<LifecycleRequest, CockpitError>;
  /** One load attempt, for a person who asks again; a failure stays shown. */
  readonly reload: Effect.Effect<void>;
};

export type Ref = SubscriptionRef.SubscriptionRef<CockpitState>;

export const initialState = (nodeId: string): CockpitState => ({
  attention: [],
  index: emptyPortfolioIndex(nodeId),
  partial: true,
  runtimeCoverage: "complete",
  runtimes: new Map(),
  stale: false,
  status: "loading",
  version: 0,
});

/** Every change recomputes attention and coverage from the same index and runtimes. */
export const publish = (
  ref: Ref,
  change: (state: CockpitState) => CockpitState,
) =>
  SubscriptionRef.update(ref, (state) => {
    const next = change(state);
    return {
      ...next,
      attention: deriveAttention(
        next.index.sessions.values(),
        next.index.attention,
      ),
      partial:
        next.lastReadAt === undefined ||
        next.index.coverage === "truncated" ||
        next.runtimeCoverage === "partial",
      version: state.version + 1,
    };
  });

/** The Node answered a whole-Node read. */
export const readNow = Effect.map(Clock.currentTimeMillis, (lastReadAt) => ({
  lastReadAt,
  stale: false,
}));
