import { EventEmitter } from "node:events";
import { Server, Socket } from "node:net";

import { Effect, type Scope } from "effect";

/** An `emit` that gives each connection accepted on `port` the peer `address`, then emits as usual. */
const emitWithPeer = (port: number, address: string) =>
  function emit(this: Server, event: string | symbol, ...rest: unknown[]) {
    const bound = this.address();
    const [socket] = rest;
    if (
      event === "connection" &&
      socket instanceof Socket &&
      typeof bound === "object" &&
      bound?.port === port
    )
      Object.defineProperty(socket, "remoteAddress", { value: address });
    return EventEmitter.prototype.emit.call(this, event, ...rest);
  };

/**
 * Makes every connection a listener on `port` accepts report `address` as its
 * peer, as a caller from that address would, until the scope closes. A kernel
 * hands a loopback listener loopback peers alone, and a test cannot count on
 * its host owning an address outside the private ranges, so the accepted
 * socket's peer address is the one value this sets. The caller's own socket
 * and every other listener keep the real values.
 */
export const spoofSocketPeer = (
  port: number,
  address: string,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      Reflect.set(Server.prototype, "emit", emitWithPeer(port, address));
    }),
    () =>
      Effect.sync(() => {
        Reflect.deleteProperty(Server.prototype, "emit");
      }),
  );
