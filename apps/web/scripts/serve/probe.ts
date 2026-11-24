import { connect } from "node:net";

import { Effect } from "effect";

import { LOOPBACK } from "./forward.ts";

/** Whether anything accepts a connection on a loopback port right now. Interrupting it closes the probe. */
export const acceptsConnections = (port: number): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const socket = connect(port, LOOPBACK);
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once("error", () => {
      socket.destroy();
      resume(Effect.succeed(false));
    });
    return Effect.sync(() => {
      socket.destroy();
    });
  });
