import { describe, expect, it } from "@effect/vitest";
import {
  type Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Queue,
  Redacted,
  Ref,
  Scope,
  Stream,
} from "effect";
import * as Dns from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import {
  isBlockedAddress,
  LoopbackListener,
  makeHandler,
  type ModelProxyConfig,
  ModelProxyError,
  type ProxyHandler,
  type ProxyResponse,
  serveModelProxy,
  type UpstreamRequest,
  UpstreamTransport,
} from "./proxy.js";

/** Credential-shaped values built from plainly fake parts. */
const KEY = ["fake", "upstream", "key", "0123456789"].join("-");
const TOKEN = ["fake", "session", "token"].join("-");
const CONNECTION = "conn_fake";

const secrets: SecretStoreService = {
  get: (ref) =>
    ref.id === CONNECTION && ref.name === "gateway-key"
      ? Effect.succeed(Redacted.make(KEY))
      : Effect.fail(makeNodeRuntimeError("storage_failed", "No such key.")),
  holdsNamedSecrets: false,
  maximumBytes: 4096,
  put: () => Effect.succeed("kept"),
};

const config = (upstream = "https://api.example.com/v1"): ModelProxyConfig => ({
  keyRef: gatewayKeyRef(CONNECTION),
  listenHost: "127.0.0.1",
  listenPort: 0,
  secrets,
  sessionToken: Redacted.make(TOKEN),
  upstream: new URL(upstream),
});

/** A gateway on this host's loopback, admitted by the explicit flag. */
const loopbackConfig = (upstream: string): ModelProxyConfig => ({
  ...config(upstream),
  allowLoopbackUpstream: true,
});

const staticDns = Dns.layerStatic({
  hosts: {
    ["api.example.com"]: ["93.184.216.34"],
    ["internal.example.com"]: ["10.0.0.5"],
    localhost: ["127.0.0.1", "::1"],
    ["mixed.example.com"]: ["93.184.216.35", "192.168.1.9"],
  },
}).pipe(Layer.orDie);

const text = (value: string) => new TextEncoder().encode(value);
const answer = (
  status: number,
  headers: Readonly<Record<string, string>> = {},
  body: Stream.Stream<Uint8Array> = Stream.make(text("{}")),
): ProxyResponse => ({ body, headers, status });

type Upstream = (request: UpstreamRequest) => ProxyResponse;

/** A deterministic upstream that records every request it receives. */
const fakeUpstream = (respond: Upstream = () => answer(200)) => {
  const sent: UpstreamRequest[] = [];
  const layer = Layer.succeed(UpstreamTransport, {
    send: (request) =>
      Effect.sync(() => {
        sent.push(request);
        return respond(request);
      }),
  });
  return { layer, sent };
};

/** A fake upstream whose every response holds a connection its scope releases. */
const releasingUpstream = (respond: Upstream) => {
  const events: string[] = [];
  const layer = Layer.succeed(UpstreamTransport, {
    send: (sent) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`open ${sent.url.pathname}`);
          return respond(sent);
        }),
        () => Effect.sync(() => events.push(`release ${sent.url.pathname}`)),
      ),
  });
  return { events, layer };
};

/** Every log line the proxy writes, in JSON. */
const captureLogs = () => {
  const lines: string[] = [];
  const layer = Logger.layer([
    Logger.make((options) => {
      lines.push(Logger.formatJson.log(options));
    }),
  ]);
  return { layer, lines };
};

const request = (
  overrides: Partial<{
    headers: Readonly<Record<string, string>>;
    method: string;
    target: string;
  }> = {},
) => ({
  body: text('{"model":"m"}'),
  headers: { authorization: `Bearer ${TOKEN}` },
  method: "POST",
  target: "/chat/completions",
  ...overrides,
});

const bodyText = (response: ProxyResponse) =>
  response.body.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.orElseSucceed(() => ""),
  );

const handleWith = (
  upstream: Layer.Layer<UpstreamTransport>,
  input: ReturnType<typeof request>,
  options: { config?: ModelProxyConfig; dns?: Layer.Layer<Dns.Dns> } = {},
) =>
  Effect.gen(function* () {
    const handle = yield* makeHandler(options.config ?? config());
    const response = yield* handle(input);
    return { body: yield* bodyText(response), response };
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(upstream, options.dns ?? staticDns)),
  );

