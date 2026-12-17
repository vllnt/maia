import type { PortLease } from "@maiaos/protocol";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Schedule,
  Scope,
} from "effect";

import type { PortProbe } from "../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { ManagedProcessExit } from "../runtime/process/resource/contract/index.js";
import { wrapStoreRead } from "../storage/journal/index.js";

import { PREVIEW_HOST } from "./gate.js";
import type { BrowserHostService } from "./host.js";

/** A running dev server: how it ends, once it does. */
export type PreviewServer = {
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
};

/**
 * Where a Session's dev server comes from: the Project's confirmed dev
 * command, started on `port` in the caller's scope, which stops it.
 */
export type PreviewServers = {
  readonly start: (
    sessionId: string,
    port: number,
  ) => Effect.Effect<PreviewServer, NodeRuntimeError, Scope.Scope>;
};

/**
 * Preview servers from a source the Node builds after its browser: a
 * start waits until `ready` holds that source.
 */
export const deferredPreviewServers = <
  TSource extends { readonly startPreviewServer: PreviewServers["start"] },
>(
  ready: Deferred.Deferred<TSource>,
): PreviewServers => ({
  start: (sessionId, port) =>
    Effect.flatMap(Deferred.await(ready), (source) =>
      source.startPreviewServer(sessionId, port),
    ),
});

/** How a preview ended without a request: its server exited, or its Session ended. */
export type PreviewEnding =
  | {
      readonly code?: null | number;
      readonly kind: "browser.preview.exited";
      readonly signal?: null | string;
      readonly state: string;
    }
  | {
      readonly kind: "browser.preview.stopped";
      readonly reason: "session_ended";
    };

/** What a preview answers and its receipt keeps. */
export type PreviewView = {
  readonly leaseId: string;
  readonly port: number;
  readonly url: string;
};

/**
 * One dev server of a Session, from its start until it stopped. `cancelled`
 * asks a start to end; whoever completes `closing` closes the scope, and
 * `ended` holds once the server stopped and the entry left `previews`.
 */
type Lifetime = {
  readonly cancelled: Deferred.Deferred<true>;
  readonly closing: Deferred.Deferred<true>;
  readonly ended: Deferred.Deferred<true>;
  readonly scope: Scope.Closeable;
};

/** A Session's preview: a start whose server has not listened yet, or a running server and the fiber that watches it exit. */
type Slot =
  | (Lifetime & {
      readonly kind: "running";
      readonly watcher: Fiber.Fiber<void>;
    })
  | (Lifetime & { readonly kind: "starting" });

/** What a preview reads of a Session's port lease. */
type LeasedPorts = { readonly lease: Pick<PortLease, "leaseId" | "ports"> };

/** The previews of one browser service, one per Session at most. */
export type Previews = {
  readonly host: Pick<BrowserHostService, "allowPreview">;
  /** Records how a preview's server ended by itself, or why the Node stopped it. */
  readonly onEnded: (
    sessionId: string,
    ended: PreviewEnding,
  ) => Effect.Effect<void>;
  /** Each port a start holds, across Sessions, with that start's `ended`; it leaves once the start's server stopped. */
  readonly ports: Map<number, Deferred.Deferred<true>>;
  readonly previewServers?: PreviewServers;
  readonly probe: PortProbe;
  readonly readLeases: (sessionId: string) => readonly LeasedPorts[];
  /** The browser service's own scope, which outlives each request. */
  readonly scope: Scope.Scope;
  /** Each Session's preview, which leaves once its server stopped. */
  readonly slots: Map<string, Slot>;
};

/** How long a dev server has to listen on its port. */
const READY_WITHIN = Duration.seconds(60);

const previewFailed = (message: string) =>
  makeNodeRuntimeError("browser_preview_failed", message);

const exitText = (exit: ManagedProcessExit): string =>
  exit.state === "exited"
    ? `exited with code ${String(exit.code)}${exit.signal === null ? "" : ` (${exit.signal})`}`
    : `ended (${exit.state})`;

