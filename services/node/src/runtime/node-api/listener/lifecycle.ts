import type { Server } from "node:http";
import type { Socket } from "node:net";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import { NODE_API_WEBSOCKET_CLOSE_CODES } from "@maiaos/protocol";
import { Cause, Deferred, Effect, Exit, Option } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import type { ListenerBind } from "../http-routes/index.js";

const GRACEFUL_CLOSE_DEADLINE = "7 seconds";

const FORCED_CLOSE_DEADLINE = "2 seconds";

export type RuntimeServer = {
  readonly httpServer: Server;
  readonly sockets: Set<Socket>;
  readonly webSockets: Set<NodeWS.WebSocket>;
  readonly webSocketServer: NodeWS.WebSocketServer;
};

const beginHttpClose = (
  runtime: RuntimeServer,
  closed: Deferred.Deferred<true>,
): void => {
  if (!runtime.httpServer.listening) {
    Deferred.doneUnsafe(closed, Effect.succeed(true));
    return;
  }
  runtime.webSockets.forEach((socket) => {
    if (socket.readyState === NodeWS.WebSocket.OPEN) {
      socket.close(
        NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
        "server_shutdown",
      );
    }
  });
  runtime.httpServer.close((error) => {
    Deferred.doneUnsafe(
      closed,
      error === undefined
        ? Effect.succeed(true)
        : Effect.logError(
            "maia.node.http_close_failed",
            new Map<string, unknown>([["code", "transport_failed"]]),
          ).pipe(Effect.as(true)),
    );
  });
};

const forceNativeClose = (
  runtime: RuntimeServer,
  closed: Deferred.Deferred<true>,
) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      runtime.webSockets.forEach((socket) => {
        socket.terminate();
      });
      runtime.sockets.forEach((socket) => socket.destroy());
    });
    const forced = yield* Deferred.await(closed).pipe(
      Effect.timeoutOption(FORCED_CLOSE_DEADLINE),
    );
    if (Option.isNone(forced)) {
      yield* Effect.logError("maia.node.http_forced_close_deadline");
    }
  });

type ForceCloseRuntimeInput = {
  readonly closed: Deferred.Deferred<true>;
  readonly forceTeardown: Effect.Effect<void>;
  readonly requestForce: Effect.Effect<void>;
  readonly runtime: RuntimeServer;
};

const forceCloseRuntime = Effect.fn("NodeApiServer.forceClose")(function* (
  input: ForceCloseRuntimeInput,
) {
  // Force notification and native closure progress independently. Owned worker
  // teardown starts after both settle, preserving callback ownership.
  const [forceExit, nativeCloseExit] = yield* Effect.all(
    [
      input.requestForce.pipe(Effect.exit),
      forceNativeClose(input.runtime, input.closed).pipe(Effect.exit),
    ],
    { concurrency: "unbounded" },
  );
  const teardownExit = yield* input.forceTeardown.pipe(Effect.exit);
  const failureCauses: Cause.Cause<never>[] = [];
  if (Exit.isFailure(forceExit)) failureCauses.push(forceExit.cause);
  if (Exit.isFailure(nativeCloseExit))
    failureCauses.push(nativeCloseExit.cause);
  if (Exit.isFailure(teardownExit)) failureCauses.push(teardownExit.cause);
  const firstFailure = failureCauses[0];
  if (firstFailure !== undefined) {
    return yield* Effect.failCause(
      failureCauses
        .slice(1)
        .reduce(
          (combined, cause) => Cause.combine(combined, cause),
          firstFailure,
        ),
    );
  }
});

type CloseRuntimeInput = {
  readonly awaitIdle: Effect.Effect<void>;
  readonly forceTeardown: Effect.Effect<void>;
  readonly requestForce: Effect.Effect<void>;
  readonly runtime: RuntimeServer;
};

export const closeRuntime = Effect.fn("NodeApiServer.close")(function* (
  input: CloseRuntimeInput,
) {
  const closed = yield* Deferred.make<true>();
  yield* Effect.sync(() => {
    beginHttpClose(input.runtime, closed);
  });
  // Disconnected callers can leave dispatched work behind after native close.
  // Both transport and owned fibers must drain within the same grace budget.
  const graceful = yield* Deferred.await(closed).pipe(
    Effect.andThen(input.awaitIdle),
    Effect.timeoutOption(GRACEFUL_CLOSE_DEADLINE),
  );
  if (Option.isSome(graceful)) return;
  yield* forceCloseRuntime({
    closed,
    forceTeardown: input.forceTeardown,
    requestForce: input.requestForce,
    runtime: input.runtime,
  });
});

type PortResume = (effect: Effect.Effect<number, NodeRuntimeError>) => void;

/**
 * Opens the listener. A bind with a `preferredPort` tries that port first.
 * When the port fails to bind, the listener binds its own port once more; any
 * other failure ends the start as before.
 */
class HttpListenerStartup {
  private fallbackPending = false;

  readonly onError = (error: Error): void => {
    this.cleanup();
    if (this.fallbackPending) {
      this.fallbackPending = false;
      this.listen(this.bind.port);
      return;
    }
    this.resume(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API listener could not start.",
        ),
      ),
    );
  };

  readonly onListening = (): void => {
    this.cleanup();
    const address = this.server.address();
    this.resume(
      address === null || typeof address === "string"
        ? Effect.fail(
            makeNodeRuntimeError(
              "transport_failed",
              "The Node API listener did not expose a TCP port.",
            ),
          )
        : Effect.succeed(address.port),
    );
  };

  constructor(
    private readonly server: Server,
    private readonly bind: ListenerBind,
    private readonly resume: PortResume,
  ) {}

  register(): Effect.Effect<unknown> {
    this.fallbackPending = this.bind.preferredPort !== undefined;
    this.listen(this.bind.preferredPort ?? this.bind.port);
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private listen(port: number): void {
    this.server.once("error", this.onError);
    this.server.once("listening", this.onListening);
    this.server.listen({ host: this.bind.host, port });
  }

  private cleanup(): void {
    this.server.off("error", this.onError);
    this.server.off("listening", this.onListening);
  }
}

export const listenHttpServer = (
  server: Server,
  bind: ListenerBind,
): Effect.Effect<number, NodeRuntimeError> =>
  Effect.callback<number, NodeRuntimeError>((resume) =>
    new HttpListenerStartup(server, bind, resume).register(),
  );
