import {
  Deferred,
  Effect,
  type Scope,
  Semaphore,
  SubscriptionRef,
} from "effect";

import { nextCompactId } from "../../id-generator/index.js";
import { NodeChanges } from "../../presentation/index.js";
import { CockpitError, mutate } from "../client/index.js";
import { applySessions } from "../portfolio/index.js";

import { followChanges, followRuntimes } from "./changes.js";
import { connect, loadIndex } from "./observe.js";
import {
  type Cockpit,
  type CockpitDependencies,
  initialState,
  type LifecycleAction,
  type LifecycleRequest,
  type LifecycleResult,
  type Link,
  publish,
  type Ref,
} from "./state.js";

const OPERATION = {
  archive: "session.archive",
  resume: "session.resume",
  stop: "session.stop",
} as const;

const prepareLifecycle =
  (ref: Ref) =>
  (
    action: LifecycleAction,
    sessionId: string,
  ): Effect.Effect<LifecycleRequest, CockpitError> =>
    Effect.gen(function* () {
      const session = (yield* SubscriptionRef.get(ref)).index.sessions.get(
        sessionId,
      );
      if (session === undefined)
        return yield* new CockpitError({
          message: "This Session is not in the current view.",
          operation: OPERATION[action],
          reason: "invalid",
        });
      return {
        action,
        commandId: yield* nextCompactId("command"),
        expectedRevision: session.revision,
        sessionId,
      };
    });

const send = (
  client: CockpitDependencies["client"],
  { action, ...parameters }: LifecycleRequest,
): Effect.Effect<LifecycleResult, CockpitError> => {
  switch (action) {
    case "archive":
      return mutate("session.archive", (options) =>
        client.archiveSession(parameters, options),
      );
    case "resume":
      return mutate("session.resume", (options) =>
        client.resumeSession(parameters, options),
      );
    case "stop":
      return mutate("session.stop", (options) =>
        client.stopSession(parameters, options),
      );
  }
};

const lifecycle =
  (deps: CockpitDependencies, ref: Ref) =>
  (request: LifecycleRequest): Effect.Effect<LifecycleResult, CockpitError> =>
    send(deps.client, request).pipe(
      Effect.tap((result) =>
        publish(ref, (state) => ({
          ...state,
          index: applySessions(state.index, [result.session]),
        })),
      ),
    );

/**
 * Loads the Node until it answers. The change feed and the runtime read start
 * once the first attempt ended, whatever it said, and run beside any retries.
 */
const keepCurrent = (link: Link, ref: Ref) =>
  Effect.gen(function* () {
    const attempted = yield* Deferred.make<boolean>();
    const first = loadIndex(link, ref).pipe(
      Effect.ensuring(Deferred.succeed(attempted, true)),
    );
    const follow = Effect.all(
      [followChanges(link, ref), followRuntimes(link, ref)],
      { concurrency: "unbounded", discard: true },
    );
    yield* Effect.all(
      [
        connect(link, ref, first),
        Deferred.await(attempted).pipe(Effect.andThen(follow)),
      ],
      { concurrency: "unbounded", discard: true },
    );
  });

const openLink = (deps: CockpitDependencies): Effect.Effect<Link> =>
  Effect.map(Semaphore.make(1), (loads) => ({ ...deps, loads }));

/**
 * Starts the cockpit for one Node inside the caller's scope: one bounded
 * index load, one change feed and one runtime read per interval, whatever the number
 * of Workspaces, Projects and Sessions it shows. A failed load retries with
 * backoff until the Node answers, and the change feed resubscribes on the same
 * backoff; closing the scope stops all three.
 */
export const makeCockpit = (
  deps: CockpitDependencies,
): Effect.Effect<Cockpit, never, NodeChanges | Scope.Scope> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make(initialState(deps.nodeId));
    const changes = yield* NodeChanges;
    const link = yield* openLink(deps);
    yield* Effect.forkScoped(
      keepCurrent(link, ref).pipe(Effect.provideService(NodeChanges, changes)),
    );
    return {
      changes: SubscriptionRef.changes(ref),
      current: SubscriptionRef.get(ref),
      lifecycle: lifecycle(deps, ref),
      prepareLifecycle: prepareLifecycle(ref),
      reload: Effect.ignore(loadIndex(link, ref)),
    };
  });
