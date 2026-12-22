import { randomUUID } from "node:crypto";

import {
  type PortLease,
  portLeaseListResultSchema,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Duration, Effect, Schedule, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { CurrentNodeSettings } from "../settings/index.js";

import { type PortProbe, systemPortProbe } from "./bind-probe.js";
import type {
  PortLeaseActor,
  PortLeaseRequest,
  PortLeaseResult,
} from "./store/index.js";
import type { PortLeaseStore } from "./store/index.js";
import {
  BROWSER_BLOCKED_PORTS,
  parsePortLeaseRange,
  portLeasePolicy,
  type PortLeaseRange,
} from "./store/index.js";

type AcquireRequest = Extract<
  PortLeaseRequest,
  { readonly method: "port.lease.acquire" }
>;
type ListRequest = Extract<
  PortLeaseRequest,
  { readonly method: "port.lease.list" }
>;

/** Advisory port leases: grants, renewals, releases, reads and automatic endings. */
export type PortLeaseService = {
  readonly execute: (
    actor: PortLeaseActor,
    request: PortLeaseRequest,
  ) => Effect.Effect<PortLeaseResult, NodeRuntimeError>;
  /** Ports a Session holds now, for its launch environment; never fails a launch. */
  readonly leasedPorts: (sessionId: string) => Effect.Effect<readonly number[]>;
  /** Node start: ends expired leases and leases of gone or ended Sessions. */
  readonly reconcileAtStart: Effect.Effect<void>;
  /** After a Session runtime's scope closed: ends its leases if the Session ended. */
  readonly releaseEndedSession: (sessionId: string) => Effect.Effect<void>;
  /**
   * On the Effect clock until its scope closes: expires unrenewed leases and
   * ends leases of ended Sessions that hold no runtime slot (`liveSessions`),
   * for a Session that stopped without a live runtime to release them.
   */
  readonly runReconciliation: (
    liveSessions: Effect.Effect<ReadonlySet<string>>,
  ) => Effect.Effect<never>;
};

export type PortLeaseServiceInput = {
  readonly makeLeaseId?: () => string;
  readonly probe: PortProbe;
  /** Absent when the configured range is invalid; each request then names the variable to fix. */
  readonly range?: PortLeaseRange;
  readonly reconcileIntervalMilliseconds?: number;
  readonly store: PortLeaseStore;
  readonly ttlMilliseconds?: number;
};

type Context = Required<Omit<PortLeaseServiceInput, "range">> & {
  readonly acquireLock: Semaphore.Semaphore;
  readonly range?: PortLeaseRange;
};

const logged =
  (event: string, sessionId?: string) =>
  (error: NodeRuntimeError): Effect.Effect<void> =>
    Effect.logWarning(
      `maia.node.${event}`,
      new Map<string, unknown>([
        ["code", error.code],
        ...(sessionId === undefined ? [] : [["sessionId", sessionId] as const]),
      ]),
    );

/**
 * Expiry before a request is housekeeping: when it cannot commit, the Node
 * logs it and the request still runs, so one bad ending never blocks a release.
 */
const expireBestEffort = (context: Context): Effect.Effect<void> =>
  context.store.expire.pipe(
    Effect.asVoid,
    Effect.catch(logged("port_lease_expiry_failed")),
  );

const requireRange = (
  range: PortLeaseRange | undefined,
): Effect.Effect<PortLeaseRange, NodeRuntimeError> =>
  range === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Node's port range (node.port_range in config.toml) is invalid; use <start>-<end> within 1024-65535.",
        ),
      )
    : Effect.succeed(range);

/**
 * The preferred port first when inside the range, unleased and not blocked
 * by browsers, then the rest of the range in order.
 */
const candidatesFor = (
  range: PortLeaseRange,
  held: ReadonlySet<number>,
  preferred: number | undefined,
): readonly number[] => {
  const usable = (port: number): boolean =>
    port >= range.start &&
    port <= range.end &&
    !held.has(port) &&
    !BROWSER_BLOCKED_PORTS.has(port);
  const ordered = Array.from(
    { length: range.end - range.start + 1 },
    (_, index) => range.start + index,
  ).filter((port) => usable(port) && port !== preferred);
  return preferred !== undefined && usable(preferred)
    ? [preferred, ...ordered]
    : ordered;
};

