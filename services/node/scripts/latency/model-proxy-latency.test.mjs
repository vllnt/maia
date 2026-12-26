import { connect } from "node:net";
import { getCACertificates } from "node:tls";
import { TextEncoder } from "node:util";

import { expect, it } from "@effect/vitest";
import { Effect, Layer, Result, Stream } from "effect";

import {
  ModelProxyError,
  nodeUpstreamTransport,
} from "../../dist/model-proxy/index.js";
import { UpstreamTransport } from "../../dist/model-proxy/proxy.js";

import {
  main,
  measure,
  parseOptions,
  percentile,
  verdict,
} from "./model-proxy-latency.mjs";

/**
 * @typedef {import("../../dist/model-proxy/proxy.js").UpstreamRequest} UpstreamRequest
 * @typedef {import("../../dist/model-proxy/proxy.js").ProxyResponse} ProxyResponse
 * @typedef {import("effect").Effect.Effect<ProxyResponse, ModelProxyError, import("effect").Scope.Scope>} Sent
 */

/** @param {Partial<import("./model-proxy-latency.mjs").Options>} overrides */
const options = (overrides = {}) => ({
  budgetMs: 2,
  delayMs: 0,
  samples: 3,
  timeoutMs: 5000,
  transport: nodeUpstreamTransport,
  warmup: 1,
  ...overrides,
});

/** The shipped transport with each send changed. @param {(send: (request: UpstreamRequest) => Sent, request: UpstreamRequest) => Sent} change */
const changedTransport = (change) =>
  Layer.effect(
    UpstreamTransport,
    Effect.gen(function* () {
      const inner = yield* UpstreamTransport;
      return {
        /** @param {UpstreamRequest} request */
        send: (request) => change(inner.send, request),
      };
    }),
  ).pipe(Layer.provide(nodeUpstreamTransport));

/** The shipped transport, sending a changed request body upstream. */
const changingBody = changedTransport((send, request) =>
  send({ ...request, body: new TextEncoder().encode("{}") }),
);

/**
 * A transport with a resource in its layer's scope, as a pooled transport
 * holds its connections: it counts the acquisition, the release and each
 * send, and fails any send after the release.
 * @param {Layer.Layer<UpstreamTransport>} inner
 */
const scopedTransport = (inner) => {
  const life = { acquired: 0, released: 0, sends: 0 };
  const layer = Layer.effect(
    UpstreamTransport,
    Effect.gen(function* () {
      const transport = yield* UpstreamTransport;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          life.acquired += 1;
        }),
        () =>
          Effect.sync(() => {
            life.released += 1;
          }),
      );
      return {
        /** @param {UpstreamRequest} request */
        send: (request) => {
          life.sends += 1;
          return life.released === 0
            ? transport.send(request)
            : Effect.fail(new ModelProxyError({ reason: "upstream_failed" }));
        },
      };
    }),
  ).pipe(Layer.provide(inner));
  return { layer, life };
};

/**
 * Whether a loopback port still accepts a connection.
 * @param {number} port
 * @returns {Effect.Effect<boolean>}
 */
const accepts = (port) =>
  Effect.callback((resume) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once("error", () => {
      resume(Effect.succeed(false));
    });
  });

/** @param {number} total */
const sample = (total) => ({ first: total / 2, total });

it("takes the nearest-rank p99 and fails only above the budget", () => {
  const values = Array.from({ length: 100 }, (_, index) => index + 1);
  const direct = values.map(sample);
  const shifted = (/** @type {number} */ by) =>
    values.map((value) => sample(value + by));

  expect(percentile(values, 0.99)).toBe(99);
  expect(verdict(direct, shifted(2), 2)).toMatchObject({
    addedP99: 2,
    pass: true,
  });
  expect(verdict(direct, shifted(2.5), 2)).toMatchObject({
    addedP99: 2.5,
    pass: false,
  });
});

it("fails a spike in the slowest 2% alone, with the median unchanged", () => {
  const direct = Array.from({ length: 100 }, () => sample(1));
  const proxied = direct.map((value, index) =>
    index < 98 ? value : sample(4),
  );
  const result = verdict(direct, proxied, 2);

  expect(result.totals.proxied.p50 - result.totals.direct.p50).toBe(0);
  expect(result).toMatchObject({ addedP99: 3, pass: false });
});

