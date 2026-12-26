import type { ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Socket } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import { describe, expect, it } from "@effect/vitest";
import {
  type Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Ref,
  Scope,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Dns from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";
import { issue } from "../testing/network/index.js";

import { nodeLoopbackListener, nodeUpstreamTransport } from "./node-http.js";
import {
  LoopbackListener,
  makeHandler,
  type ProxyHandler,
  serveModelProxy,
  type UpstreamRequest,
  UpstreamTransport,
} from "./proxy.js";

const KEY = ["fake", "upstream", "key", "0123456789"].join("-");
const TOKEN = ["fake", "session", "token"].join("-");
const text = (value: string) => new TextEncoder().encode(value);
const loopback = NetAddress.ipv4Loopback;

const secrets: SecretStoreService = {
  get: () => Effect.succeed(Redacted.make(KEY)),
  holdsNamedSecrets: false,
  maximumBytes: 4096,
  put: () => Effect.succeed("kept"),
};

const publicDns = Dns.layerStatic({
  hosts: { ["api.example.com"]: ["93.184.216.34"] },
}).pipe(Layer.orDie);

/** A loopback upstream that takes each request and never answers its head. */
const stalledUpstream = Effect.gen(function* () {
  const arrived = yield* Deferred.make<boolean>();
  const released = yield* Deferred.make<boolean>();
  const listener = yield* LoopbackListener;
  const port = yield* listener.serve(loopback, 0, () =>
    Deferred.succeed(arrived, true).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Deferred.succeed(released, true)),
    ),
  );
  return { arrived, port, released };
});

const upstreamRequest = (port: number, key = KEY) => ({
  address: loopback,
  body: new Uint8Array(),
  headers: {},
  key: Redacted.make(key),
  method: "GET",
  url: new URL(`http://upstream.invalid:${String(port)}/v1`),
});

const realLayers = Layer.mergeAll(nodeLoopbackListener, nodeUpstreamTransport);

