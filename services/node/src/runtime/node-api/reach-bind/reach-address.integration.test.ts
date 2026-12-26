import { request as httpRequest } from "node:http";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_PRINCIPAL_HEADER,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Effect, Exit, Scope } from "effect";
import { describe, expect, it } from "vitest";

import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../../../testing/processes/index.js";
import { NodeApiServer } from "../index.js";
import {
  nextClose,
  nextFrame,
  subscribe,
  token,
} from "../testing/observation-socket.js";
import {
  acquireHeaderPeer,
  input,
  post,
  requestEnvelope,
  response,
  socketCapacity,
  withServer,
} from "../testing/server-fixture.js";

type NodeApiServerInput = ReturnType<typeof input>;

// D-230: the private-network listener sits beside the loopback one. These
// tests bind a second address in the loopback range (127.0.0.2) on a port the
// test owns, which exercises the same code path as a private address and needs no
// host network change. They read Linux's socket tables, so they run on Linux.

const REACH_ADDRESS = "127.0.0.2";
const OPERATOR_BODY = JSON.stringify(requestEnvelope("request_reach_01"));
const AUTHENTICATION_FAILED = {
  payload: { error: { code: "authentication_failed" }, ok: false },
};

type Origins = { readonly loopback: string; readonly reach: string };

const portOf = (origin: string): number => Number(new URL(origin).port);

/** Executors that count the requests that reach them, Session requests included. */
const countingInput = (calls: { count: number }): NodeApiServerInput => {
  const base = input();
  return {
    ...base,
    executeRequest: (request, provided) => {
      calls.count += 1;
      return base.executeRequest(request, provided);
    },
    executeSessionRequest: (request) => {
      calls.count += 1;
      return Effect.succeed({
        response: response(request.messageId),
        stop: false,
      });
    },
  };
};

const withReach = <TValue, TError>(
  use: (origins: Origins) => Effect.Effect<TValue, TError, Scope.Scope>,
  serverInput = input(),
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const service = yield* NodeApiServer;
      const port = yield* Effect.promise(() => freePort(REACH_ADDRESS));
      const loopback = yield* service.acquire(serverInput);
      const reach = yield* service.acquireReach(serverInput, {
        address: REACH_ADDRESS,
        port,
      });
      return yield* use({ loopback: loopback.origin, reach: reach.origin });
    }),
  ).pipe(Effect.provide(NodeApiServer.layer));

type Sent = { readonly body: unknown; readonly status: number };

/** One operation request with full control of the Host and the credentials. */
const send = (
  origin: string,
  options: {
    readonly anonymous?: boolean;
    readonly authorization?: string;
    readonly extraHeaders?: readonly (readonly [string, string])[];
    readonly host?: string;
  } = {},
) =>
  Effect.callback<Sent, Error>((resume) => {
    const url = new URL(origin);
    const headers: string[] = [
      "host",
      options.host ?? url.host,
      "content-type",
      "application/json",
      "content-length",
      String(Buffer.byteLength(OPERATOR_BODY)),
    ];
    if (options.anonymous !== true)
      headers.push("authorization", options.authorization ?? `Bearer ${token}`);
    (options.extraHeaders ?? []).forEach(([name, value]) => {
      headers.push(name, value);
    });
    const outgoing = httpRequest(
      {
        headers,
        host: url.hostname,
        method: "POST",
        path: "/api/v1/operations",
        port: Number(url.port),
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.once("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resume(
            Effect.succeed({
              body: text === "" ? undefined : (JSON.parse(text) as unknown),
              status: incoming.statusCode ?? 0,
            }),
          );
        });
      },
    );
    outgoing.once("error", (error) => {
      resume(Effect.fail(error));
    });
    outgoing.end(OPERATOR_BODY);
    return Effect.sync(() => {
      outgoing.destroy();
    });
  });