const isBlocked = (value: string) =>
  isBlockedAddress(NetAddress.ipFromStringUnsafe(value));

/**
 * The proxy served in a scope of its own, with a listener that hands its
 * handler to the test. The test then plays the listener: each request runs
 * in a scope of its own that closes once its body ends, fails or is
 * interrupted, while the proxy's scope stays open until the test closes it.
 */
const servedProxy = (upstream: Layer.Layer<UpstreamTransport>) =>
  Effect.gen(function* () {
    const handler = yield* Deferred.make<ProxyHandler>();
    const listener = Layer.succeed(LoopbackListener, {
      serve: (_address, _port, handle) =>
        Deferred.succeed(handler, handle).pipe(Effect.as(4242)),
    });
    const proxyScope = yield* Scope.make();
    yield* serveModelProxy(config()).pipe(
      Scope.provide(proxyScope),
      Effect.provide(Layer.mergeAll(listener, upstream, staticDns)),
    );
    return { handle: yield* Deferred.await(handler), proxyScope };
  });

/** One request as the listener runs it: in its own scope, its body read to the end. */
const servedRequest = (handle: ProxyHandler, target: string) =>
  handle(request({ target })).pipe(
    Effect.flatMap((response) => Stream.runDrain(response.body)),
    Effect.scoped,
  );