describe("model proxy over loopback", () => {
  it.effect(
    "answers 401 and streams each SSE chunk through the socket at once",
    () =>
      Effect.gen(function* () {
        const chunks = yield* Queue.make<Uint8Array, Cause.Done>();
        const upstream = Layer.succeed(UpstreamTransport, {
          send: () =>
            Effect.succeed({
              body: Stream.fromQueue(chunks),
              headers: { ["content-type"]: "text/event-stream" },
              status: 200,
            }),
        });
        const port = yield* serveModelProxy({
          keyRef: gatewayKeyRef("conn_fake"),
          listenHost: "127.0.0.1",
          listenPort: 0,
          secrets,
          sessionToken: Redacted.make(TOKEN),
          upstream: new URL("https://api.example.com/v1"),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(nodeLoopbackListener, upstream, publicDns),
          ),
        );
        const client = yield* HttpClient.HttpClient;
        const url = `http://127.0.0.1:${String(port)}/chat/completions`;

        const anonymous = yield* client.execute(HttpClientRequest.post(url));
        expect(anonymous.status).toBe(401);

        const response = yield* client.execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.bearerToken(TOKEN),
          ),
        );
        const received = yield* Queue.unbounded<string>();
        const reader = yield* response.stream.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) => Queue.offer(received, chunk)),
          Effect.forkChild,
        );
        yield* Queue.offer(chunks, text("data: 1\n\n"));
        expect(yield* Queue.take(received)).toBe("data: 1\n\n");
        yield* Queue.offer(chunks, text("data: 2\n\n"));
        expect(yield* Queue.take(received)).toBe("data: 2\n\n");
        yield* Queue.end(chunks);
        yield* Fiber.join(reader);
        expect(response.headers["content-type"]).toBe("text/event-stream");
      }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  );

  it.effect(
    "connects to the pinned address and sends the key as the bearer token",
    () =>
      Effect.gen(function* () {
        const listener = yield* LoopbackListener;
        const port = yield* listener.serve(loopback, 0, (request) =>
          Effect.succeed({
            body: Stream.make(
              text(
                `${request.headers.host ?? ""} ${request.headers.authorization ?? ""}`,
              ),
            ),
            headers: {},
            status: 200,
          }),
        );
        const transport = yield* UpstreamTransport;
        const response = yield* transport.send({
          address: loopback,
          body: new Uint8Array(),
          headers: {},
          key: Redacted.make(KEY),
          method: "GET",
          url: new URL(`http://upstream.invalid:${String(port)}/v1`),
        });
        const body = yield* response.body.pipe(
          Stream.decodeText(),
          Stream.mkString,
        );

        expect(response.status).toBe(200);
        expect(body).toBe(`upstream.invalid:${String(port)} Bearer ${KEY}`);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(nodeLoopbackListener, nodeUpstreamTransport),
        ),
      ),
  );

  it.effect(
    "aborts a request still waiting for upstream headers when interrupted",
    () =>
      Effect.gen(function* () {
        const upstream = yield* stalledUpstream;
        const transport = yield* UpstreamTransport;
        const scope = yield* Scope.make();
        const sending = yield* transport
          .send(upstreamRequest(upstream.port))
          .pipe(Scope.provide(scope), Effect.forkChild);
        yield* Deferred.await(upstream.arrived);

        yield* Fiber.interrupt(sending);
        yield* Scope.close(scope, Exit.void);
        expect(yield* Deferred.await(upstream.released)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(realLayers)),
  );

  it.effect(
    "shuts down while a request waits for upstream headers, closing the upstream",
    () =>
      Effect.gen(function* () {
        const upstream = yield* stalledUpstream;
        const transport = yield* UpstreamTransport;
        const listener = yield* LoopbackListener;
        const proxyScope = yield* Scope.make();
        const port = yield* listener
          .serve(loopback, 0, () =>
            transport.send(upstreamRequest(upstream.port)).pipe(Effect.orDie),
          )
          .pipe(Scope.provide(proxyScope));
        const client = yield* HttpClient.HttpClient;
        const waiting = yield* client
          .execute(HttpClientRequest.get(`http://127.0.0.1:${String(port)}/`))
          .pipe(Effect.forkChild);
        yield* Deferred.await(upstream.arrived);

        yield* Scope.close(proxyScope, Exit.void);
        expect(yield* Deferred.await(upstream.released)).toBe(true);
        expect(Exit.isFailure(yield* Fiber.await(waiting))).toBe(true);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(realLayers, FetchHttpClient.layer)),
      ),
  );

  it.effect("fails typed when the request cannot even be built", () =>
    Effect.gen(function* () {
      const upstream = yield* stalledUpstream;
      const transport = yield* UpstreamTransport;
      const refused = yield* transport
        .send(upstreamRequest(upstream.port, "fake\nkey"))
        .pipe(Effect.flip);

      expect(refused.reason).toBe("upstream_failed");
    }).pipe(Effect.scoped, Effect.provide(realLayers)),
  );
});

const AUTHORITY = issue({ serial: 1, subject: "Test authority" });
const SERVER = issue({
  authority: AUTHORITY,
  hosts: ["api.example.com"],
  serial: 2,
  subject: "Test upstream",
});

/** An HTTPS upstream on loopback that counts the connections it accepts. */
type CountingUpstream = {
  /** Takes one value per connection that closed. */
  readonly closed: Queue.Queue<boolean>;
  /** Every connection accepted, in order. */
  readonly connections: Socket[];
  /** Bytes `/v1/flood` has handed to its socket so far. */
  readonly flooded: { bytes: number };
  /** Streams left open for the test to finish. */
  readonly held: ServerResponse[];
  readonly port: number;
  /** Every request's path and `authorization` header, in order. */
  readonly requests: string[];
};

/** How much `/v1/flood` offers: far more than the sockets between can hold. */
const FLOOD_BYTES = 64 * 1024 * 1024;
const FLOOD_CHUNK = new Uint8Array(64 * 1024);

/** Writes `/v1/flood` chunk by chunk, waiting whenever the socket is full. */
const flood = (response: ServerResponse, flooded: { bytes: number }) => {
  if (flooded.bytes >= FLOOD_BYTES) {
    response.end();
    return;
  }
  flooded.bytes += FLOOD_CHUNK.length;
  if (response.write(FLOOD_CHUNK)) flood(response, flooded);
  else
    response.once("drain", () => {
      flood(response, flooded);
    });
};

