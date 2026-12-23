import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { readFrames } from "./reader.js";
import { clientOver, transportFor } from "./request.js";
import {
  BridgeError,
  makeState,
  type NodeBridge,
  type State,
} from "./state.js";
import { attachSessionOver } from "./subscription.js";

const DEFAULT_HELLO_DEADLINE = Duration.seconds(20);

const startStreams = (state: State, handle: ChildProcessHandle) =>
  Effect.all(
    [
      Effect.addFinalizer(() => Queue.end(state.outgoing)),
      Stream.fromQueue(state.outgoing).pipe(
        Stream.encodeText,
        Stream.run(handle.stdin),
        Effect.ignore,
        Effect.ensuring(Queue.shutdown(state.outgoing)),
        Effect.forkScoped,
      ),
      Effect.forkScoped(readFrames(state, handle)),
    ],
    { discard: true },
  );

const awaitHello = (state: State, deadline: Duration.Input) =>
  Deferred.await(state.hello).pipe(
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () =>
        Effect.fail(
          new BridgeError({
            message: "The bridge did not greet in time.",
            reason: "deadline_exceeded",
          }),
        ),
    }),
  );

/**
 * Speaks the bridge protocol over a spawned `maia-node bridge` (for example
 * `ssh <host> <launcher>`). It waits for the ready frame, then exposes the
 * Node's client over it. The caller spawns the process (this module never
 * runs ssh). Closing the scope ends standard input, which drains and stops
 * the remote bridge.
 */
export const openNodeBridge = (
  handle: ChildProcessHandle,
  options: { readonly helloDeadline?: Duration.Input } = {},
): Effect.Effect<NodeBridge, BridgeError, Scope.Scope> =>
  Effect.gen(function* () {
    const state = yield* makeState;
    yield* startStreams(state, handle);
    const hello = yield* awaitHello(
      state,
      options.helloDeadline ?? DEFAULT_HELLO_DEADLINE,
    );
    return {
      attachSession: attachSessionOver(state),
      client: clientOver(state),
      closed: Effect.sync(() => state.closed),
      coordinator: clientOver(state, "coordinator"),
      coordinatorAttachSession: attachSessionOver(state, "coordinator"),
      hello,
      transport: transportFor(state),
    };
  });
