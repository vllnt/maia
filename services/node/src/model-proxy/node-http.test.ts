import { describe, expect, it } from "@effect/vitest";
import {
  type Cause,
  Effect,
  Fiber,
  Layer,
  Queue,
  Redacted,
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
  hosts: { ["api.example.com"]: ["203.0.113.10"] },
}).pipe(Layer.orDie);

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
});