/**
 * Trusts the test authority for the scope, then serves `/v1/redirect` as a
 * 307 with a body, `/v1/hold` as one SSE chunk left open, `/v1/flood` as
 * {@link FLOOD_BYTES} written as fast as the socket takes them, and anything
 * else as a fixed `ok`, on `host` and `port` (any free port by default). It
 * records each request's path and bearer token on its own side.
 */
const listenCounting = Effect.fn("listenCounting")(function* (
  host: string,
  port: number,
) {
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const before = getCACertificates("default");
      setDefaultCACertificates([...before, AUTHORITY.certificate]);
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        setDefaultCACertificates(before);
      }),
  );
  const closed = yield* Queue.unbounded<boolean>();
  const state = {
    connections: new Array<Socket>(),
    flooded: { bytes: 0 },
    held: new Array<ServerResponse>(),
    requests: new Array<string>(),
  };
  const server = createTlsServer(
    {
      cert: SERVER.certificate,
      key: SERVER.key.export({ format: "pem", type: "pkcs8" }),
    },
    (request, response) => {
      state.requests.push(
        `${request.url ?? ""} ${request.headers.authorization ?? ""}`,
      );
      request.resume();
      switch (request.url ?? "") {
        case "/v1/redirect":
          response.writeHead(307, { location: "/v1/final" });
          response.end("moved to final");
          break;
        case "/v1/hold":
          response.writeHead(200, { ["content-type"]: "text/event-stream" });
          response.write("data: 1\n\n");
          state.held.push(response);
          break;
        case "/v1/flood":
          response.writeHead(200, {
            ["content-type"]: "application/octet-stream",
          });
          flood(response, state.flooded);
          break;
        default:
          response.end("ok");
      }
    },
  );
  server.on("connection", (socket: Socket) => {
    state.connections.push(socket);
    socket.once("close", () => Queue.offerUnsafe(closed, true));
  });
  const bound = yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(port, host, () => {
        const bound = server.address();
        resume(
          Effect.succeed(
            typeof bound === "object" && bound !== null ? bound.port : 0,
          ),
        );
      });
    }),
    () =>
      Effect.callback<boolean>((resume) => {
        state.connections.forEach((socket) => socket.destroy());
        server.close(() => {
          resume(Effect.succeed(true));
        });
      }),
  );
  return { ...state, closed, port: bound } satisfies CountingUpstream;
});

const countingUpstream = listenCounting("127.0.0.1", 0);

/** What the upstream records for a request to `path` with `key`. */
const seen = (path: string, key = KEY) => `${path} Bearer ${key}`;

/** One request to the upstream over the transport, its body read to the end. */
const fetchText = (
  port: number,
  path: string,
  target: { address?: NetAddress.IpAddress; host?: string } = {},
) =>
  Effect.gen(function* () {
    const transport = yield* UpstreamTransport;
    const response = yield* transport.send({
      address: target.address ?? loopback,
      body: new Uint8Array(),
      headers: {},
      key: Redacted.make(KEY),
      method: "GET",
      url: new URL(
        `https://${target.host ?? "api.example.com"}:${String(port)}${path}`,
      ),
    });
    return yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
  }).pipe(Effect.scoped);

/**
 * The real transport with the public address the proxy checked swapped for
 * loopback, where the test upstream listens.
 */
const loopbackUpstream = Layer.effect(
  UpstreamTransport,
  Effect.gen(function* () {
    const real = yield* UpstreamTransport;
    return {
      send: (request: UpstreamRequest) =>
        real.send({ ...request, address: loopback }),
    };
  }),
).pipe(Layer.provide(nodeUpstreamTransport));

/**
 * The proxy's services for the test's whole scope; `Effect.provide` would
 * close the transport, and its connections, as soon as `makeHandler` returns.
 */
const proxyServices = Layer.build(Layer.mergeAll(loopbackUpstream, publicDns));

/** A secret store whose key the test rotates or revokes between requests. */
const rotatingSecrets = (key: Ref.Ref<Option.Option<string>>) => ({
  ...secrets,
  get: () =>
    Ref.get(key).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(makeNodeRuntimeError("storage_failed", "Revoked.")),
          onSome: (value) => Effect.succeed(Redacted.make(value)),
        }),
      ),
    ),
});

