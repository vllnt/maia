import {
  Effect,
  Exit,
  FiberSet,
  Scope,
  Semaphore,
  SynchronizedRef,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { housekeep } from "./housekeeping.js";
import {
  type AdminMonitorFork,
  closeListener,
  createListener,
} from "./listener.js";
import {
  type AdminMonitorBootstrap,
  type AdminMonitorPolicy,
  type AdminMonitorService,
  type AdminMonitorServiceOptions,
  digest,
  type Listener,
  type MonitorState,
  normalizePolicy,
  token,
} from "./model.js";
import { makeAdminMonitorRoute } from "./routes.js";

export type {
  AdminMonitorBootstrap,
  AdminMonitorService,
  AdminMonitorServiceOptions,
} from "./model.js";

type BootstrapContext = {
  readonly instanceId: string;
  readonly openListener: Effect.Effect<ListenerOwnership, NodeRuntimeError>;
  readonly ownerships: WeakMap<Listener, ListenerOwnership>;
  readonly policy: AdminMonitorPolicy;
  readonly runFork: AdminMonitorFork;
  readonly state: SynchronizedRef.SynchronizedRef<MonitorState>;
  readonly testOnlyHooks: AdminMonitorServiceOptions["testOnlyHooks"];
};

type ListenerOwnership = {
  readonly listener: Listener;
  readonly release: Effect.Effect<void, NodeRuntimeError>;
};

type OpenListenerInput = {
  readonly options: AdminMonitorServiceOptions;
  readonly ownerScope: Scope.Scope;
  readonly policy: AdminMonitorPolicy;
  readonly runFork: AdminMonitorFork;
  readonly state: SynchronizedRef.SynchronizedRef<MonitorState>;
};

const initialMonitorState = (): MonitorState => ({
  activeRequests: 0,
  bootstrap: undefined,
  closed: false,
  idleSince: undefined,
  listener: undefined,
  sessions: new Map(),
});

const logScopedCleanup = (ownership: ListenerOwnership) =>
  ownership.release.pipe(
    Effect.catch((error) =>
      Effect.logError(
        "maia.node.admin_monitor_scoped_cleanup_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

const acquireBoundListener = Effect.fn("AdminMonitor.acquireBoundListener")(
  function* (
    input: OpenListenerInput,
    route: ReturnType<typeof makeAdminMonitorRoute>,
    listenerScope: Scope.Closeable,
  ): Effect.fn.Return<ListenerOwnership, NodeRuntimeError> {
    return yield* Scope.provide(listenerScope)(
      Effect.acquireRelease(
        Effect.gen(function* () {
          const listener = yield* createListener(
            input.runFork,
            route,
            input.policy,
          );
          const release = yield* Effect.cached(
            Effect.uninterruptible(
              closeListener(listener, input.policy.closeGraceMs),
            ),
          );
          return { listener, release } satisfies ListenerOwnership;
        }),
        logScopedCleanup,
      ),
    );
  },
);

const closeOwnedListener = (
  ownership: ListenerOwnership,
  listenerScope: Scope.Closeable,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const closeExit = yield* ownership.release.pipe(Effect.exit);
      yield* Scope.close(listenerScope, closeExit);
      if (Exit.isFailure(closeExit)) {
        return yield* Effect.failCause(closeExit.cause);
      }
    }),
  );

const finishListenerOwnership = (
  input: OpenListenerInput,
  ownership: ListenerOwnership,
  listenerScope: Scope.Closeable,
): Effect.Effect<ListenerOwnership> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const afterBind = input.options.testOnlyHooks?.afterListenerBind;
      if (afterBind !== undefined) {
        yield* restore(afterBind(ownership.listener));
      }
      return {
        listener: ownership.listener,
        release: closeOwnedListener(ownership, listenerScope),
      };
    }),
  );

const makeOpenListener = (input: OpenListenerInput) => {
  const route = makeAdminMonitorRoute({
    policy: input.policy,
    readSnapshot: input.options.readSnapshot,
    runFork: input.runFork,
    snapshotPermits: Semaphore.makeUnsafe(2),
    state: input.state,
  });
  return Scope.fork(input.ownerScope, "sequential").pipe(
    Effect.flatMap((listenerScope) =>
      acquireBoundListener(input, route, listenerScope).pipe(
        Effect.flatMap((ownership) =>
          finishListenerOwnership(input, ownership, listenerScope),
        ),
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? Scope.close(listenerScope, exit) : Effect.void,
        ),
      ),
    ),
  );
};

const releaseWithHook = Effect.fn("AdminMonitor.releaseWithHook")(function* (
  context: BootstrapContext,
  ownership: ListenerOwnership,
  reason: "idle" | "service",
): Effect.fn.Return<void, NodeRuntimeError> {
  const beforeRelease = context.testOnlyHooks?.beforeListenerRelease;
  if (beforeRelease === undefined) return yield* ownership.release;
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const hookExit = yield* restore(
        beforeRelease(reason, ownership.listener),
      ).pipe(Effect.exit);
      const releaseExit = yield* ownership.release.pipe(Effect.exit);
      if (Exit.isFailure(releaseExit)) {
        return yield* Effect.failCause(releaseExit.cause);
      }
      if (Exit.isFailure(hookExit)) {
        return yield* Effect.failCause(hookExit.cause);
      }
    }),
  );
});