it("defaults to 2000 samples and a 2 ms budget and refuses bad or unbounded flags", () => {
  const parsed = parseOptions([]);
  const refused = [
    ["--samples", "99"],
    ["--samples", "1e9"],
    ["--warmup", "1.5"],
    ["--budget-ms", "0"],
    ["--budget-ms", "Infinity"],
    ["--inject-delay-ms", "Infinity"],
    ["--inject-delay-ms", "-1"],
    ["--budget"],
  ];

  expect(Result.isSuccess(parsed) && parsed.success).toMatchObject({
    budgetMs: 2,
    delayMs: 0,
    samples: 2000,
    warmup: 200,
  });
  expect(
    refused.filter((argv) => Result.isSuccess(parseOptions(argv))),
  ).toEqual([]);
});

it.live(
  "streams every event over TLS through both paths, then closes the ports and restores the trusted authorities",
  () =>
    Effect.gen(function* () {
      const authorities = getCACertificates("default").length;
      const run = yield* measure(options());

      expect(run.direct).toHaveLength(3);
      expect(run.proxied).toHaveLength(3);
      expect(
        [...run.direct, ...run.proxied].every(
          ({ first, total }) => first <= total,
        ),
      ).toBe(true);
      expect(yield* Effect.forEach(run.ports, accepts)).toEqual([false, false]);
      expect(getCACertificates("default")).toHaveLength(authorities);
    }),
);

it.live("adds an injected delay to every proxied request", () =>
  Effect.gen(function* () {
    const run = yield* measure(options({ delayMs: 25 }));

    expect(run.proxied.every(({ total }) => total >= 25)).toBe(true);
  }),
);

it.live("exits failed when an injected delay passes the budget", () =>
  Effect.gen(function* () {
    const reason = yield* main([
      "--samples",
      "100",
      "--warmup",
      "0",
      "--budget-ms",
      "10",
      "--inject-delay-ms",
      "20",
    ]).pipe(Effect.flip);

    expect(reason).toMatch(/above the 10\.000 ms budget/u);
  }),
);

it.live("fails a proxy that holds the stream until its end", () =>
  Effect.gen(function* () {
    const buffering = changedTransport((send, request) =>
      Effect.map(send(request), (response) => ({
        ...response,
        body: Stream.fromEffect(Stream.runCollect(response.body)).pipe(
          Stream.flatMap((chunks) => Stream.fromIterable(chunks)),
        ),
      })),
    );
    const reason = yield* measure(
      options({ timeoutMs: 500, transport: buffering }),
    ).pipe(Effect.flip);

    expect(reason).toMatch(/^proxied: no complete answer within 500 ms/u);
  }),
);

it.live("fails a response that breaks off after its first event", () =>
  Effect.gen(function* () {
    const breaking = changedTransport((send, request) =>
      Effect.map(send(request), (response) => ({
        ...response,
        body: response.body.pipe(
          Stream.take(1),
          Stream.concat(
            Stream.fail(new ModelProxyError({ reason: "upstream_failed" })),
          ),
        ),
      })),
    );
    const reason = yield* measure(options({ transport: breaking })).pipe(
      Effect.flip,
    );

    expect(reason).toBe("proxied: the response closed before its end");
  }),
);

it.live("fails a proxy that changes the request it forwards", () =>
  Effect.gen(function* () {
    const reason = yield* measure(options({ transport: changingBody })).pipe(
      Effect.flip,
    );

    expect(reason).toMatch(/^proxied: answered 400/u);
  }),
);

it.live(
  "keeps a scoped transport open through every streamed round, then releases it once",
  () =>
    Effect.gen(function* () {
      const { layer, life } = scopedTransport(nodeUpstreamTransport);
      const run = yield* measure(options({ transport: layer }));

      expect(run.proxied).toHaveLength(3);
      expect(life).toEqual({ acquired: 1, released: 1, sends: 4 });
    }),
);

it.live("releases a scoped transport once when the run fails", () =>
  Effect.gen(function* () {
    const { layer, life } = scopedTransport(changingBody);
    const reason = yield* measure(options({ transport: layer })).pipe(
      Effect.flip,
    );

    expect(reason).toMatch(/^proxied: answered 400/u);
    expect(life).toEqual({ acquired: 1, released: 1, sends: 1 });
  }),
);

it.live("fails a proxy that answers an error", () =>
  Effect.gen(function* () {
    const failing = Layer.succeed(UpstreamTransport, {
      send: () =>
        Effect.fail(new ModelProxyError({ reason: "upstream_failed" })),
    });
    const reason = yield* measure(options({ transport: failing })).pipe(
      Effect.flip,
    );

    expect(reason).toMatch(/^proxied: answered 502/u);
  }),
);
