import type { PortLease } from "@maiaos/protocol";
import {
  Cause,
  type Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Option,
  Schedule,
  type Scope,
} from "effect";

import type { PortProbe } from "../../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ManagedProcessExit } from "../../runtime/process/resource/contract/index.js";
import { wrapStoreRead } from "../../storage/journal/index.js";
import { PREVIEW_HOST } from "../network/index.js";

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

/** Where a preview stands: a start, a running preview, one a stop ended, or one whose server exited by itself. */
type PreviewState = "exited" | "running" | "starting" | "stopped";

/**
 * One preview fiber's state; each change is one step, so one caller wins
 * each move out of `running`. `broke` holds why the browser host broke
 * as the preview ended, for the stop that ended it.
 */
type PreviewRun = { broke?: NodeRuntimeError; state: PreviewState };

/** What a preview reads of a Session's port lease. */
type LeasedPorts = { readonly lease: Pick<PortLease, "leaseId" | "ports"> };

/** What the browser service gives its previews. */
export type PreviewsInput = {
  readonly host: Pick<BrowserHostService, "allowPreview">;
  /** Records how a preview's server ended by itself, or why the Node stopped it. */
  readonly onEnded: (
    sessionId: string,
    ended: PreviewEnding,
  ) => Effect.Effect<void>;
  readonly previewServers?: PreviewServers;
  readonly probe: PortProbe;
  readonly readLeases: (sessionId: string) => readonly LeasedPorts[];
};

/** The previews of one browser service, one per Session at most. */
export type Previews = PreviewsInput & {
  /** Each Session's preview fiber, from its start until its server stopped; the map closes as the browser service's scope ends. */
  readonly fibers: FiberMap.FiberMap<string>;
  /** Each port a preview holds, across Sessions, with its Session; it leaves once that server stopped. */
  readonly ports: Map<number, string>;
  /** Where each preview fiber stands. */
  readonly runs: WeakMap<Fiber.Fiber<unknown, unknown>, PreviewRun>;
  /** Holds once the browser service's scope stopped every preview. */
  readonly stopped: Deferred.Deferred<true>;
};

/**
 * The browser service's previews: its scope ends every preview fiber and
 * waits until each server stopped, then completes `stopped`. The scope
 * runs its finalizers one at a time, last added first, so `stopped`
 * holds once the map closed and not before.
 */
export const makePreviews = (
  input: PreviewsInput,
): Effect.Effect<Previews, never, Scope.Scope> =>
  Effect.gen(function* () {
    const stopped = yield* Deferred.make<true>();
    yield* Effect.addFinalizer(() => Deferred.succeed(stopped, true));
    const fibers = yield* FiberMap.make<string>();
    return { ...input, fibers, ports: new Map(), runs: new WeakMap(), stopped };
  });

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
 * Holds `port` for this preview, across Sessions, until its scope closed
 * and so its server stopped; a start of another Session on that port fails.
 */
const holdPort = (
  previews: Previews,
  sessionId: string,
  port: number,
): Effect.Effect<void, NodeRuntimeError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      if (previews.ports.has(port))
        return Effect.fail(
          previewFailed(
            `Another Session's preview holds port ${String(port)}: stop it, or lease another port.`,
          ),
        );
      previews.ports.set(port, sessionId);
      return Effect.void;
    }),
    () => Effect.sync(() => previews.ports.delete(port)),
  );

const stoppedBeforeStart = () =>
  previewFailed(
    "The preview stopped before it started, and the Node stopped its dev server.",
  );

const logReady = (sessionId: string, port: number) =>
  Effect.logInfo(
    "maia.node.browser.preview_ready",
    new Map<string, unknown>([
      ["port", port],
      ["sessionId", sessionId],
    ]),
  );

/** What one preview fiber runs: the leased port, the dev servers, the Session, its state and the start's answer. */
type PreviewTarget = {
  readonly port: number;
  readonly ready: Deferred.Deferred<true, NodeRuntimeError>;
  readonly run: PreviewRun;
  readonly servers: PreviewServers;
  readonly sessionId: string;
};

/** Fails when the server already exited, so a start whose server ended as it admitted the URL fails. */
const requireRunning = (
  exited: Fiber.Fiber<ManagedProcessExit, NodeRuntimeError>,
  port: number,
): Effect.Effect<void, NodeRuntimeError> => {
  const ended = exited.pollUnsafe();
  return ended === undefined
    ? Effect.void
    : Effect.fail(
        previewFailed(
          `The dev server ${Exit.isSuccess(ended) ? exitText(ended.value) : "ended"} before its preview started on port ${String(port)}.`,
        ),
      );
};