const mintBootstrap = (
  current: MonitorState,
  context: BootstrapContext,
  listener: Listener,
): readonly [AdminMonitorBootstrap, MonitorState] => {
  if (current.bootstrap !== undefined) current.bootstrap.digest.fill(0);
  const raw = token();
  const expiresAt = Date.now() + context.policy.bootstrapTtlMs;
  current.bootstrap = { digest: digest(raw), expiresAt };
  current.idleSince = undefined;
  return [
    {
      expiresAt: new Date(expiresAt).toISOString(),
      instanceId: context.instanceId,
      method: "monitor.bootstrap.create",
      url: `${listener.origin}/#bootstrap=${raw}`,
    },
    current,
  ] as const;
};

const createBootstrapFromState = Effect.fn(
  "AdminMonitor.createBootstrapFromState",
)(function* (
  current: MonitorState,
  context: BootstrapContext,
  openListener: Effect.Effect<ListenerOwnership, NodeRuntimeError>,
) {
  if (current.closed) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_cleanup_failed",
        "The admin monitor service is closed.",
      ),
    );
  }
  if (current.listener !== undefined) {
    return mintBootstrap(current, context, current.listener);
  }
  const ownership = yield* openListener;
  context.ownerships.set(ownership.listener, ownership);
  current.listener = ownership.listener;
  context.runFork(
    housekeep({
      listener: ownership.listener,
      policy: context.policy,
      release: releaseWithHook(context, ownership, "idle"),
      state: context.state,
    }),
  );
  return mintBootstrap(current, context, ownership.listener);
});

const makeCreateBootstrap = (
  context: BootstrapContext,
): Effect.Effect<AdminMonitorBootstrap, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    SynchronizedRef.modifyEffect(context.state, (current) =>
      createBootstrapFromState(current, context, restore(context.openListener)),
    ),
  );

const makeServiceContext = (input: {
  readonly listenerOwnerScope: Scope.Scope;
  readonly options: AdminMonitorServiceOptions;
  readonly policy: AdminMonitorPolicy;
  readonly runFork: AdminMonitorFork;
  readonly state: SynchronizedRef.SynchronizedRef<MonitorState>;
}): BootstrapContext => {
  const ownerships = new WeakMap<Listener, ListenerOwnership>();
  const openListener = makeOpenListener({
    options: input.options,
    ownerScope: input.listenerOwnerScope,
    policy: input.policy,
    runFork: input.runFork,
    state: input.state,
  });
  return {
    instanceId: input.options.instanceId,
    openListener,
    ownerships,
    policy: input.policy,
    runFork: input.runFork,
    state: input.state,
    testOnlyHooks: input.options.testOnlyHooks,
  };
};

const revokeState = (current: MonitorState): Listener | undefined => {
  const listener = current.listener;
  current.closed = true;
  if (current.bootstrap !== undefined) current.bootstrap.digest.fill(0);
  current.bootstrap = undefined;
  current.sessions.clear();
  current.listener = undefined;
  current.idleSince = undefined;
  return listener;
};

const makeClose = (
  context: BootstrapContext,
  state: SynchronizedRef.SynchronizedRef<MonitorState>,
  policy: AdminMonitorPolicy,
): Effect.Effect<void, NodeRuntimeError> =>
  SynchronizedRef.modifyEffect(state, (current) =>
    Effect.sync(() => [revokeState(current), current] as const),
  ).pipe(
    Effect.flatMap((listener) =>
      listener === undefined
        ? Effect.void
        : releaseWithHook(
            context,
            context.ownerships.get(listener) ?? {
              listener,
              release: closeListener(listener, policy.closeGraceMs),
            },
            "service",
          ),
    ),
  );

export const makeAdminMonitorService = Effect.fn("AdminMonitor.makeService")(
  function* (
    options: AdminMonitorServiceOptions,
  ): Effect.fn.Return<AdminMonitorService, never, Scope.Scope> {
    const policy = normalizePolicy(options.testOnlyPolicy);
    const state = yield* SynchronizedRef.make<MonitorState>(
      initialMonitorState(),
    );
    const runFork = yield* FiberSet.makeRuntime<never, unknown, never>();
    const serviceScope = yield* Scope.Scope;
    const listenerOwnerScope = yield* Scope.fork(serviceScope, "sequential");
    const context = makeServiceContext({
      listenerOwnerScope,
      options,
      policy,
      runFork,
      state,
    });
    const close = makeClose(context, state, policy);
    const createBootstrap = makeCreateBootstrap(context);
    yield* Effect.addFinalizer(() => close.pipe(Effect.orDie));
    return { close, createBootstrap };
  },
);
