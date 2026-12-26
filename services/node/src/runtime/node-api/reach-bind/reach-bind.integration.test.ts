import { createServer, type Server } from "node:net";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
} from "@maiaos/protocol";
import { Effect, Logger, References, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../../../testing/processes/index.js";
import { NODE_API_MAX_CONNECTIONS, NodeApiServer } from "../index.js";
import {
  nextClose,
  nextFrame,
  openWebSocket,
  subscribe,
  subscriptionText,
} from "../testing/observation-socket.js";
import {
  acquireObservationPeer,
  input,
  observationCapacity,
  post,
  response,
  socketCapacity,
} from "../testing/server-fixture.js";

// D-230: what the reach listener does when it cannot open, how its requests
// carry the listener they came through, and what an observation socket without
// a credential receives. 127.0.0.2 stands for a private address, as in the
// sibling tests; they read Linux's socket tables, so they run on Linux.
const REACH_ADDRESS = "127.0.0.2";

type Logged = {
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly message: unknown;
};

const capture = (logged: Logged[]) =>
  Logger.layer([
    Logger.make(({ fiber, message }) => {
      logged.push({
        annotations: fiber.getRef(References.CurrentLogAnnotations),
        message,
      });
    }),
  ]);

const holdPort = (port: number): Effect.Effect<Server, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const holder = createServer();
      holder.listen({ host: REACH_ADDRESS, port }, () => {
        resume(Effect.succeed(holder));
      });
    }),
    (holder) =>
      Effect.callback<true>((resume) => {
        holder.close(() => {
          resume(Effect.succeed(true));
        });
      }),
  );

type Posted = { readonly method: string; readonly parameters: unknown };

/**
 * Posts each payload to a loopback listener and to a reach listener of one
 * Node whose executor records the requests it receives, and reports each
 * listener's statuses with the IDs of the requests that reached the executor.
 */
const postToBothListeners = async (payloads: readonly Posted[]) => {
  const reached: string[] = [];
  const probe = {
    ...input(),
    executeRequest: (request: { readonly messageId: string }) => {
      reached.push(request.messageId);
      return Effect.succeed({
        response: response(request.messageId),
        stop: false,
      });
    },
  };
  const statuses = (origin: string, prefix: string) =>
    Effect.forEach(payloads, ({ method, parameters }) =>
      Effect.promise(() =>
        post(origin, {
          body: JSON.stringify({
            kind: "request",
            messageId: `${prefix}_${method}`,
            payload: { method, parameters },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
        }).then(({ status }) => status),
      ),
    );
  const [onLoopback, onReach] = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* NodeApiServer;
        const port = yield* Effect.promise(() => freePort(REACH_ADDRESS));
        const loopback = yield* service.acquire(probe);
        const reach = yield* service.acquireReach(probe, {
          address: REACH_ADDRESS,
          port,
        });
        return [
          yield* statuses(loopback.origin, "loopback"),
          yield* statuses(reach.origin, "reach"),
        ] as const;
      }),
    ).pipe(Effect.provide(NodeApiServer.layer)),
  );
  return { onLoopback, onReach, reached };
};

/** Private-network upgrades that wait for their subscribe frame share this allowance alone. */
const pendingCapacity = socketCapacity - NODE_API_MAX_CONNECTIONS;

/** The private-network listener alone, on a free port. */
const withReachServer = <TValue, TError>(
  use: (origin: string) => Effect.Effect<TValue, TError>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const service = yield* NodeApiServer;
      const port = yield* Effect.promise(() => freePort(REACH_ADDRESS));
      const reach = yield* service.acquireReach(input(), {
        address: REACH_ADDRESS,
        port,
      });
      return yield* use(reach.origin);
    }),
  ).pipe(Effect.provide(NodeApiServer.layer));

