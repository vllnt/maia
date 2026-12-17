import type { PortLease } from "@maiaos/protocol";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Schedule,
  Scope,
  type Semaphore,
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

/** A Session's running preview: its server's scope and the fiber that watches it exit. */
type Running = {
  readonly scope: Scope.Closeable;
  readonly watcher: Fiber.Fiber<void>;
};

/** A start in progress: the signal a stop gives it, the scope its server runs in, and its end. */
type Starting = {
  readonly cancelled: Deferred.Deferred<true>;
  readonly scope: Scope.Closeable;
  readonly settled: Deferred.Deferred<true>;
};

/** What a preview reads of a Session's port lease. */
type LeasedPorts = { readonly lease: Pick<PortLease, "leaseId" | "ports"> };

/** The previews of one browser service, one per Session at most. */
export type Previews = {
  readonly host: Pick<BrowserHostService, "allowPreview">;
  readonly lock: Semaphore.Semaphore;
  /** Records how a preview's server ended by itself, or why the Node stopped it. */
  readonly onEnded: (
    sessionId: string,
    ended: PreviewEnding,
  ) => Effect.Effect<void>;
  readonly previewServers?: PreviewServers;
  readonly probe: PortProbe;
  readonly readLeases: (sessionId: string) => readonly LeasedPorts[];
  readonly running: Map<string, Running>;
  /** The browser service's own scope, which outlives each request. */
  readonly scope: Scope.Scope;
  /** Each Session's start in progress, from before it waits on the lock until its server listens. */
  readonly starting: Map<string, Starting>;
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

/** Stops the Session's preview, if any; answers whether one ran. */
const stopRunning = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const running = previews.running.get(sessionId);
      if (running === undefined) return false;
      previews.running.delete(sessionId);
      yield* previews.host.allowPreview(sessionId);
      yield* Fiber.interrupt(running.watcher);
      yield* Scope.close(running.scope, Exit.void);
      return true;
    }),
  );

/** When the server ends by itself, the Node closes the preview and records how it ended. */
const watchExit = (
  previews: Previews,
  sessionId: string,
  input: { readonly scope: Scope.Closeable; readonly server: PreviewServer },
) =>
  input.server.exit.pipe(
    Effect.exit,
    Effect.flatMap((ended) =>
      previews.lock.withPermits(1)(
        Effect.gen(function* () {
          if (previews.running.get(sessionId)?.scope !== input.scope) return;
          previews.running.delete(sessionId);
          yield* previews.host.allowPreview(sessionId);
          yield* Scope.close(input.scope, Exit.void);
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

const stoppedBeforeListening = () =>
  previewFailed(
    "The preview stopped before its dev server listened, and the Node stopped the server.",
  );

/** Starts the server in the start's scope, unless a stop came first, and waits until it listens. */
const launch = (
  previews: Previews,
  servers: PreviewServers,
  target: {
    readonly port: number;
    readonly sessionId: string;
    readonly starting: Starting;
  },
) =>
  Effect.gen(function* () {
    if (yield* Deferred.isDone(target.starting.cancelled))
      return yield* Effect.fail(stoppedBeforeListening());
    const server = yield* servers
      .start(target.sessionId, target.port)
      .pipe(Scope.provide(target.starting.scope));
    yield* awaitReady(previews, server, target.port);
    return server;
  });

/**
 * Stops the Session's start in progress, if any, without waiting on the
 * lock, and returns once that start ended; answers whether one was starting.
 */
const cancelStart = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const starting = previews.starting.get(sessionId);
    if (starting === undefined) return Effect.succeed(false);
    previews.starting.delete(sessionId);
    return Deferred.succeed(starting.cancelled, true).pipe(
      Effect.andThen(Scope.close(starting.scope, Exit.void)),
      Effect.uninterruptible,
      Effect.andThen(Deferred.await(starting.settled)),
      Effect.as(true),
    );
  });

/**
 * Takes the start out of `starting` as its server becomes the running
 * preview; a stop that took it out first wins, and the start fails.
 */
const claimStart = (
  previews: Previews,
  sessionId: string,
  starting: Starting,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() => {
    if (previews.starting.get(sessionId) !== starting)
      return Effect.fail(stoppedBeforeListening());
    previews.starting.delete(sessionId);
    return Effect.void;
  });

/** Records the ready server, watches it exit and admits its port in the Session's browser. */
const admitRunning = (
  previews: Previews,
  sessionId: string,
  started: {
    readonly port: number;
    readonly server: PreviewServer;
    readonly starting: Starting;
  },
) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      yield* claimStart(previews, sessionId, started.starting);
      const { scope } = started.starting;
      const watcher = yield* Effect.forkIn(
        watchExit(previews, sessionId, { scope, server: started.server }),
        previews.scope,
      );
      previews.running.set(sessionId, { scope, watcher });
      yield* previews.host.allowPreview(sessionId, started.port);
      yield* Effect.logInfo(
        "maia.node.browser.preview_ready",
        new Map<string, unknown>([
          ["port", started.port],
          ["sessionId", sessionId],
        ]),
      );
    }),
  );