describe.skipIf(process.platform !== "linux")(
  "the private-network listener",
  () => {
    it("adds no listener beyond loopback to a default start", async () => {
      const before = listeningAddresses();
      const origin = await Effect.runPromise(
        withServer((value) =>
          Effect.sync(() => {
            expect(listenersSince(before)).toEqual([
              `127.0.0.1:${String(portOf(value))}`,
            ]);
            return value;
          }),
        ),
      );
      expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
      expect(listenersSince(before)).toEqual([]);
    });

    it("adds exactly the reach address and port beside loopback", async () => {
      const before = listeningAddresses();
      await Effect.runPromise(
        withReach((origins) =>
          Effect.sync(() => {
            expect(origins.reach).toMatch(/^http:\/\/127\.0\.0\.2:\d+$/u);
            expect(listenersSince(before)).toEqual(
              [
                `127.0.0.1:${String(portOf(origins.loopback))}`,
                `127.0.0.2:${String(portOf(origins.reach))}`,
              ].sort(),
            );
          }),
        ),
      );
      expect(listenersSince(before)).toEqual([]);
    });

    it("refuses a request without credentials and never runs it", async () => {
      const calls = { count: 0 };
      await Effect.runPromise(
        withReach(
          (origins) =>
            Effect.gen(function* () {
              const missing = yield* send(origins.reach, {
                anonymous: true,
              });
              expect(missing.status).toBe(401);
              expect(missing.body).toMatchObject(AUTHENTICATION_FAILED);
              const empty = yield* send(origins.reach, {
                authorization: "Bearer ",
              });
              expect(empty.status).toBe(401);
              const basic = yield* send(origins.reach, {
                authorization: `Basic ${token}`,
              });
              expect(basic.status).toBe(401);
              expect(calls.count).toBe(0);
            }),
          countingInput(calls),
        ),
      );
    });

    it("refuses a wrong bearer and admits the right one", async () => {
      const calls = { count: 0 };
      await Effect.runPromise(
        withReach(
          (origins) =>
            Effect.gen(function* () {
              const wrong = yield* Effect.promise(() =>
                post(origins.reach, { credential: `${token.slice(1)}x` }),
              );
              expect(wrong.status).toBe(401);
              expect(calls.count).toBe(0);
              const right = yield* Effect.promise(() => post(origins.reach));
              expect(right.status).toBe(200);
              expect(calls.count).toBe(1);
            }),
          countingInput(calls),
        ),
      );
    });

    // The same headers that loopback admits (the control) fail on reach, which
    // carries the operator's bearer and nothing else.
    it.each([
      [
        "a Session credential",
        { authorization: `Maia-Session ${"A".repeat(43)}` },
      ],
      [
        "the coordinator mark",
        {
          extraHeaders: [
            [NODE_API_PRINCIPAL_HEADER, NODE_API_COORDINATOR_PRINCIPAL],
          ],
        },
      ],
    ] as const)(
      "refuses %s on reach that loopback admits",
      async (_label, options) => {
        const calls = { count: 0 };
        await Effect.runPromise(
          withReach(
            (origins) =>
              Effect.gen(function* () {
                const control = yield* send(origins.loopback, options);
                expect(control.status).toBe(200);
                expect(calls.count).toBe(1);
                const refused = yield* send(origins.reach, options);
                expect(refused.status).toBe(401);
                expect(refused.body).toMatchObject(AUTHENTICATION_FAILED);
                expect(calls.count).toBe(1);
              }),
            countingInput(calls),
          ),
        );
      },
    );

    it("refuses an Invocation attachment on reach", async () => {
      const calls = { count: 0 };
      await Effect.runPromise(
        withReach(
          (origins) =>
            Effect.gen(function* () {
              const refused = yield* send(origins.reach, {
                extraHeaders: [
                  [NODE_API_INVOCATION_CREDENTIAL_HEADER, "A".repeat(43)],
                ],
              });
              expect(refused.status).toBe(401);
              expect(refused.body).toMatchObject(AUTHENTICATION_FAILED);
              expect(calls.count).toBe(0);
            }),
          countingInput(calls),
        ),
      );
    });

    it("takes only the Host that names the socket that took the request", async () => {
      const calls = { count: 0 };
      await Effect.runPromise(
        withReach(
          (origins) =>
            Effect.gen(function* () {
              const reachPort = portOf(origins.reach);
              const loopbackPort = portOf(origins.loopback);
              const hosts = [
                [origins.reach, `127.0.0.1:${String(reachPort)}`],
                [origins.reach, `node-a.example.com:${String(reachPort)}`],
                [origins.reach, REACH_ADDRESS],
                [origins.reach, `127.0.0.2:${String(loopbackPort)}`],
                [origins.loopback, `127.0.0.2:${String(loopbackPort)}`],
                [origins.loopback, `127.0.0.2:${String(reachPort)}`],
              ] as const;
              yield* Effect.forEach(hosts, ([origin, host]) =>
                send(origin, { host }).pipe(
                  Effect.map((sent) => {
                    expect(sent.status).toBe(401);
                  }),
                ),
              );
              expect(calls.count).toBe(0);
              expect((yield* send(origins.reach)).status).toBe(200);
              expect((yield* send(origins.loopback)).status).toBe(200);
            }),
          countingInput(calls),
        ),
      );
    });

    it("closes an observation socket whose bearer is wrong and streams to the right one", async () => {
      await Effect.runPromise(
        withReach((origins) =>
          Effect.gen(function* () {
            const open = (credential: string) =>
              Effect.promise(
                () =>
                  new Promise<NodeWS.WebSocket>((resolve, reject) => {
                    const socket = new NodeWS.WebSocket(
                      `${origins.reach.replace(/^http:/u, "ws:")}/api/v1/observations`,
                      NODE_API_WEBSOCKET_PROTOCOL,
                    );
                    socket.once("error", reject);
                    socket.once("open", () => {
                      socket.off("error", reject);
                      subscribe(socket, { credential });
                      resolve(socket);
                    });
                  }),
              );
            const wrong = yield* open(`${token.slice(1)}x`);
            expect(yield* Effect.promise(() => nextClose(wrong))).toMatchObject(
              { code: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed },
            );
            const right = yield* open(token);
            expect(
              (yield* Effect.promise(() => nextFrame(right))).kind,
            ).toBeDefined();
            right.terminate();
          }),
        ),
      );
    });

    it("stops the reach listener on its own scope and keeps loopback serving", async () => {
      const before = listeningAddresses();
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* NodeApiServer;
            const port = yield* Effect.promise(() => freePort(REACH_ADDRESS));
            const loopback = yield* service.acquire(input());
            const reachScope = yield* Scope.make();
            const reach = yield* service
              .acquireReach(input(), { address: REACH_ADDRESS, port })
              .pipe(Effect.provideService(Scope.Scope, reachScope));
            expect((yield* send(reach.origin)).status).toBe(200);
            yield* Scope.close(reachScope, Exit.void);
            expect(yield* Effect.flip(send(reach.origin))).toMatchObject({
              code: "ECONNREFUSED",
            });
            expect((yield* send(loopback.origin)).status).toBe(200);
            expect(listenersSince(before)).toEqual([
              `127.0.0.1:${String(portOf(loopback.origin))}`,
            ]);
          }),
        ).pipe(Effect.provide(NodeApiServer.layer)),
      );
    });

    it.each([
      ["the wildcard", "0.0.0.0", 18_443],
      ["a public address", "8.8.8.8", 18_443],
      ["the IPv6 wildcard", "::", 18_443],
      ["a name", "node-a.example.com", 18_443],
      ["port zero", REACH_ADDRESS, 0],
      ["a privileged port", REACH_ADDRESS, 443],
    ])(
      "fails %s with configuration_invalid and opens no socket",
      async (_label, address, port) => {
        const before = listeningAddresses();
        const error = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const service = yield* NodeApiServer;
              return yield* Effect.flip(
                service.acquireReach(input(), { address, port }),
              );
            }),
          ).pipe(Effect.provide(NodeApiServer.layer)),
        );
        expect(error).toMatchObject({ code: "configuration_invalid" });
        expect(listenersSince(before)).toEqual([]);
      },
    );

    it("admits connections to loopback while reach holds its own limit", async () => {
      await Effect.runPromise(
        withReach((origins) =>
          Effect.gen(function* () {
            yield* Effect.forEach(Array.from({ length: socketCapacity }), () =>
              acquireHeaderPeer(origins.reach),
            );
            const loopback = yield* Effect.promise(() =>
              post(origins.loopback),
            );
            expect(loopback.status).toBe(200);
          }),
        ),
      );
    });
  },
);