/** Whether an upgrade opens, or the server's refusal of it. */
const upgradeOutcome = (origin: string) =>
  Effect.tryPromise(() => openWebSocket(origin)).pipe(
    Effect.match({
      onFailure: ({ cause }) => String(cause),
      onSuccess: (socket) => {
        socket.terminate();
        return "accepted";
      },
    }),
  );

/** Opens an observation and waits for its snapshot, so its handshake ended. */
const subscribedPeer = (origin: string, index: number) =>
  Effect.gen(function* () {
    const socket = yield* acquireObservationPeer(origin);
    const snapshot = yield* Effect.promise(() => {
      const frame = nextFrame(socket);
      subscribe(socket, { messageId: `pending_proof_${String(index)}` });
      return frame;
    });
    expect(snapshot.kind).toBe("snapshot");
    return socket;
  });

describe.skipIf(process.platform !== "linux")(
  "the private-network listener beyond its policy",
  () => {
    it("fails transport_failed for a bind the policy admits but the host cannot open, and leaves no listener or readiness", async () => {
      const before = listeningAddresses();
      const port = await freePort(REACH_ADDRESS);
      const logged: Logged[] = [];
      const error = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* holdPort(port);
            const service = yield* NodeApiServer;
            return yield* Effect.flip(
              service.acquireReach(input(), { address: REACH_ADDRESS, port }),
            );
          }),
        ).pipe(
          Effect.provide(NodeApiServer.layer),
          Effect.provide(capture(logged)),
        ),
      );
      expect(error).toMatchObject({ code: "transport_failed" });
      expect(listenersSince(before)).toEqual([]);
      expect(
        JSON.stringify(logged.map(({ message }) => message)),
      ).not.toContain("maia.node.reach_ready");
    });

    it("marks each request with the listener that took it and its peer", async () => {
      const logged: Logged[] = [];
      const seen: (readonly [unknown, unknown])[] = [];
      const probe = {
        ...input(),
        executeRequest: (request: { readonly messageId: string }) =>
          Effect.gen(function* () {
            const { attributes } = yield* Effect.orDie(Effect.currentSpan);
            seen.push([attributes.get("listener"), attributes.get("peer")]);
            yield* Effect.logInfo("probe");
            return { response: response(request.messageId), stop: false };
          }),
      };
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* NodeApiServer;
            const port = yield* Effect.promise(() => freePort(REACH_ADDRESS));
            const loopback = yield* service.acquire(probe);
            const reach = yield* service.acquireReach(probe, {
              address: REACH_ADDRESS,
              port,
            });
            yield* Effect.promise(() => post(loopback.origin));
            yield* Effect.promise(() => post(reach.origin));
          }),
        ).pipe(
          Effect.provide(NodeApiServer.layer),
          Effect.provide(capture(logged)),
        ),
      );
      expect(seen.map(([listener]) => listener)).toEqual(["loopback", "reach"]);
      expect(seen.map(([, peer]) => peer)).toEqual([
        expect.stringMatching(/^127\./u),
        expect.stringMatching(/^127\./u),
      ]);
      const probes = logged.filter(({ message }) =>
        JSON.stringify(message).includes("probe"),
      );
      expect(probes.map(({ annotations }) => annotations.listener)).toEqual([
        "loopback",
        "reach",
      ]);
      // The capture sees the readiness line of a listener that opens.
      expect(JSON.stringify(logged.map(({ message }) => message))).toContain(
        "maia.node.reach_ready",
      );
    });

    it("serves node.reach.show on the reach listener and refuses a preview and a confirmation, which loopback serves", async () => {
      const { onLoopback, onReach, reached } = await postToBothListeners([
        { method: "node.reach.show", parameters: {} },
        {
          method: "node.reach.preview",
          parameters: { change: {}, commandId: "command_reach" },
        },
        {
          method: "node.reach.confirm",
          parameters: {
            change: {},
            commandId: "command_reach",
            inputDigest: "a".repeat(64),
            proof: "p".repeat(43),
            revision: "0",
            validUntil: "2026-11-19T10:00:30.000Z",
          },
        },
      ]);
      expect(onLoopback).toEqual([200, 200, 200]);
      expect(onReach).toEqual([200, 403, 403]);
      expect(reached).toEqual([
        "loopback_node.reach.show",
        "loopback_node.reach.preview",
        "loopback_node.reach.confirm",
        "reach_node.reach.show",
      ]);
    });

    it("refuses a secret preview and a secret confirmation on the reach listener, so a value never crosses the private network", async () => {
      const { onLoopback, onReach, reached } = await postToBothListeners([
        { method: "secret.set.preview", parameters: { name: "deploy_key" } },
        {
          method: "secret.set.confirm",
          parameters: {
            commandId: "command_secret",
            expectedRevision: "0",
            expiresAt: "2026-11-24T10:05:00.000Z",
            inputDigest: `sha256:${"a".repeat(64)}`,
            name: "deploy_key",
            secretValue: "fake-value-not-real",
          },
        },
      ]);
      expect(onLoopback).toEqual([200, 200]);
      expect(onReach).toEqual([403, 403]);
      expect(reached).toEqual([
        "loopback_secret.set.preview",
        "loopback_secret.set.confirm",
      ]);
    });

    it("closes an observation socket that subscribes without a credential and streams nothing", async () => {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* NodeApiServer;
            const port = yield* Effect.promise(() => freePort(REACH_ADDRESS));
            const reach = yield* service.acquireReach(input(), {
              address: REACH_ADDRESS,
              port,
            });
            const socket = yield* Effect.promise(() =>
              openWebSocket(reach.origin),
            );
            const frames: unknown[] = [];
            socket.on("message", (data) => frames.push(data.toString()));
            const { authentication: _omitted, ...withoutCredential } =
              JSON.parse(subscriptionText()) as Record<string, unknown>;
            socket.send(JSON.stringify(withoutCredential));
            const closed = yield* Effect.promise(() => nextClose(socket));
            expect(closed.code).toBe(
              NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
            );
            expect(frames).toEqual([]);
          }),
        ).pipe(Effect.provide(NodeApiServer.layer)),
      );
    });

    it("holds only a pending permit for an upgrade until its subscription authenticates, and its deadline releases it", () =>
      Effect.runPromise(
        withReachServer((origin) =>
          Effect.gen(function* () {
            const idle = yield* Effect.forEach(
              Array.from({ length: pendingCapacity }),
              () => acquireObservationPeer(origin),
            );
            expect(yield* upgradeOutcome(origin)).toContain("400");
            const closes = idle.map((socket) => nextClose(socket));
            yield* TestClock.adjust("5 seconds");
            const closed = yield* Effect.promise(() => Promise.all(closes));
            expect(closed.map(({ reason }) => reason)).toEqual(
              idle.map(() => "deadline_exceeded"),
            );
            // Unauthenticated handshakes hold no observation slot: every
            // established stream still opens beside them, and HTTP still runs.
            yield* Effect.forEach(
              Array.from({ length: pendingCapacity - 1 }),
              () => acquireObservationPeer(origin),
            );
            yield* Effect.forEach(
              Array.from({ length: observationCapacity }),
              (_, index) => subscribedPeer(origin, index),
            );
            const result = yield* Effect.promise((signal) =>
              post(origin, { signal }),
            );
            expect(result.status).toBe(200);
            yield* Effect.promise(() => result.arrayBuffer());
          }).pipe(
            Effect.scoped,
            Effect.raceFirst(
              TestClock.withLive(Effect.sleep("8 seconds")).pipe(
                Effect.andThen(
                  Effect.fail(
                    new Error("Pending handshake fixture timed out."),
                  ),
                ),
              ),
            ),
          ),
        ).pipe(Effect.provide(TestClock.layer())),
      ));
  },
);
