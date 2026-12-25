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
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ManagedProcessExit } from "../../runtime/process/resource/contract/index.js";
import { PREVIEW_HOST } from "../network/index.js";

import {
  exitText,
  holdPort,
  leasedPort,
  logReady,
  previewFailed,
  type PreviewRun,
  type Previews,
  type PreviewServer,
  type PreviewServers,
  type PreviewView,
  requireFreePort,
  serversOf,
  stoppedBeforeStart,
} from "./preview-setup.js";
export {
  deferredPreviewServers,
  makePreviews,
  type PreviewEnding,
  type Previews,
  type PreviewServer,
  type PreviewServers,
  type PreviewsInput,
  type PreviewView,
} from "./preview-setup.js";

/** How long a dev server has to listen on its port. */
const READY_WITHIN = Duration.seconds(60);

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