/**
 * In one scope: holds the port, checks that nothing listens on it, starts
 * the server, waits until it listens and admits its URL, then, unless the
 * server already exited, answers the start and waits for the server's
 * exit. Closing the scope revokes the URL, stops the server and frees
 * the port, in that order.
 */
const runPreview = (
  previews: Previews,
  target: PreviewTarget,
): Effect.Effect<
  Exit.Exit<ManagedProcessExit, NodeRuntimeError>,
  NodeRuntimeError
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const { port, ready, servers, sessionId } = target;
      yield* holdPort(previews, sessionId, port);
      yield* requireFreePort(previews, port);
      const server = yield* servers.start(sessionId, port);
      const exited = yield* Effect.forkScoped(server.exit, {
        startImmediately: true,
      });
      yield* awaitReady(previews, { exit: Fiber.join(exited) }, port);
      yield* Effect.acquireRelease(
        previews.host.allowPreview(sessionId, port),
        () => previews.host.allowPreview(sessionId),
      );
      yield* requireRunning(exited, port);
      Deferred.doneUnsafe(ready, Effect.succeed(true));
      yield* logReady(sessionId, port);
      return yield* Fiber.await(exited);
    }),
  );

/** The server exited by itself: a running preview records how, and a start records nothing. */
const recordExit = (
  previews: Previews,
  target: PreviewTarget,
  ended: Exit.Exit<ManagedProcessExit, NodeRuntimeError>,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const { run, sessionId } = target;
    const was = run.state;
    if (was === "running" || was === "starting") run.state = "exited";
    if (was !== "running") return Effect.void;
    const exit = Exit.isSuccess(ended) ? ended.value : undefined;
    return previews.onEnded(sessionId, {
      kind: "browser.preview.exited",
      ...(exit?.state === "exited"
        ? { code: exit.code, signal: exit.signal }
        : {}),
      state: exit?.state ?? "unknown",
    });
  });

/**
 * A preview ended before its server's exit: the start learns why, and a
 * defect reaches the log and `broke`, since the browser may still admit
 * the preview's URL.
 */
const answerEnd = (
  target: PreviewTarget,
  cause: Cause.Cause<NodeRuntimeError>,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    Deferred.doneUnsafe(
      target.ready,
      Cause.hasInterruptsOnly(cause)
        ? Effect.fail(stoppedBeforeStart())
        : Effect.failCause(cause),
    );
    if (!Cause.hasDies(cause)) return Effect.void;
    target.run.broke = previewFailed(
      `The browser host broke as the preview on port ${String(target.port)} ended, and may still admit its URL: close the Session's browser.`,
    );
    return Effect.logError("maia.node.browser.preview_broke", cause);
  });

/**
 * One preview's fiber, forked uninterruptible: it waits until the
 * Session's previous preview ended, then runs interruptibly until its
 * server exits. No failure leaves it, so none fails the map.
 */
const previewFiber = (
  previews: Previews,
  target: PreviewTarget,
  previous: Fiber.Fiber<unknown, unknown> | undefined,
): Effect.Effect<void> =>
  Effect.yieldNow.pipe(
    Effect.andThen(
      previous === undefined ? Effect.void : Fiber.await(previous),
    ),
    Effect.andThen(Effect.interruptible(runPreview(previews, target))),
    Effect.flatMap((ended) => recordExit(previews, target, ended)),
    Effect.catchCause((cause) => answerEnd(target, cause)),
  );

/**
 * Forks the Session's new preview fiber, not yet interruptible, and
 * installs it in place of the previous one, which the map interrupts and
 * the new fiber waits for. An observer answers a start whose fiber ended
 * before it did.
 */
const forkPreview = (
  previews: Previews,
  target: Omit<PreviewTarget, "ready" | "run">,
  context: Context.Context<never>,
) => {
  const previous = Option.getOrUndefined(
    FiberMap.getUnsafe(previews.fibers, target.sessionId),
  );
  const run: PreviewRun = { state: "starting" };
  const ready = Deferred.makeUnsafe<true, NodeRuntimeError>();
  const fiber = Effect.runForkWith(context)(
    previewFiber(previews, { ...target, ready, run }, previous),
    { uninterruptible: true },
  );
  previews.runs.set(fiber, run);
  fiber.addObserver(() =>
    Deferred.doneUnsafe(ready, Effect.fail(stoppedBeforeStart())),
  );
  FiberMap.setUnsafe(previews.fibers, target.sessionId, fiber);
  return { fiber, ready, run };
};