const proxyConfig = (port: number, store: SecretStoreService = secrets) => ({
  keyRef: gatewayKeyRef("conn_fake"),
  listenHost: "127.0.0.1",
  listenPort: 0,
  secrets: store,
  sessionToken: Redacted.make(TOKEN),
  upstream: new URL(`https://api.example.com:${String(port)}/v1`),
});

const proxyRequest = (target: string) => ({
  body: new Uint8Array(),
  headers: { authorization: `Bearer ${TOKEN}` },
  method: "POST",
  target,
});

/** One request through the proxy's handler, its body read to the end. */
const readThrough = (handle: ProxyHandler, target: string) =>
  handle(proxyRequest(target)).pipe(
    Effect.flatMap((response) =>
      response.body.pipe(Stream.decodeText(), Stream.mkString),
    ),
    Effect.scoped,
  );

/** The real listener and transport, the upstream on loopback, and a client. */
const relayLayers = Layer.mergeAll(
  nodeLoopbackListener,
  loopbackUpstream,
  publicDns,
  FetchHttpClient.layer,
);

const proxyPost = (port: number, path: string) =>
  HttpClientRequest.post(`http://127.0.0.1:${String(port)}${path}`).pipe(
    HttpClientRequest.bearerToken(TOKEN),
  );

/** Reads a response from the proxy, offering each decoded chunk as it lands. */
const readFromProxy = (
  port: number,
  path: string,
  received: Queue.Queue<string>,
) =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) => client.execute(proxyPost(port, path))),
    Effect.flatMap((response) =>
      response.stream.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) => Queue.offer(received, chunk)),
      ),
    ),
    Effect.scoped,
  );

