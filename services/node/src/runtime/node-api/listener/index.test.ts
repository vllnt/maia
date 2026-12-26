import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  nextClose,
  nextFrame,
  openWebSocket,
  subscribe,
} from "../testing/observation-socket.js";
import { withServer } from "../testing/server-fixture.js";

const refusedUpgradeStatus = (origin: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}/api/v1/observations`,
      NODE_API_WEBSOCKET_PROTOCOL,
      { origin: "https://attacker.example" },
    );
    socket.once("open", () => {
      socket.close();
      reject(new Error("The upgrade was accepted."));
    });
    socket.once("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
    });
    socket.once("error", () => {
      // The unexpected-response event already settled the promise.
    });
  });

describe("Node API listener", () => {
  it("closes a live observation on scoped shutdown and stops accepting", async () => {
    const served = await Effect.runPromise(
      withServer((origin) =>
        Effect.promise(async () => {
          const socket = await openWebSocket(origin);
          const closed = nextClose(socket);
          subscribe(socket);
          await nextFrame(socket);
          return { closed, origin };
        }),
      ),
    );

    expect(await served.closed).toMatchObject({
      code: NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
      reason: "server_shutdown",
    });
    await expect(fetch(served.origin)).rejects.toThrow();
  });

  it("refuses an observation upgrade that carries a browser origin", () =>
    Effect.runPromise(
      withServer((origin) =>
        Effect.promise(async () => {
          expect(await refusedUpgradeStatus(origin)).toBeGreaterThanOrEqual(
            400,
          );
        }),
      ),
    ));
});