describe("model proxy", () => {
  it.effect(
    "injects the key by reference and keeps it out of logs and errors",
    () =>
      Effect.gen(function* () {
        const logs = captureLogs();
        const upstream = fakeUpstream();
        const forwarded = yield* handleWith(
          upstream.layer,
          request({
            headers: {
              authorization: `Bearer ${TOKEN}`,
              ["content-type"]: "application/json",
              ["x-api-key"]: "client-supplied",
            },
          }),
        ).pipe(Effect.provide(logs.layer));
        const refused = yield* handleWith(
          upstream.layer,
          request({ target: "https://elsewhere.example.net/x" }),
        ).pipe(Effect.provide(logs.layer));

        expect(forwarded.response.status).toBe(200);
        const [sent] = upstream.sent;
        expect(Redacted.value(sent?.key ?? Redacted.make(""))).toBe(KEY);
        expect(sent?.url.href).toBe(
          "https://api.example.com/v1/chat/completions",
        );
        expect(sent?.headers).toEqual({ ["content-type"]: "application/json" });
        expect(
          NetAddress.formatIp(sent?.address ?? NetAddress.ipv4Loopback),
        ).toBe("93.184.216.34");
        expect(String(sent?.key)).not.toContain(KEY);
        expect(refused.response.status).toBe(403);
        expect(logs.lines.length).toBeGreaterThan(0);
        expect(
          [...logs.lines, refused.body, forwarded.body].filter((output) =>
            output.includes(KEY),
          ),
        ).toEqual([]);
      }),
  );

  it.effect("answers 401 to a missing or wrong Session token", () =>
    Effect.gen(function* () {
      const upstream = fakeUpstream();
      const missing = yield* handleWith(
        upstream.layer,
        request({ headers: {} }),
      );
      const wrong = yield* handleWith(
        upstream.layer,
        request({ headers: { authorization: `Bearer ${TOKEN}x` } }),
      );
      const prefix = yield* handleWith(
        upstream.layer,
        request({ headers: { authorization: `Bearer ${TOKEN.slice(0, 4)}` } }),
      );

      expect(
        [missing, wrong, prefix].map(({ response }) => response.status),
      ).toEqual([401, 401, 401]);
      expect(missing.body).toBe('{"error":"unauthorized"}');
      expect(upstream.sent).toHaveLength(0);
    }),
  );

  it.effect("refuses any host but the Connection's", () =>
    Effect.gen(function* () {
      const upstream = fakeUpstream();
      const targets = [
        "https://elsewhere.example.net/v1/chat/completions",
        "http://api.example.com/v1/chat/completions",
        "https://user@api.example.com/v1",
        "api.example.com.elsewhere.example.net/x",
      ];
      const refused = yield* Effect.forEach(targets, (target) =>
        handleWith(upstream.layer, request({ target })),
      );
      const redirected = yield* handleWith(
        fakeUpstream(() =>
          answer(307, { location: "https://elsewhere.example.net/x" }),
        ).layer,
        request(),
      );

      expect(refused.map(({ body }) => body)).toEqual(
        targets.map(() => '{"error":"foreign_host"}'),
      );
      expect(redirected.body).toBe('{"error":"foreign_host"}');
      expect(upstream.sent).toHaveLength(0);
    }),
  );

  it.effect("refuses an upstream that resolves to a private range", () =>
    Effect.gen(function* () {
      const upstream = fakeUpstream();
      const internal = yield* handleWith(upstream.layer, request(), {
        config: config("https://internal.example.com/v1"),
      });
      const mixed = yield* handleWith(upstream.layer, request(), {
        config: config("https://mixed.example.com/v1"),
      });
      const literal = yield* handleWith(upstream.layer, request(), {
        config: config("https://169.254.169.254/v1"),
      });

      expect([internal, mixed, literal].map(({ body }) => body)).toEqual([
        '{"error":"blocked_address"}',
        '{"error":"blocked_address"}',
        '{"error":"blocked_address"}',
      ]);
      expect(upstream.sent).toHaveLength(0);
    }),
  );

  it("blocks every address the webhook policy does not class public", () => {
    const blocked = [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.0.1",
      "0.0.0.0",
      "169.254.169.254",
      "100.64.0.1",
      "100.100.100.200",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.10",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "fd00:ec2::254",
      "fec0::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:0:a00:1",
      "::7f00:1",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b:1::a00:1",
      "100::1",
      "ff02::1",
      "2001::1",
      "2001:2::1",
      "2001:db8::1",
      "2002:7f00:1::1",
      "3fff::1",
    ];
    const open = [
      "93.184.216.34",
      "8.8.8.8",
      "172.32.0.1",
      "::ffff:8.8.8.8",
      "2001:4860:4860::8888",
      "2606:4700:4700::1111",
    ];

    expect(blocked.filter((value) => !isBlocked(value))).toEqual([]);
    expect(open.filter(isBlocked)).toEqual([]);
  });

  it.effect(
    "re-checks a redirect target and refuses one that resolves privately",
    () =>
      Effect.gen(function* () {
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
        const upstream = fakeUpstream(() =>
          answer(302, { location: "/v1/moved" }),
        );
        const result = yield* handleWith(upstream.layer, request(), {
          dns: rebinding,
        });

        expect(result.body).toBe('{"error":"blocked_address"}');
        expect(upstream.sent).toHaveLength(1);
        expect(yield* Ref.get(lookups)).toBe(2);
      }),
  );

  it.effect("follows an allowed redirect with fetch's method rule", () =>
    Effect.gen(function* () {
      const upstream = fakeUpstream((sent) =>
        sent.url.pathname === "/v1/chat/completions"
          ? answer(303, { location: "https://api.example.com/v1/result" })
          : answer(200),
      );
      const result = yield* handleWith(upstream.layer, request());

      expect(result.response.status).toBe(200);
      expect(
        upstream.sent.map(({ method, url }) => `${method} ${url.pathname}`),
      ).toEqual(["POST /v1/chat/completions", "GET /v1/result"]);
      expect(upstream.sent[1]?.body).toHaveLength(0);
    }),
  );

  it.effect(
    "releases each redirect's connection before the next hop, the last one with the request",
    () =>
      Effect.gen(function* () {
        const hops: Readonly<Record<string, string>> = {
          ["/v1/a"]: "/v1/b",
          ["/v1/chat/completions"]: "/v1/a",
          ["/v1/loop"]: "/v1/loop",
          ["/v1/refused"]: "https://elsewhere.example.net/x",
        };
        const served = (target: string) => {
          const upstream = releasingUpstream((sent) => {
            const location = hops[sent.url.pathname];
            return location === undefined
              ? answer(200)
              : answer(307, { location });
          });
          return makeHandler(config()).pipe(
            Effect.flatMap((handle) => handle(request({ target }))),
            Effect.flatMap(bodyText),
            Effect.map((body) => ({ body, during: [...upstream.events] })),
            Effect.scoped,
            Effect.provide(Layer.mergeAll(upstream.layer, staticDns)),
            Effect.map((seen) => ({ ...seen, after: upstream.events })),
          );
        };

        const final = yield* served("/chat/completions");
        expect(final.body).toBe("{}");
        expect(final.during).toEqual([
          "open /v1/chat/completions",
          "release /v1/chat/completions",
          "open /v1/a",
          "release /v1/a",
          "open /v1/b",
        ]);
        expect(final.after.at(-1)).toBe("release /v1/b");

        const refused = yield* served("/refused");
        expect(refused.body).toBe('{"error":"foreign_host"}');
        expect(refused.during).toEqual([
          "open /v1/refused",
          "release /v1/refused",
        ]);

        const looping = yield* served("/loop");
        expect(looping.body).toBe('{"error":"too_many_redirects"}');
        expect(looping.during).toEqual(
          Array.from({ length: 6 }, () => [
            "open /v1/loop",
            "release /v1/loop",
          ]).flat(),
        );
      }),
  );

  it.effect("streams SSE chunks in order, each before the next exists", () =>
    Effect.gen(function* () {
      const chunks = yield* Queue.make<Uint8Array, Cause.Done>();
      const received = yield* Queue.unbounded<string>();
      const upstream = fakeUpstream(() =>
        answer(
          200,
          {
            ["content-type"]: "text/event-stream",
            ["transfer-encoding"]: "chunked",
          },
          Stream.fromQueue(chunks),
        ),
      );
      const response = yield* makeHandler(config()).pipe(
        Effect.flatMap((handle) => handle(request())),
        Effect.provide(Layer.mergeAll(upstream.layer, staticDns)),
      );
      const reader = yield* response.body.pipe(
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
      expect(response.headers).toEqual({
        ["content-type"]: "text/event-stream",
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "forwards to an admitted loopback gateway's exact origin over a loopback address",
    () =>
      Effect.gen(function* () {
        const upstreams = [
          "http://127.0.0.1:8080",
          "http://localhost:8080/gateway",
          "https://[::1]:8443",
        ];
        const sent = yield* Effect.forEach(upstreams, (upstream) => {
          const fake = fakeUpstream((hop) =>
            hop.url.pathname.endsWith("/chat/completions")
              ? answer(307, { location: `${hop.url.pathname}/next` })
              : answer(200),
          );
          return handleWith(fake.layer, request(), {
            config: loopbackConfig(upstream),
          }).pipe(Effect.as(fake.sent));
        });

        expect(
          sent.map((hops) =>
            hops.map(
              ({ address, url }) =>
                `${url.href} ${NetAddress.formatIp(address)}`,
            ),
          ),
        ).toEqual([
          [
            "http://127.0.0.1:8080/chat/completions 127.0.0.1",
            "http://127.0.0.1:8080/chat/completions/next 127.0.0.1",
          ],
          [
            "http://localhost:8080/gateway/chat/completions 127.0.0.1",
            "http://localhost:8080/gateway/chat/completions/next 127.0.0.1",
          ],
          [
            "https://[::1]:8443/chat/completions ::1",
            "https://[::1]:8443/chat/completions/next ::1",
          ],
        ]);
        expect(sent.flat().map(({ key }) => Redacted.value(key))).toEqual(
          Array.from({ length: 6 }, () => KEY),
        );
      }),
  );

  it.effect(
    "keeps a loopback gateway to its origin and loopback addresses alone",
    () =>
      Effect.gen(function* () {
        const redirectTo = (location: string) =>
          handleWith(
            fakeUpstream(() => answer(302, { location })).layer,
            request(),
            { config: loopbackConfig("http://127.0.0.1:8080") },
          ).pipe(Effect.map(({ body }) => body));
        const redirects = yield* Effect.forEach(
          [
            "http://169.254.169.254/latest",
            "http://10.0.0.1:8080/x",
            "http://127.0.0.1:9999/x",
            "https://127.0.0.1:8080/x",
            "http://127.0.0.2:8080/x",
            "http://[::ffff:127.0.0.1]:8080/x",
            "https://api.example.com/v1/x",
          ],
          redirectTo,
        );
        const targets = yield* Effect.forEach(
          ["http://127.0.0.1:9999/x", "https://127.0.0.1:8080/x"],
          (target) =>
            handleWith(fakeUpstream().layer, request({ target }), {
              config: loopbackConfig("http://127.0.0.1:8080"),
            }).pipe(Effect.map(({ body }) => body)),
        );
        const rebound = yield* handleWith(fakeUpstream().layer, request(), {
          config: loopbackConfig("http://localhost:8080"),
          dns: Dns.layerStatic({
            hosts: { localhost: ["127.0.0.1", "10.0.0.5"] },
          }).pipe(Layer.orDie),
        });

        expect(redirects).toEqual(
          Array.from({ length: 7 }, () => '{"error":"foreign_host"}'),
        );
        expect(targets).toEqual([
          '{"error":"foreign_host"}',
          '{"error":"foreign_host"}',
        ]);
        expect(rebound.body).toBe('{"error":"blocked_address"}');
      }),
  );

  it.effect(
    "never lets the loopback flag open a remote upstream to private addresses",
    () =>
      Effect.gen(function* () {
        const upstream = fakeUpstream(() =>
          answer(307, { location: "http://127.0.0.1/v1/x" }),
        );
        const internal = yield* handleWith(upstream.layer, request(), {
          config: loopbackConfig("https://internal.example.com/v1"),
        });
        const redirected = yield* handleWith(upstream.layer, request(), {
          config: loopbackConfig("https://api.example.com/v1"),
        });
        const loopbackLiteral = yield* handleWith(
          fakeUpstream().layer,
          request(),
          { config: config("https://127.0.0.1/v1") },
        );

        expect(internal.body).toBe('{"error":"blocked_address"}');
        expect(redirected.body).toBe('{"error":"foreign_host"}');
        expect(loopbackLiteral.body).toBe('{"error":"blocked_address"}');
        expect(upstream.sent).toHaveLength(1);
      }),
  );

  it.effect(
    "starts on a loopback upstream only when the configuration admits one",
    () =>
      Effect.gen(function* () {
        const listener = Layer.succeed(LoopbackListener, {
          serve: () => Effect.succeed(4242),
        });
        const serveWith = (proxyConfig: ModelProxyConfig) =>
          serveModelProxy(proxyConfig).pipe(
            Effect.scoped,
            Effect.provide(
              Layer.mergeAll(listener, fakeUpstream().layer, staticDns),
            ),
            Effect.match({
              onFailure: ({ reason }) => reason,
              onSuccess: String,
            }),
          );
        const outcomes = yield* Effect.forEach(
          [
            config("http://127.0.0.1:8080"),
            config("http://api.example.com/v1"),
            loopbackConfig("https://api.example.com/v1"),
            loopbackConfig("http://10.0.0.1:8080"),
            loopbackConfig("http://user@127.0.0.1:8080"),
            loopbackConfig("ftp://127.0.0.1:8080"),
            loopbackConfig("http://127.0.0.1:8080"),
            loopbackConfig("http://localhost:8080"),
            loopbackConfig("https://[::1]:8443"),
            config(),
          ],
          serveWith,
        );

        expect(outcomes).toEqual([
          "invalid_upstream",
          "invalid_upstream",
          "invalid_upstream",
          "invalid_upstream",
          "invalid_upstream",
          "invalid_upstream",
          "4242",
          "4242",
          "4242",
          "4242",
        ]);
      }),
  );

  it.effect(
    "releases each request's upstream when that request ends, while the proxy stays up",
    () =>
      Effect.gen(function* () {
        const upstream = releasingUpstream(() => answer(200));
        const proxy = yield* servedProxy(upstream.layer);

        yield* servedRequest(proxy.handle, "/a");
        expect(upstream.events).toEqual(["open /v1/a", "release /v1/a"]);
        yield* servedRequest(proxy.handle, "/b");
        expect(upstream.events).toEqual([
          "open /v1/a",
          "release /v1/a",
          "open /v1/b",
          "release /v1/b",
        ]);

        yield* Scope.close(proxy.proxyScope, Exit.void);
        expect(upstream.events).toHaveLength(4);
      }),
  );

  it.effect("releases the upstream once when a request's body fails", () =>
    Effect.gen(function* () {
      const failing = new ModelProxyError({ reason: "upstream_failed" });
      const upstream = releasingUpstream(() => ({
        body: Stream.make(text("a")).pipe(Stream.concat(Stream.fail(failing))),
        headers: {},
        status: 200,
      }));
      const proxy = yield* servedProxy(upstream.layer);

      const failed = yield* servedRequest(proxy.handle, "/fail").pipe(
        Effect.exit,
      );
      expect(Exit.isFailure(failed)).toBe(true);
      expect(upstream.events).toEqual(["open /v1/fail", "release /v1/fail"]);

      yield* Scope.close(proxy.proxyScope, Exit.void);
      expect(upstream.events).toHaveLength(2);
    }),
  );

  it.effect("releases the upstream once when a request is interrupted", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<boolean>();
      const upstream = releasingUpstream(() =>
        answer(
          200,
          {},
          Stream.fromEffect(Deferred.succeed(started, true)).pipe(
            Stream.as(text("a")),
            Stream.concat(Stream.never),
          ),
        ),
      );
      const proxy = yield* servedProxy(upstream.layer);

      const streaming = yield* servedRequest(proxy.handle, "/hold").pipe(
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      expect(upstream.events).toEqual(["open /v1/hold"]);
      yield* Fiber.interrupt(streaming);
      expect(upstream.events).toEqual(["open /v1/hold", "release /v1/hold"]);

      yield* Scope.close(proxy.proxyScope, Exit.void);
      expect(upstream.events).toHaveLength(2);
    }),
  );

  it.effect(
    "keeps a streaming request's upstream open while another request ends",
    () =>
      Effect.gen(function* () {
        const chunks = yield* Queue.make<Uint8Array, Cause.Done>();
        const upstream = releasingUpstream((hop) =>
          hop.url.pathname === "/v1/stream"
            ? answer(200, {}, Stream.fromQueue(chunks))
            : answer(200),
        );
        const proxy = yield* servedProxy(upstream.layer);
        const received = yield* Queue.unbounded<string>();
        const streaming = yield* proxy
          .handle(request({ target: "/stream" }))
          .pipe(
            Effect.flatMap((response) =>
              response.body.pipe(
                Stream.decodeText(),
                Stream.runForEach((chunk) => Queue.offer(received, chunk)),
              ),
            ),
            Effect.scoped,
            Effect.forkChild,
          );
        yield* Queue.offer(chunks, text("data: 1\n\n"));
        expect(yield* Queue.take(received)).toBe("data: 1\n\n");

        yield* servedRequest(proxy.handle, "/other");
        expect(upstream.events).toEqual([
          "open /v1/stream",
          "open /v1/other",
          "release /v1/other",
        ]);
        yield* Queue.offer(chunks, text("data: 2\n\n"));
        expect(yield* Queue.take(received)).toBe("data: 2\n\n");
        yield* Queue.end(chunks);
        yield* Fiber.join(streaming);
        expect(upstream.events.at(-1)).toBe("release /v1/stream");

        yield* Scope.close(proxy.proxyScope, Exit.void);
        expect(upstream.events).toHaveLength(4);
      }),
  );

  it.effect("refuses to listen anywhere but a loopback IP literal", () =>
    Effect.gen(function* () {
      const binds: string[] = [];
      const listener = Layer.succeed(LoopbackListener, {
        serve: (address) =>
          Effect.sync(() => {
            binds.push(NetAddress.formatIp(address));
            return 4242;
          }),
      });
      const serveOn = (listenHost: string) =>
        serveModelProxy({ ...config(), listenHost }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(listener, fakeUpstream().layer, staticDns),
          ),
        );
      const hosts = [
        "0.0.0.0",
        "192.168.1.2",
        "::",
        "localhost",
        "203.0.113.10",
      ];
      const refused = yield* Effect.forEach(hosts, (host) =>
        serveOn(host).pipe(
          Effect.flip,
          Effect.map(({ reason }) => reason),
        ),
      );
      const loopback = yield* serveOn("127.0.0.1");
      const ipv6 = yield* serveOn("[::1]");

      expect(refused).toEqual(hosts.map(() => "non_loopback_bind"));
      expect([loopback, ipv6]).toEqual([4242, 4242]);
      expect(binds).toEqual(["127.0.0.1", "::1"]);
    }),
  );
});