/** Waits until the server listens on `port`; it fails when the server exits first or stays silent too long. */
const awaitReady = (previews: Previews, server: PreviewServer, port: number) =>
  Effect.raceFirst(
    previews.probe.listening(port).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(Duration.millis(200)),
        until: (listening) => listening,
      }),
      Effect.asVoid,
      Effect.timeoutOrElse({
        duration: READY_WITHIN,
        orElse: () =>
          Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              `The dev server did not listen on ${PREVIEW_HOST}:${String(port)} within 60 seconds: have it listen on the HOST and PORT the Node sets.`,
            ),
          ),
      }),
    ),
    server.exit.pipe(
      Effect.flatMap((exit) =>
        Effect.fail(
          previewFailed(
            `The dev server ${exitText(exit)} before it listened on port ${String(port)}.`,
          ),
        ),
      ),
    ),
  );

/** The Session's active lease with this ID, and its first port. */
const leasedPort = (
  previews: Previews,
  sessionId: string,
  leaseId: string,
): Effect.Effect<number, NodeRuntimeError> =>
  wrapStoreRead(() => previews.readLeases(sessionId)).pipe(
    Effect.flatMap((leases) => {
      const port = leases.find(({ lease }) => lease.leaseId === leaseId)?.lease
        .ports[0];
      return port === undefined
        ? Effect.fail(
            makeNodeRuntimeError(
              "resource_not_found",
              "The Session holds no active port lease with that ID: lease a port with port.lease.acquire, then name its leaseId.",
            ),
          )
        : Effect.succeed(port);
    }),
  );

/** The Node's preview servers, or a refusal when it runs none. */
const serversOf = (
  previews: Previews,
): Effect.Effect<PreviewServers, NodeRuntimeError> =>
  previews.previewServers === undefined
    ? Effect.fail(previewFailed("This Node runs no dev server."))
    : Effect.succeed(previews.previewServers);

/** Refuses a leased port something already listens on, so the page the browser opens is the preview's. */
const requireFreePort = (
  previews: Previews,
  port: number,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.flatMap(previews.probe.listening(port), (listening) =>
    listening
      ? Effect.fail(
          previewFailed(
            `Something already listens on the leased port ${String(port)}: stop it, then start the preview.`,
          ),
        )
      : Effect.void,
  );

/**
 * Holds `port` for this start, in one step, until its server stopped, so no
 * other Session's start launches on it or admits its server.
 */
const claimPort = (
  previews: Previews,
  port: number,
  lifetime: Lifetime,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() => {
    const owner = previews.ports.get(port);
    if (owner !== undefined && owner !== lifetime.ended)
      return Effect.fail(
        previewFailed(
          `Another Session's preview holds port ${String(port)}: stop it, or lease another port.`,
        ),
      );
    previews.ports.set(port, lifetime.ended);
    return Effect.void;
  });

const stoppedBeforeListening = () =>
  previewFailed(
    "The preview stopped before its dev server listened, and the Node stopped the server.",
  );

/**
 * Stops the slot's server once, whoever asks first: it stops admitting the
 * port, closes the scope, frees the port and the slot, then completes `ended`.
 * Answers whether this call stopped it; a later call waits for `ended`.
 */
const closeSlot = (
  previews: Previews,
  sessionId: string,
  lifetime: Lifetime,
): Effect.Effect<boolean> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      if (!Deferred.doneUnsafe(lifetime.closing, Effect.succeed(true))) {
        yield* Deferred.await(lifetime.ended);
        return false;
      }
      yield* previews.host.allowPreview(sessionId);
      yield* Scope.close(lifetime.scope, Exit.void);
      const held = [...previews.ports].find(
        ([, owner]) => owner === lifetime.ended,
      );
      if (held !== undefined) previews.ports.delete(held[0]);
      if (previews.slots.get(sessionId)?.ended === lifetime.ended)
        previews.slots.delete(sessionId);
      yield* Deferred.succeed(lifetime.ended, true);
      return true;
    }),
  );

