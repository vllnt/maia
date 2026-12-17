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
 * asks a start to end; whoever completes `closing` closes the scope, a child
 * of the browser service's, and `ended` holds once the server stopped and
 * its entries left `previews`.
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
  /** Holds once the browser service stops every preview: no start takes a slot after it. */
  readonly closed: Deferred.Deferred<true>;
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

/** Frees the slot's port and its entry, then marks it ended. */
const releaseSlot = (
  previews: Previews,
  sessionId: string,
  lifetime: Lifetime,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const held = [...previews.ports].find(
      ([, owner]) => owner === lifetime.ended,
    );
    if (held !== undefined) previews.ports.delete(held[0]);
    if (previews.slots.get(sessionId)?.ended === lifetime.ended)
      previews.slots.delete(sessionId);
    Deferred.doneUnsafe(lifetime.ended, Effect.succeed(true));
  });

/**
 * Stops the slot's server once, whoever asks first: it stops admitting the
 * port and closes the scope, and even when either breaks it frees the port
 * and the slot and marks it ended. Answers whether this call stopped it;
 * any other call waits, interruptibly, until it ended.
 */
const closeSlot = (
  previews: Previews,
  sessionId: string,
  lifetime: Lifetime,
): Effect.Effect<boolean> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() =>
      Deferred.doneUnsafe(lifetime.closing, Effect.succeed(true))
        ? previews.host
            .allowPreview(sessionId)
            .pipe(
              Effect.ensuring(Scope.close(lifetime.scope, Exit.void)),
              Effect.ensuring(releaseSlot(previews, sessionId, lifetime)),
              Effect.as(true),
            )
        : restore(Deferred.await(lifetime.ended)).pipe(Effect.as(false)),
    ),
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

/** Takes the Session's slot and, in the same step, asks a start to end, so no start becomes a running preview after this read. */
const takeSlot = (previews: Previews, sessionId: string): Slot | undefined => {
  const slot = previews.slots.get(sessionId);
  if (slot?.kind === "starting")
    Deferred.doneUnsafe(slot.cancelled, Effect.succeed(true));
  return slot;
};

/**
 * In one step, refuses a start once the previews closed; otherwise takes
 * the Session's slot and puts a new starting slot, whose scope the browser
 * service's scope owns, in its place.
 */
const replaceSlot = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<
  {
    readonly previous?: Slot;
    readonly slot: Lifetime & { readonly kind: "starting" };
  },
  NodeRuntimeError