/** A start under the lock: the leased port, an earlier preview stopped, a free port, then the server. */
const startLocked = (
  previews: Previews,
  sessionId: string,
  input: { readonly leaseId: string; readonly starting: Starting },
): Effect.Effect<PreviewView, NodeRuntimeError> =>
  previews.lock.withPermits(1)(
    Effect.gen(function* () {
      const { leaseId, starting } = input;
      const servers = yield* serversOf(previews);
      const port = yield* leasedPort(previews, sessionId, leaseId);
      yield* stopRunning(previews, sessionId);
      yield* requireFreePort(previews, port);
      const server = yield* launch(previews, servers, {
        port,
        sessionId,
        starting,
      });
      yield* admitRunning(previews, sessionId, { port, server, starting });
      return {
        leaseId,
        port,
        url: `http://${PREVIEW_HOST}:${String(port)}/`,
      };
    }),
  );

/** Ends a start: it leaves `starting`, and one that failed or that an interrupt ended stops its server. */
const settleStart = (
  previews: Previews,
  {
    sessionId,
    starting,
  }: { readonly sessionId: string; readonly starting: Starting },
  exit: Exit.Exit<PreviewView, NodeRuntimeError>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (previews.starting.get(sessionId) === starting)
      previews.starting.delete(sessionId);
    if (Exit.isFailure(exit)) {
      if (previews.running.get(sessionId)?.scope === starting.scope)
        yield* stopRunning(previews, sessionId);
      yield* Scope.close(starting.scope, Exit.void);
    }
    yield* Deferred.succeed(starting.settled, true);
  });

/**
 * Starts the Session's dev server on its leased port and admits that one
 * loopback URL in its browser. An earlier preview of the Session, or its
 * start in progress, stops first; the port must be free, so the page the
 * browser opens is this server's. The start shows in `starting` before it
 * waits on the lock, so a stop at any step ends it at once, and its server
 * stops on every end that is not a running preview, interruption included.
 */
export const startPreview = (
  previews: Previews,
  sessionId: string,
  leaseId: string,
): Effect.Effect<PreviewView, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      yield* cancelStart(previews, sessionId);
      const starting: Starting = {
        cancelled: yield* Deferred.make<true>(),
        scope: yield* Scope.make(),
        settled: yield* Deferred.make<true>(),
      };
      previews.starting.set(sessionId, starting);
      const exit = yield* Effect.exit(
        restore(
          Effect.raceFirst(
            startLocked(previews, sessionId, { leaseId, starting }),
            Deferred.await(starting.cancelled).pipe(
              Effect.andThen(Effect.fail(stoppedBeforeListening())),
            ),
          ),
        ),
      );
      yield* settleStart(previews, { sessionId, starting }, exit);
      return yield* exit;
    }),
  );

/**
 * Stops the Session's preview, or its start in progress; answers whether
 * either ran. It waits on no lock: a start of another Session that has not
 * listened yet never holds it up.
 */
export const stopPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<boolean> =>
  Effect.flatMap(cancelStart(previews, sessionId), (cancelled) =>
    Effect.map(
      stopRunning(previews, sessionId),
      (stopped) => cancelled || stopped,
    ),
  );

/** The Session ended: its preview stops, any start in progress with it, and the journal says why. */
export const stopEndedPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<void> =>
  cancelStart(previews, sessionId).pipe(
    Effect.andThen(stopRunning(previews, sessionId)),
    Effect.flatMap((stopped) =>
      stopped
        ? previews.onEnded(sessionId, {
            kind: "browser.preview.stopped",
            reason: "session_ended",
          } as const)
        : Effect.void,
    ),
  );

/** Stops every preview, as the browser service's scope ends: each start in progress, then each running preview. */
export const stopAllPreviews = (previews: Previews): Effect.Effect<void> =>
  Effect.forEach(
    [...previews.starting.keys()],
    (sessionId) => cancelStart(previews, sessionId),
    { discard: true },
  ).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        Effect.forEach(
          [...previews.running.keys()],
          (sessionId) => stopRunning(previews, sessionId),
          { discard: true },
        ),
      ),
    ),
  );
