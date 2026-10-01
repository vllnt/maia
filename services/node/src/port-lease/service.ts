import { randomUUID } from "node:crypto";

import { type PortLease, portLeaseListResultSchema } from "@maiaos/protocol";
import { Duration, Effect, Schedule, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";

import type { PortBindProbe } from "./bind-probe.js";
import type {
  PortLeaseActor,
  PortLeaseRequest,
  PortLeaseResult,
} from "./contract.js";
import {
  BROWSER_BLOCKED_PORTS,
  portLeasePolicy,
  type PortLeaseRange,
} from "./policy.js";
import type { PortLeaseStore } from "./store.js";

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
  readonly expire: Effect.Effect<number, NodeRuntimeError>;
  /** Ports a Session holds now, for its launch environment; never fails a launch. */
  readonly leasedPorts: (sessionId: string) => Effect.Effect<readonly number[]>;
  /** Node start: ends expired leases and leases of gone or ended Sessions. */
  readonly reconcileAtStart: Effect.Effect<void>;
  /** After a Session runtime's scope closed: ends its leases if the Session ended. */
  readonly releaseEndedSession: (sessionId: string) => Effect.Effect<void>;
  /** Expires leases on the Effect clock until its scope closes. */
  readonly runReconciliation: Effect.Effect<never>;
};

export type PortLeaseServiceInput = {
  readonly makeLeaseId?: () => string;
  readonly probe: PortBindProbe;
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

const requireRange = (
  range: PortLeaseRange | undefined,
): Effect.Effect<PortLeaseRange, NodeRuntimeError> =>
  range === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Node's port range (MAIA_PORT_RANGE) is invalid; use <start>-<end> within 1024-65535.",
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
  probe: PortBindProbe,
  candidates: readonly number[],
  count: number,
): Effect.Effect<Selection> =>
  Effect.reduce(
    candidates.slice(0, portLeasePolicy.maximumProbesPerAcquire),
    (): Selection => ({ free: [], probed: 0 }),
    (selection, port) =>
      selection.free.length >= count
        ? Effect.succeed(selection)
        : probe(port).pipe(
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
): PortLease["owner"] =>
  request.parameters.sessionId === undefined
    ? { kind: "principal", principalId: actor.principalId }
    : { kind: "session", sessionId: request.parameters.sessionId };

const grantPorts = Effect.fn("PortLease.grantPorts")(function* (
  context: Context,
  request: AcquireRequest,
) {
  const range = yield* requireRange(context.range);
  yield* context.store.expire;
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

const probeLease = (probe: PortBindProbe, lease: PortLease) =>
  Effect.forEach(lease.ports, (port) =>
    probe(port).pipe(Effect.map((free) => ({ inUse: !free, port }))),
  ).pipe(Effect.map((probes) => ({ lease, probes })));

const list = Effect.fn("PortLease.list")(function* (
  context: Context,
  request: ListRequest,
) {
  const range = yield* requireRange(context.range);
  yield* context.store.expire;
  const page = yield* context.store.list(request.parameters);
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
    if (request.method === "port.lease.list") return list(context, request);
    return context.store.expire.pipe(
      Effect.andThen(
        context.store.mutate({
          actor,
          request,
          ttlMilliseconds: context.ttlMilliseconds,
        }),
      ),
    );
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

const leasedPorts = (context: Context) => (sessionId: string) =>
  context.store.expire.pipe(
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
  runReconciliation: context.store.expire.pipe(
    Effect.catch((error) =>
      logged("port_lease_expiry_failed")(error).pipe(Effect.as(0)),
    ),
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
      expire: context.store.expire,
      leasedPorts: leasedPorts(context),
    } satisfies PortLeaseService;
  },
);