type Selection = { readonly free: readonly number[]; readonly probed: number };

/** Probes candidates in order until `count` of them bind freely or the probe budget runs out. */
const selectFreePorts = (
  probe: PortProbe,
  candidates: readonly number[],
  count: number,
): Effect.Effect<Selection> =>
  Effect.reduce(
    candidates.slice(0, portLeasePolicy.maximumProbesPerAcquire),
    (): Selection => ({ free: [], probed: 0 }),
    (selection, port) =>
      selection.free.length >= count
        ? Effect.succeed(selection)
        : probe.free(port).pipe(
            Effect.map((free) => ({
              free: free ? [...selection.free, port] : selection.free,
              probed: selection.probed + 1,
            })),
          ),
  );

const exhausted = (
  range: PortLeaseRange,
  input: {
    readonly count: number;
    readonly held: number;
    readonly selection: Selection;
  },
) =>
  makeNodeRuntimeError(
    "port_pool_exhausted",
    `Only ${String(input.selection.free.length)} of ${String(input.count)} requested ports are free in ${String(range.start)}-${String(range.end)}: ${String(input.held)} are leased and ${String(input.selection.probed - input.selection.free.length)} probed ports are in use.`,
    true,
  );

const ownerOf = (
  actor: PortLeaseActor,
  request: AcquireRequest,
): PortLease["owner"] => {
  if (actor.sessionId !== undefined)
    return { kind: "session", sessionId: actor.sessionId };
  return request.parameters.sessionId === undefined
    ? { kind: "principal", principalId: actor.principalId }
    : { kind: "session", sessionId: request.parameters.sessionId };
};

/** A Session's credential reaches its own leases; naming another Session is outside its role. */
const requireOwnSession = (
  actor: PortLeaseActor,
  sessionId: string | undefined,
): Effect.Effect<void, NodeRuntimeError> =>
  actor.sessionId === undefined ||
  sessionId === undefined ||
  sessionId === actor.sessionId
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          SESSION_ROLE_DENIED_ERROR_CODE,
          "A Session credential reaches its own port leases only.",
        ),
      );

const grantPorts = Effect.fn("PortLease.grantPorts")(function* (
  context: Context,
  request: AcquireRequest,
) {
  const range = yield* requireRange(context.range);
  yield* expireBestEffort(context);
  const held = yield* context.store.heldPorts;
  const count = request.parameters.count ?? 1;
  const selection = yield* selectFreePorts(
    context.probe,
    candidatesFor(range, held, request.parameters.preferred),
    count,
  );
  if (selection.free.length < count)
    return yield* Effect.fail(
      exhausted(range, { count, held: held.size, selection }),
    );
  return selection.free;
});

/** One grant at a time probes and commits, so concurrent requests never share a port. */
const acquire = (
  context: Context,
  actor: PortLeaseActor,
  request: AcquireRequest,
) =>
  context.acquireLock.withPermit(
    Effect.gen(function* () {
      yield* requireOwnSession(actor, request.parameters.sessionId);
      const replayed = yield* context.store.replay(actor, request);
      if (replayed !== undefined) return replayed;
      const owner = ownerOf(actor, request);
      yield* context.store.checkOwner(owner);
      const ports = yield* grantPorts(context, request);
      return yield* context.store.mutate({
        actor,
        grant: { leaseId: context.makeLeaseId(), owner, ports },
        request,
        ttlMilliseconds: context.ttlMilliseconds,
      });
    }),
  );

/** Observes without binding, so a read never races the holder's own bind. */
const probeLease = (probe: PortProbe, lease: PortLease) =>
  Effect.forEach(lease.ports, (port) =>
    probe.listening(port).pipe(Effect.map((inUse) => ({ inUse, port }))),
  ).pipe(Effect.map((probes) => ({ lease, probes })));