/** Once the preview runs, when its server ends by itself, the Node closes the preview and records how it ended. */
const watchExit = (
  previews: Previews,
  sessionId: string,
  input: {
    readonly lifetime: Lifetime;
    readonly server: PreviewServer;
    readonly started: Deferred.Deferred<true>;
  },
) =>
  Deferred.await(input.started).pipe(
    Effect.andThen(input.server.exit),
    Effect.exit,
    Effect.flatMap((ended) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (!(yield* closeSlot(previews, sessionId, input.lifetime))) return;
          const exit = Exit.isSuccess(ended) ? ended.value : undefined;
          yield* previews.onEnded(sessionId, {
            kind: "browser.preview.exited",
            ...(exit?.state === "exited"
              ? { code: exit.code, signal: exit.signal }
              : {}),
            state: exit?.state ?? "unknown",
          });
        }),
      ),
    ),
  );

/**
 * Takes the Session's slot and, in the same step, asks a start to end, so
 * no start becomes a running preview after this read; a new start puts its
 * own slot in its place in that step too.
 */
const takeSlot = (
  previews: Previews,
  sessionId: string,
  replacement?: Slot,
): Effect.Effect<Slot | undefined> =>
  Effect.sync(() => {
    const slot = previews.slots.get(sessionId);
    if (slot?.kind === "starting")
      Deferred.doneUnsafe(slot.cancelled, Effect.succeed(true));
    if (replacement !== undefined) previews.slots.set(sessionId, replacement);
    return slot;
  });

/**
 * Ends a slot and returns once its server stopped: a start ends by itself
 * once asked, and a running server stops here. Answers whether this call
 * stopped a running preview.
 */
const endSlot = (
  previews: Previews,
  sessionId: string,
  slot: Slot,
): Effect.Effect<boolean> =>
  slot.kind === "starting"
    ? Deferred.await(slot.ended).pipe(Effect.as(false))
    : closeSlot(previews, sessionId, slot).pipe(
        Effect.tap(() => Fiber.interrupt(slot.watcher)),
      );

/** Starts the server in the slot's scope, unless a stop came first, and waits until it listens. */
const launch = (
  previews: Previews,
  servers: PreviewServers,
  target: {
    readonly port: number;
    readonly sessionId: string;
    readonly slot: Lifetime;
  },
) =>
  Effect.gen(function* () {
    if (Deferred.isDoneUnsafe(target.slot.cancelled))
      return yield* Effect.fail(stoppedBeforeListening());
    const server = yield* servers
      .start(target.sessionId, target.port)
      .pipe(Scope.provide(target.slot.scope));
    yield* awaitReady(previews, server, target.port);
    return server;
  });

/**
 * In one step, records the start's slot as running and lets its watcher
 * on, unless a stop came, a close began or another start took its place.
 */
const claimRunning = (
  previews: Previews,
  sessionId: string,
  running: {
    readonly slot: Lifetime & { readonly kind: "starting" };
    readonly started: Deferred.Deferred<true>;
    readonly watcher: Fiber.Fiber<void>;
  },
): Effect.Effect<boolean> =>
  Effect.sync(() => {
    const { slot, started, watcher } = running;
    if (
      previews.slots.get(sessionId) !== slot ||
      Deferred.isDoneUnsafe(slot.cancelled) ||
      Deferred.isDoneUnsafe(slot.closing)
    )
      return false;
    previews.slots.set(sessionId, { ...slot, kind: "running", watcher });
    Deferred.doneUnsafe(started, Effect.succeed(true));
    return true;
  });

const logReady = (sessionId: string, port: number) =>
  Effect.logInfo(
    "maia.node.browser.preview_ready",
    new Map<string, unknown>([
      ["port", port],
      ["sessionId", sessionId],
    ]),
  );

/**
 * Makes the listening server the Session's running preview: its port is
 * admitted first, then one step checks that no stop came and records it.
 * Its watcher waits for that step, so an exit never closes a start.
 */