/** In one step: refuses once the previews closed, or forks the Session's new preview fiber. */
const launch = (
  previews: Previews,
  target: Omit<PreviewTarget, "ready" | "run">,
) =>
  Effect.flatMap(Effect.context(), (context) =>
    Effect.suspend(() =>
      previews.fibers.state._tag === "Closed"
        ? Effect.fail(
            previewFailed(
              "The Node is stopping its previews and starts no other.",
            ),
          )
        : Effect.succeed(forkPreview(previews, target, context)),
    ),
  );

/**
 * Launches the preview and waits, interruptibly, for its answer. A start
 * whose preview listened and was not stopped makes it the running
 * preview; any other end, an interrupt included, ends the preview and
 * returns once its server stopped.
 */
const runStart = (
  previews: Previews,
  target: Omit<PreviewTarget, "ready" | "run">,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { fiber, ready, run } = yield* launch(previews, target);
      const answer = yield* Effect.exit(restore(Deferred.await(ready)));
      if (Exit.isSuccess(answer) && run.state === "starting") {
        run.state = "running";
        return;
      }
      yield* Fiber.interrupt(fiber);
      return yield* Exit.isFailure(answer)
        ? answer
        : Effect.fail(stoppedBeforeStart());
    }),
  );

/**
 * Starts the Session's dev server on its leased port and admits that one
 * loopback URL in its browser. It checks the lease first, then replaces
 * the Session's preview and waits until the earlier one stopped; the port
 * must be free and no other Session's preview may hold it, so the page
 * the browser opens is this server's. A stop or an interrupt before the
 * start answers ends the preview, and the start returns once its server
 * stopped.
 */
export const startPreview = (
  previews: Previews,
  sessionId: string,
  leaseId: string,
): Effect.Effect<PreviewView, NodeRuntimeError> =>
  Effect.gen(function* () {
    const servers = yield* serversOf(previews);
    const port = yield* leasedPort(previews, sessionId, leaseId);
    yield* runStart(previews, { port, servers, sessionId });
    return { leaseId, port, url: `http://${PREVIEW_HOST}:${String(port)}/` };
  });

/**
 * In one step, marks the Session's preview stopped and asks its fiber to
 * end; answers the fiber and where it stood, or nothing when none runs.
 */
const takePreview = (previews: Previews, sessionId: string) => {
  const fiber = Option.getOrUndefined(
    FiberMap.getUnsafe(previews.fibers, sessionId),
  );
  const run = fiber === undefined ? undefined : previews.runs.get(fiber);
  if (fiber === undefined || run === undefined) return;
  const was = run.state;
  const won = was === "running" || was === "starting";
  if (won) run.state = "stopped";
  fiber.interruptUnsafe();
  return { fiber, run, was, won };
};

/** With no preview to stop, waits until a shutdown under way stopped every preview. */
const untilShutDown = (previews: Previews): Effect.Effect<void> =>
  previews.fibers.state._tag === "Closed"
    ? Deferred.await(previews.stopped)
    : Effect.void;

/**
 * Stops the Session's preview, or its start, and returns once its server
 * stopped. Answers whether this stop ended one, so of overlapping stops
 * one answers true; that one fails when the browser host broke as the
 * preview ended.
 */
export const stopPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<boolean, NodeRuntimeError> =>
  Effect.suspend(() => {
    const taken = takePreview(previews, sessionId);
    if (taken === undefined)
      return untilShutDown(previews).pipe(Effect.as(false));
    const { fiber, run, won } = taken;
    return Fiber.await(fiber).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          won && run.broke !== undefined
            ? Effect.fail(run.broke)
            : Effect.succeed(won),
        ),
      ),
    );
  });

/** The Session ended: its preview stops, any start with it, and the journal records a running preview it stopped. */
export const stopEndedPreview = (
  previews: Previews,
  sessionId: string,
): Effect.Effect<void> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      const taken = takePreview(previews, sessionId);
      if (taken === undefined) return restore(untilShutDown(previews));
      const stopping = restore(Effect.asVoid(Fiber.await(taken.fiber)));
      return taken.was === "running"
        ? stopping.pipe(
            Effect.ensuring(
              previews.onEnded(sessionId, {
                kind: "browser.preview.stopped",
                reason: "session_ended",
              }),
            ),
          )
        : stopping;
    }),
  );