describe("upstream connections kept alive", () => {
  it.effect("reuses one TLS connection for requests to the same upstream", () =>
    Effect.gen(function* () {
      const upstream = yield* countingUpstream;
      const bodies = [
        yield* fetchText(upstream.port, "/v1/a"),
        yield* fetchText(upstream.port, "/v1/b"),
        yield* fetchText(upstream.port, "/v1/c"),
      ];

      expect(bodies).toEqual(["ok", "ok", "ok"]);
      expect(upstream.requests).toEqual([
        seen("/v1/a"),
        seen("/v1/b"),
        seen("/v1/c"),
      ]);
      expect(upstream.connections).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(nodeUpstreamTransport)),
  );

  it.effect(
    "keeps one connection per checked address for the same name and port",
    () =>
      Effect.gen(function* () {
        const ipv4 = yield* countingUpstream;
        const ipv6 = yield* listenCounting("::1", ipv4.port);
        yield* fetchText(ipv4.port, "/v1/a", {
          address: NetAddress.ipv4Loopback,
        });
        yield* fetchText(ipv4.port, "/v1/a", {
          address: NetAddress.ipv6Loopback,
        });
        yield* fetchText(ipv4.port, "/v1/b", {
          address: NetAddress.ipv4Loopback,
        });
        yield* fetchText(ipv4.port, "/v1/b", {
          address: NetAddress.ipv6Loopback,
        });

        expect(ipv4.connections).toHaveLength(1);
        expect(ipv4.requests).toEqual([seen("/v1/a"), seen("/v1/b")]);
        expect(ipv6.connections).toHaveLength(1);
        expect(ipv6.requests).toEqual([seen("/v1/a"), seen("/v1/b")]);
      }).pipe(Effect.scoped, Effect.provide(nodeUpstreamTransport)),
  );

  it.effect("keeps at most four idle connections and reuses a kept one", () =>
    Effect.gen(function* () {
      const upstream = yield* countingUpstream;
      const transport = yield* UpstreamTransport;
      const responses = yield* Effect.forEach(
        [1, 2, 3, 4, 5, 6],
        () =>
          transport.send({
            address: loopback,
            body: new Uint8Array(),
            headers: {},
            key: Redacted.make(KEY),
            method: "GET",
            url: new URL(
              `https://api.example.com:${String(upstream.port)}/v1/hold`,
            ),
          }),
        { concurrency: "unbounded" },
      );
      expect(upstream.connections).toHaveLength(6);
      expect(upstream.held).toHaveLength(6);

      upstream.held.forEach((held) => held.end());
      yield* Effect.forEach(responses, (response) =>
        Stream.runDrain(response.body),
      );
      expect(yield* Queue.take(upstream.closed)).toBe(true);
      expect(yield* Queue.take(upstream.closed)).toBe(true);
      expect(yield* fetchText(upstream.port, "/v1/after")).toBe("ok");
      expect(upstream.requests.slice(6)).toEqual([seen("/v1/after")]);
      expect(upstream.connections).toHaveLength(6);
      expect(yield* Queue.size(upstream.closed)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(nodeUpstreamTransport)),
  );

  it.effect(
    "refuses a name that resolves privately after a warm request, sending nothing",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const lookups = yield* Ref.make(0);
        const rebinding = Layer.succeed(
          Dns.Dns,
          Dns.make({
            lookup: () =>
              Ref.getAndUpdate(lookups, (count) => count + 1).pipe(
                Effect.map((count) => [
                  NetAddress.ipFromStringUnsafe(
                    count === 0 ? "93.184.216.34" : "10.0.0.5",
                  ),
                ]),
              ),
          }),
        );
        const handle = yield* makeHandler(proxyConfig(upstream.port)).pipe(
          Effect.provideContext(
            yield* Layer.build(Layer.mergeAll(loopbackUpstream, rebinding)),
          ),
        );

        expect(yield* readThrough(handle, "/a")).toBe("ok");
        expect(yield* readThrough(handle, "/b")).toBe(
          '{"error":"blocked_address"}',
        );
        expect(upstream.requests).toEqual([seen("/v1/a")]);
        expect(upstream.connections).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a connection to its TLS server name; another name dials anew and fails verification",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        yield* fetchText(upstream.port, "/v1/a");
        const refused = yield* fetchText(upstream.port, "/v1/a", {
          host: "other.example.com",
        }).pipe(Effect.flip);
        yield* fetchText(upstream.port, "/v1/b");

        expect(refused.reason).toBe("upstream_failed");
        expect(upstream.requests).toEqual([seen("/v1/a"), seen("/v1/b")]);
        expect(upstream.connections).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(nodeUpstreamTransport)),
  );

  it.effect(
    "closes every kept connection with the layer and fails closed after",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          nodeUpstreamTransport,
          scope,
        );
        yield* fetchText(upstream.port, "/v1/a").pipe(
          Effect.provideContext(context),
        );

        yield* Scope.close(scope, Exit.void);
        expect(yield* Queue.take(upstream.closed)).toBe(true);
        const refused = yield* fetchText(upstream.port, "/v1/b").pipe(
          Effect.provideContext(context),
          Effect.flip,
        );

        expect(refused.reason).toBe("upstream_failed");
        expect(upstream.connections).toHaveLength(1);
        expect(upstream.requests).toEqual([seen("/v1/a")]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sends each request's key fresh over the kept connection and sends nothing once revoked",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const key = yield* Ref.make(Option.some("fake-key-one"));
        const handle = yield* makeHandler(
          proxyConfig(upstream.port, rotatingSecrets(key)),
        ).pipe(Effect.provideContext(yield* proxyServices));

        yield* readThrough(handle, "/a");
        yield* Ref.set(key, Option.some("fake-key-two"));
        yield* readThrough(handle, "/b");
        yield* Ref.set(key, Option.none());
        const revoked = yield* readThrough(handle, "/c");

        expect(upstream.requests).toEqual([
          seen("/v1/a", "fake-key-one"),
          seen("/v1/b", "fake-key-two"),
        ]);
        expect(upstream.connections).toHaveLength(1);
        expect(revoked).toBe('{"error":"key_unavailable"}');
      }).pipe(Effect.scoped),
  );

  it.effect(
    "closes a connection whose stream was cut short and opens a fresh one next",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const transport = yield* UpstreamTransport;
        const scope = yield* Scope.make();
        const response = yield* transport
          .send({
            address: loopback,
            body: new Uint8Array(),
            headers: {},
            key: Redacted.make(KEY),
            method: "GET",
            url: new URL(
              `https://api.example.com:${String(upstream.port)}/v1/hold`,
            ),
          })
          .pipe(Scope.provide(scope));
        const first = yield* response.body.pipe(
          Stream.decodeText(),
          Stream.take(1),
          Stream.mkString,
        );
        expect(first).toBe("data: 1\n\n");

        yield* Scope.close(scope, Exit.void);
        expect(yield* Queue.take(upstream.closed)).toBe(true);
        expect(yield* fetchText(upstream.port, "/v1/next")).toBe("ok");
        expect(upstream.requests).toEqual([seen("/v1/hold"), seen("/v1/next")]);
        expect(upstream.connections).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(nodeUpstreamTransport)),
  );

  it.effect(
    "closes an unread redirect's connection and follows it on a fresh one",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const handle = yield* makeHandler(proxyConfig(upstream.port)).pipe(
          Effect.provideContext(yield* proxyServices),
        );

        expect(yield* readThrough(handle, "/redirect")).toBe("ok");
        expect(yield* Queue.take(upstream.closed)).toBe(true);
        expect(yield* readThrough(handle, "/again")).toBe("ok");
        expect(upstream.requests).toEqual([
          seen("/v1/redirect"),
          seen("/v1/final"),
          seen("/v1/again"),
        ]);
        expect(upstream.connections).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "streams each SSE chunk to the client before the upstream writes the next",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const port = yield* serveModelProxy(proxyConfig(upstream.port));
        const client = yield* HttpClient.HttpClient;
        const response = yield* client.execute(
          HttpClientRequest.post(`http://127.0.0.1:${String(port)}/hold`).pipe(
            HttpClientRequest.bearerToken(TOKEN),
          ),
        );
        const received = yield* Queue.unbounded<string>();
        const reader = yield* response.stream.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) => Queue.offer(received, chunk)),
          Effect.forkChild,
        );

        expect(yield* Queue.take(received)).toBe("data: 1\n\n");
        expect(upstream.held).toHaveLength(1);
        upstream.held.forEach((held) => held.end("data: 2\n\n"));
        expect(yield* Queue.take(received)).toBe("data: 2\n\n");
        yield* Fiber.join(reader);
        expect(response.headers["content-type"]).toBe("text/event-stream");
      }).pipe(Effect.scoped, Effect.provide(relayLayers)),
  );

  it.effect(
    "closes the upstream connection when the client leaves mid-stream",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const port = yield* serveModelProxy(proxyConfig(upstream.port));
        const received = yield* Queue.unbounded<string>();
        const reader = yield* readFromProxy(port, "/hold", received).pipe(
          Effect.forkChild,
        );
        expect(yield* Queue.take(received)).toBe("data: 1\n\n");

        yield* Fiber.interrupt(reader);
        expect(yield* Queue.take(upstream.closed)).toBe(true);
        expect(upstream.connections).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(relayLayers)),
  );

  it.effect(
    "cuts the client's response when the upstream connection drops mid-stream",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const port = yield* serveModelProxy(proxyConfig(upstream.port));
        const received = yield* Queue.unbounded<string>();
        const reader = yield* readFromProxy(port, "/hold", received).pipe(
          Effect.forkChild,
        );
        expect(yield* Queue.take(received)).toBe("data: 1\n\n");

        upstream.held.forEach((held) => held.destroy());
        expect(Exit.isFailure(yield* Fiber.await(reader))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(relayLayers)),
  );

  it.live(
    "holds the upstream back while the client reads nothing",
    () =>
      Effect.gen(function* () {
        const upstream = yield* countingUpstream;
        const port = yield* serveModelProxy(proxyConfig(upstream.port));
        const client = yield* HttpClient.HttpClient;
        const response = yield* client.execute(proxyPost(port, "/flood"));
        expect(response.status).toBe(200);

        yield* Effect.sleep("2 seconds");
        expect(upstream.flooded.bytes).toBeGreaterThan(0);
        expect(upstream.flooded.bytes).toBeLessThan(FLOOD_BYTES);
      }).pipe(Effect.scoped, Effect.provide(relayLayers)),
    10_000,
  );
});
