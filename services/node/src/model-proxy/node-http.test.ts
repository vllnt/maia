import { describe, expect, it } from "@effect/vitest";
import {
  type Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Redacted,
  Scope,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Dns from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";

import {
  gatewayKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import { nodeLoopbackListener, nodeUpstreamTransport } from "./node-http.js";
import {
  LoopbackListener,
  serveModelProxy,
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