> =>
  Effect.suspend(() => {
    if (Deferred.isDoneUnsafe(previews.closed))
      return Effect.fail(
        previewFailed("The Node is stopping its previews and starts no other."),
      );
    const slot = {
      cancelled: Deferred.makeUnsafe<true>(),
      closing: Deferred.makeUnsafe<true>(),
      ended: Deferred.makeUnsafe<true>(),
      kind: "starting",
      scope: Scope.forkUnsafe(previews.scope),
    } as const;
    const previous = takeSlot(previews, sessionId);
    previews.slots.set(sessionId, slot);
    return Effect.succeed({
      ...(previous === undefined ? {} : { previous }),
      slot,
    });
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
        Effect.ensuring(Fiber.interrupt(slot.watcher)),
      );

/**
 * Holds the port, checks that nothing listens on it and, unless a stop came first,
 * starts the server in the slot's scope and waits until it listens.
 */
const listen = (
  previews: Previews,
  servers: PreviewServers,
  target: {
    readonly port: number;
    readonly sessionId: string;
    readonly slot: Lifetime;
  },
) =>
  Effect.gen(function* () {
    const { port, sessionId, slot } = target;
    yield* claimPort(previews, port, slot);
    yield* requireFreePort(previews, port);
    if (Deferred.isDoneUnsafe(slot.cancelled))
      return yield* Effect.fail(stoppedBeforeListening());
    const server = yield* servers
      .start(sessionId, port)
      .pipe(Scope.provide(slot.scope));
    yield* awaitReady(previews, server, port);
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
 * Its watcher waits for that step, so an exit never closes a start. The
 * start runs it where no interrupt lands, so a claimed slot stays running.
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
  });

/** What a start runs in its slot: the leased port, the dev servers and the Session. */
type StartTarget = {
  readonly port: number;
  readonly servers: PreviewServers;
  readonly sessionId: string;
};

/** Waits until the earlier slot ended, then races the steps up to a listening server against a stop. */
const untilListening = (
  previews: Previews,
  target: StartTarget,
  slots: { readonly previous?: Slot; readonly slot: Lifetime },
) =>
  Effect.gen(function* () {
    const { port, servers, sessionId } = target;
    const { previous, slot } = slots;
    if (previous !== undefined) yield* endSlot(previews, sessionId, previous);
    return yield* Effect.raceFirst(
      listen(previews, servers, { port, sessionId, slot }),
      Deferred.await(slot.cancelled).pipe(
        Effect.andThen(Effect.fail(stoppedBeforeListening())),
      ),
    );
  });

/**
 * Takes the Session's slot and runs the start in it. Up to a listening
 * server, a stop or an interrupt ends it; the admission then runs where no
 * interrupt lands. Every failure closes the slot.
 */
const runInSlot = (
  previews: Previews,
  target: StartTarget,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { port, sessionId } = target;
      const slots = yield* replaceSlot(previews, sessionId);
      const { slot } = slots;
      const listened = yield* Effect.exit(
        restore(untilListening(previews, target, slots)),
      );
      const admitted = Exit.isSuccess(listened)
        ? yield* Effect.exit(
            admitRunning(previews, sessionId, {
              port,
              server: listened.value,
              slot,
            }),
          )
        : Exit.asVoid(listened);
      if (Exit.isFailure(admitted)) yield* closeSlot(previews, sessionId, slot);
      return yield* admitted;
    }),
  );

/**
 * Starts the Session's dev server on its leased port and admits that one
 * loopback URL in its browser. It checks the lease first, then takes the
 * Session's slot, and its earlier preview or start stops; the port must be
 * free and no other Session's start may hold it, so the page the browser
 * opens is this server's. A stop at any step before the server listens
 * ends the start, and every such end stops its server, an interrupt
 * included; once the server listens, the admission runs to its end.
 */
export const startPreview = (
  previews: Previews,
  sessionId: string,
  leaseId: string,
): Effect.Effect<PreviewView, NodeRuntimeError> =>
  Effect.gen(function* () {
    const servers = yield* serversOf(previews);
    const port = yield* leasedPort(previews, sessionId, leaseId);
    yield* runInSlot(previews, { port, servers, sessionId });
    return { leaseId, port, url: `http://${PREVIEW_HOST}:${String(port)}/` };
  });

/** Stops the Session's preview, or its start in progress, and returns once its server stopped; answers whether either ran. */
export const stopPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const slot = takeSlot(previews, sessionId);
    return slot === undefined
      ? Effect.succeed(false)
      : endSlot(previews, sessionId, slot).pipe(Effect.as(true));
  });

/** The Session ended: its preview stops, any start in progress with it, and the journal records a running preview it stopped. */
export const stopEndedPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const slot = takeSlot(previews, sessionId);
    return slot === undefined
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
        );
  });

/**
 * Stops every preview as the browser service's scope ends: one step closes
 * the previews to new starts and reads every slot, so none comes after it.
 */
export const stopAllPreviews = (previews: Previews): Effect.Effect<void> =>
  Effect.suspend(() => {
    Deferred.doneUnsafe(previews.closed, Effect.succeed(true));
    return Effect.forEach(
      [...previews.slots.keys()],
      (sessionId) => stopPreview(previews, sessionId),
      { concurrency: "unbounded", discard: true },
    );
  });