const admitRunning = (
  previews: Previews,
  sessionId: string,
  started: {
    readonly port: number;
    readonly server: PreviewServer;
    readonly slot: Lifetime & { readonly kind: "starting" };
  },
) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const { port, server, slot } = started;
      const watch = {
        lifetime: slot,
        server,
        started: yield* Deferred.make<true>(),
      };
      const watcher = yield* Effect.forkIn(
        watchExit(previews, sessionId, watch),
        previews.scope,
      );
      yield* previews.host.allowPreview(sessionId, port);
      const claim = { slot, started: watch.started, watcher };
      if (!(yield* claimRunning(previews, sessionId, claim))) {
        yield* Fiber.interrupt(watcher);
        return yield* Effect.fail(stoppedBeforeListening());
      }
      yield* logReady(sessionId, port);
    }),
  );

/** A start's steps: the leased port, held across Sessions and free, the server, then its admission. */
const startSteps = (
  previews: Previews,
  sessionId: string,
  input: {
    readonly leaseId: string;
    readonly slot: Lifetime & { readonly kind: "starting" };
  },
): Effect.Effect<PreviewView, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { leaseId, slot } = input;
    const servers = yield* serversOf(previews);
    const port = yield* leasedPort(previews, sessionId, leaseId);
    yield* claimPort(previews, port, slot);
    yield* requireFreePort(previews, port);
    const server = yield* launch(previews, servers, { port, sessionId, slot });
    yield* admitRunning(previews, sessionId, { port, server, slot });
    return { leaseId, port, url: `http://${PREVIEW_HOST}:${String(port)}/` };
  });

const makeSlot = Effect.gen(function* () {
  const slot: Lifetime & { readonly kind: "starting" } = {
    cancelled: yield* Deferred.make<true>(),
    closing: yield* Deferred.make<true>(),
    ended: yield* Deferred.make<true>(),
    kind: "starting",
    scope: yield* Scope.make(),
  };
  return slot;
});

/**
 * Starts the Session's dev server on its leased port and admits that one
 * loopback URL in its browser. The start takes the Session's slot at once,
 * and its earlier preview or start stops first; the port must be free, so
 * the page the browser opens is this server's. A stop at any step ends the
 * start, and every end but a running preview stops its server, an
 * interrupt included.
 */
export const startPreview = (
  previews: Previews,
  sessionId: string,
  leaseId: string,
): Effect.Effect<PreviewView, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const slot = yield* makeSlot;
      const previous = yield* takeSlot(previews, sessionId, slot);
      if (previous !== undefined) yield* endSlot(previews, sessionId, previous);
      const exit = yield* Effect.exit(
        restore(
          Effect.raceFirst(
            startSteps(previews, sessionId, { leaseId, slot }),
            Deferred.await(slot.cancelled).pipe(
              Effect.andThen(Effect.fail(stoppedBeforeListening())),
            ),
          ),
        ),
      );
      if (Exit.isFailure(exit)) yield* closeSlot(previews, sessionId, slot);
      return yield* exit;
    }),
  );

/** Stops the Session's preview, or its start in progress, and returns once its server stopped; answers whether either ran. */
export const stopPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.flatMap(takeSlot(previews, sessionId), (slot) =>
    slot === undefined
      ? Effect.succeed(false)
      : endSlot(previews, sessionId, slot).pipe(Effect.as(true)),
  );

/** The Session ended: its preview stops, any start in progress with it, and the journal says why. */
export const stopEndedPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<void> =>
  Effect.flatMap(takeSlot(previews, sessionId), (slot) =>
    slot === undefined
      ? Effect.void
      : endSlot(previews, sessionId, slot).pipe(
          Effect.flatMap((stopped) =>
            stopped
              ? previews.onEnded(sessionId, {
                  kind: "browser.preview.stopped",
                  reason: "session_ended",
                } as const)
              : Effect.void,
          ),
        ),
  );

/** Stops every preview at once, as the browser service's scope ends. */
export const stopAllPreviews = (previews: Previews): Effect.Effect<void> =>
  Effect.forEach(
    [...previews.slots.keys()],
    (sessionId) => stopPreview(previews, sessionId),
    { concurrency: "unbounded", discard: true },
  );
