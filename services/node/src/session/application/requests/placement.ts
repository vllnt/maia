import type {
  SessionPlacementShowParameters,
  SessionPlacementShowResult,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";
import { constUndefined, identity } from "effect/Function";

import type { ExecutorRegistry } from "../../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  toProtocolError,
} from "../../../runtime/errors/index.js";
import type { HostPlacement } from "../../admission/index.js";

/**
 * What a placement read needs of the Node's ledger. This type restates the
 * shape instead of importing the database type, which keeps a placement read
 * a leaf of the module graph.
 */
type PlacementLedger = {
  readonly accounts: number;
  readonly activeSessions: number;
  readonly login: SessionPlacementShowResult["login"];
  readonly maximumActiveSessions: number;
  readonly refusal?: NodeRuntimeError;
};

/** What a placement read needs: the Node's ledger, its executors and its host. */
export type PlacementServices = {
  readonly database: {
    readonly readPlacement: (input: {
      readonly executor: string;
      readonly recordedAt: string;
    }) => Effect.Effect<PlacementLedger, NodeRuntimeError>;
  };
  readonly executors?: ExecutorRegistry<{
    readonly requireUsable?: (
      access: "read",
    ) => Effect.Effect<void, NodeRuntimeError>;
  }>;
  /** The host check a create passes, as an answer; absent when the Node reads no host. */
  readonly hostPlacement?: Effect.Effect<HostPlacement>;
};

/**
 * Whether the Node can run the executor at all, as the error a create fails
 * with: registered, with an adapter that finds its tool usable.
 */
const executorRefusal = (
  executors: PlacementServices["executors"],
  executor: string,
): Effect.Effect<NodeRuntimeError | undefined> => {
  const usable =
    executors === undefined
      ? Effect.fail(
          makeNodeRuntimeError(
            "command_not_implemented",
            "This Node has no executor registry.",
          ),
        )
      : executors
          .runtime(executor)
          .pipe(
            Effect.flatMap(
              (runtime) => runtime.requireUsable?.("read") ?? Effect.void,
            ),
          );
  return usable.pipe(
    Effect.match({ onFailure: identity, onSuccess: constUndefined }),
  );
};

/**
 * What a refusal says as fields: the code, saturation and resource a client
 * reads on the error a create fails with, and the figures of its limit. The
 * sentence stays in `reason`.
 */
const refusalOf = (
  error: NodeRuntimeError,
): NonNullable<SessionPlacementShowResult["refusal"]> => {
  const { message: _, retryable: __, ...named } = toProtocolError(error);
  return { ...named, ...error.limit };
};

type PlacementReadings = {
  readonly executor: string;
  readonly host: HostPlacement;
  readonly ledger: PlacementLedger;
  readonly observedAt: string;
  readonly registered: boolean;
};

/** The answer from what the reads found, and the first refusal among them. */
const placementOf = (
  found: PlacementReadings,
  refused: NodeRuntimeError | undefined,
): SessionPlacementShowResult => {
  const { executor, host, ledger, observedAt, registered } = found;
  return {
    capacity: {
      activeSessions: ledger.activeSessions,
      ...(host.facts === undefined
        ? {}
        : { host: { ...host.facts, observedAt } }),
      maximumActiveSessions: ledger.maximumActiveSessions,
    },
    executor: { accounts: ledger.accounts, id: executor, registered },
    login: ledger.login,
    method: "session.placement.show",
    ready: refused === undefined,
    ...(refused === undefined
      ? {}
      : { reason: refused.message, refusal: refusalOf(refused) }),
  };
};

/**
 * What this Node says of taking one more Session of an executor: its
 * accounts and sign-in, its room and its host. The Node places nothing and
 * writes nothing; the person reads the answer and picks the Node. A preview
 * that says not ready gives the refusal a create would give.
 */
export const showPlacement = Effect.fn("Session.showPlacement")(function* (
  services: PlacementServices,
  { executor }: SessionPlacementShowParameters,
): Effect.fn.Return<SessionPlacementShowResult, NodeRuntimeError> {
  const observedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
  const host =
    services.hostPlacement === undefined ? {} : yield* services.hostPlacement;
  const unusable = yield* executorRefusal(services.executors, executor);
  const ledger = yield* services.database.readPlacement({
    executor,
    recordedAt: observedAt,
  });
  const registered =
    services.executors?.registrations.some(({ id }) => id === executor) ===
    true;
  return placementOf(
    { executor, host, ledger, observedAt, registered },
    host.refusal ?? unusable ?? ledger.refusal,
  );
});