const list = Effect.fn("PortLease.list")(function* (
  context: Context,
  actor: PortLeaseActor,
  request: ListRequest,
) {
  yield* requireOwnSession(actor, request.parameters.sessionId);
  const range = yield* requireRange(context.range);
  yield* expireBestEffort(context);
  const page = yield* context.store.list(
    actor.sessionId === undefined
      ? request.parameters
      : { ...request.parameters, sessionId: actor.sessionId },
  );
  const items = yield* Effect.forEach(page.items, (lease) =>
    probeLease(context.probe, lease),
  );
  return portLeaseListResultSchema.parse({
    items,
    method: "port.lease.list",
    ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    range,
  });
});

const execute =
  (context: Context) =>
  (
    actor: PortLeaseActor,
    request: PortLeaseRequest,
  ): Effect.Effect<PortLeaseResult, NodeRuntimeError> => {
    if (request.method === "port.lease.acquire")
      return acquire(context, actor, request);
    if (request.method === "port.lease.list")
      return list(context, actor, request);
    return expireBestEffort(context).pipe(
      Effect.andThen(
        context.store.mutate({
          actor,
          request,
          ttlMilliseconds: context.ttlMilliseconds,
        }),
      ),
    );
  };

const leasedPorts = (context: Context) => (sessionId: string) =>
  expireBestEffort(context).pipe(
    Effect.andThen(context.store.sessionPorts(sessionId)),
    Effect.catch((error) =>
      logged(
        "port_lease_launch_ports_unavailable",
        sessionId,
      )(error).pipe(Effect.as([])),
    ),
  );

const automatic = (context: Context) => ({
  reconcileAtStart: context.store.reconcileOwners.pipe(
    Effect.tap((ended) =>
      Effect.logInfo(
        "maia.node.port_leases_reconciled",
        new Map<string, unknown>([["ended", ended]]),
      ),
    ),
    Effect.asVoid,
    Effect.catch(logged("port_lease_start_reconcile_failed")),
  ),
  releaseEndedSession: (sessionId: string) =>
    context.store
      .releaseEndedSession(sessionId)
      .pipe(
        Effect.asVoid,
        Effect.catch(logged("port_lease_session_release_failed", sessionId)),
      ),
  runReconciliation: (liveSessions: Effect.Effect<ReadonlySet<string>>) =>
    expireBestEffort(context).pipe(
      Effect.andThen(liveSessions),
      Effect.flatMap(context.store.releaseEndedSessions),
      Effect.asVoid,
      Effect.catch(logged("port_lease_session_sweep_failed")),
      Effect.repeat(
        Schedule.spaced(Duration.millis(context.reconcileIntervalMilliseconds)),
      ),
      Effect.andThen(Effect.never),
    ),
});

export const makePortLeaseService = Effect.fn("PortLease.makeService")(
  function* (input: PortLeaseServiceInput) {
    const context: Context = {
      acquireLock: yield* Semaphore.make(1),
      makeLeaseId:
        input.makeLeaseId ??
        (() => `port_lease_${randomUUID().replaceAll("-", "")}`),
      probe: input.probe,
      ...(input.range === undefined ? {} : { range: input.range }),
      reconcileIntervalMilliseconds:
        input.reconcileIntervalMilliseconds ??
        portLeasePolicy.reconcileIntervalMilliseconds,
      store: input.store,
      ttlMilliseconds: input.ttlMilliseconds ?? portLeasePolicy.ttlMilliseconds,
    };
    return {
      ...automatic(context),
      execute: execute(context),
      leasedPorts: leasedPorts(context),
    } satisfies PortLeaseService;
  },
);

/** A Node's advisory port leases over `store`; an invalid range disables leasing, never the Node. */
export const makeNodePortLeaseService = Effect.fn("PortLease.makeNodeService")(
  function* (store: PortLeaseStore) {
    const range = parsePortLeaseRange((yield* CurrentNodeSettings).portRange);
    if (range === undefined)
      yield* Effect.logWarning("maia.node.port_lease_range_invalid");
    return yield* makePortLeaseService({
      probe: systemPortProbe,
      ...(range === undefined ? {} : { range }),
      store,
    });
  },
);
