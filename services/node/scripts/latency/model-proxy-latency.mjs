import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import {
  Agent as HttpsAgent,
  createServer,
  request as httpsRequest,
} from "node:https";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { URL } from "node:url";
import { parseArgs, TextEncoder } from "node:util";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Console, Effect, FileSystem, Layer, Redacted, Result } from "effect";
import * as Dns from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";

import { isDirectRun } from "../../../../scripts/dev/environment.mjs";
import { makeGatewayFileSecretStore } from "../../dist/connection/index.js";
import {
  nodeLoopbackListener,
  nodeUpstreamTransport,
  serveModelProxy,
} from "../../dist/model-proxy/index.js";
import { UpstreamTransport } from "../../dist/model-proxy/proxy.js";
import { gatewayKeyRef } from "../../dist/secret-store/index.js";
import { issue } from "../../src/testing/network/x509.ts";

/**
 * Added latency of the model proxy per streamed request. One process runs a
 * synthetic SSE upstream over HTTPS on loopback, signed by an authority made
 * for the run, and sends the same request two ways, one at a time and
 * interleaved: straight to it with a keep-alive HTTPS client, as a vendor CLI
 * holds its connection, and through the built proxy library with its own
 * listener, transport and file key store. Prints the p99 delta and exits 1
 * above the budget or on any failed, stalled or wrong answer.
 *
 * Usage: node services/node/scripts/model-proxy-latency.mjs
 *   [--samples 2000] [--warmup 200] [--budget-ms 2] [--inject-delay-ms 0]
 *
 * @typedef {Readonly<{ first: number; total: number }>} Sample
 * @typedef {Readonly<{ p50: number; p99: number; max: number }>} Summary
 * @typedef {Readonly<{ samples: number; warmup: number; budgetMs: number; delayMs: number; timeoutMs: number; transport: Layer.Layer<UpstreamTransport> }>} Options
 * @typedef {{ release: (() => void) | undefined }} Gate
 * @typedef {{ readonly gates: Map<string, Gate>; host: string }} Listening
 * @typedef {Readonly<{ authority: string; certificate: string; key: string }>} Certificates
 * @typedef {Readonly<{ direct: Summary; proxied: Summary }>} Paths
 * @typedef {Readonly<{ addedFirstP99: number; addedP99: number; budgetMs: number; firsts: Paths; pass: boolean; totals: Paths }>} Verdict
 */

export const metric = "model_proxy.added.p99.ms";

/** The upstream name the proxy allows; the static DNS answers a public address it never dials. */
const UPSTREAM = new URL("https://api.example.com/v1");
const PUBLIC_ANSWER = "93.184.216.34";
const PATH = "/chat/completions";
const TARGET = `${UPSTREAM.pathname}${PATH}`;
const CONNECTION = "conn_bench";
/** Credential-shaped values built from plainly fake parts. */
const KEY = ["fake", "upstream", "key", "bench"].join("-");
const TOKEN = ["fake", "session", "token", "bench"].join("-");
const REQUEST_ID = "x-bench-request";

const encoder = new TextEncoder();
const REQUEST_BODY = Buffer.from(
  JSON.stringify({
    messages: [{ content: "Say hello.", role: "user" }],
    model: "bench-model",
    stream: true,
  }),
);
/** Eight SSE events; every event after the first waits for the client to read the first. */
const EVENTS = Array.from({ length: 8 }, (_, index) =>
  encoder.encode(
    `data: ${JSON.stringify({ choices: [{ delta: { content: `token ${String(index)}` } }] })}\n\n`,
  ),
);
const EXPECTED = Buffer.concat(EVENTS);

/**
 * Nearest-rank percentile.
 * @param {ReadonlyArray<number>} values
 * @param {number} quantile
 */
export const percentile = (values, quantile) => {
  const sorted = values.toSorted((left, right) => left - right);
  return (
    sorted[
      Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)
    ] ?? Number.NaN
  );
};

/**
 * @param {ReadonlyArray<number>} values
 * @returns {Summary}
 */
export const summarize = (values) => ({
  max: Math.max(...values),
  p50: percentile(values, 0.5),
  p99: percentile(values, 0.99),
});

/**
 * The verdict over one run: the p99 the proxy adds to a whole streamed
 * request, and whether it stays within the budget.
 * @param {ReadonlyArray<Sample>} direct
 * @param {ReadonlyArray<Sample>} proxied
 * @param {number} budgetMs
 * @returns {Verdict}
 */
export const verdict = (direct, proxied, budgetMs) => {
  const totals = {
    direct: summarize(direct.map(({ total }) => total)),
    proxied: summarize(proxied.map(({ total }) => total)),
  };
  const firsts = {
    direct: summarize(direct.map(({ first }) => first)),
    proxied: summarize(proxied.map(({ first }) => first)),
  };
  const addedP99 = totals.proxied.p99 - totals.direct.p99;
  return {
    addedFirstP99: firsts.proxied.p99 - firsts.direct.p99,
    addedP99,
    budgetMs,
    firsts,
    pass: addedP99 <= budgetMs,
    totals,
  };
};

/**
 * An authority made for the run and the upstream's certificate it signed.
 * Keys never leave memory.
 * @returns {Certificates}
 */
const issueCertificates = () => {
  const authority = issue({ serial: 1, subject: "Benchmark authority" });
  const server = issue({
    authority,
    hosts: [UPSTREAM.hostname],
    serial: 2,
    subject: "Benchmark upstream",
  });
  return {
    authority: authority.certificate,
    certificate: server.certificate,
    key: server.key.export({ format: "pem", type: "pkcs8" }).toString(),
  };
};

/**
 * Trusts the run's authority in this process alone, beside the default
 * authorities, as `network.ca_file` does, and restores them when the scope
 * closes. Both paths verify the upstream's certificate against it.
 * @param {string} authority
 */
const trustAuthority = (authority) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = getCACertificates("default");
      setDefaultCACertificates([...before, authority]);
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        setDefaultCACertificates(before);
      }),
  );

/**
 * Whether the upstream got the exact request the client sent, with the key
 * in place of the Session token.
 * @param {import("node:http").IncomingMessage} request
 * @param {Buffer} body
 * @param {string} host
 */
const isExactRequest = (request, body, host) =>
  request.method === "POST" &&
  request.url === TARGET &&
  request.headers.host === host &&
  request.headers.authorization === `Bearer ${KEY}` &&
  body.equals(REQUEST_BODY);

/**
 * Sends the first event at once and holds the rest on the gate until the
 * client has read it; a closed response drops the gate's release.
 * @param {Gate} gate
 * @param {import("node:http").ServerResponse} response
 */
const streamEvents = (gate, response) => {
  response.once("close", () => {
    gate.release = undefined;
  });
  gate.release = () => {
    EVENTS.slice(1).forEach((event) => response.write(event));
    response.end();
  };
  response.writeHead(200, { ["content-type"]: "text/event-stream" });
  response.write(EVENTS[0]);
};

/**
 * Answers one upstream request: 400 for anything but the exact request of a
 * gate the run holds, the gated event stream otherwise.
 * @param {Listening} listening
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 */
const answer = (listening, request, response) => {
  /** @type {Array<Buffer>} */
  const chunks = [];
  request.on("data", (/** @type {Buffer} */ chunk) => chunks.push(chunk));
  request.once("end", () => {
    const gate = listening.gates.get(String(request.headers[REQUEST_ID] ?? ""));
    if (
      gate === undefined ||
      !isExactRequest(request, Buffer.concat(chunks), listening.host)
    ) {
      response.writeHead(400).end();
      return;
    }
    streamEvents(gate, response);
  });
};

/**
 * @typedef {Readonly<{
 *   port: number;
 *   server: import("node:https").Server;
 *   sockets: Set<import("node:stream").Duplex>;
 * }>} Upstream
 */

/**
 * Opens the synthetic upstream: node:https on loopback with the run's
 * certificate, tracking every connection so the scope can end it.
 * @param {Map<string, Gate>} gates
 * @param {Certificates} certificates
 * @returns {Effect.Effect<Upstream, string>}
 */
const openUpstream = (gates, certificates) =>
  Effect.callback((resume) => {
    /** @type {Set<import("node:stream").Duplex>} */
    const sockets = new Set();
    /** @type {Listening} */
    const listening = { gates, host: "" };
    const server = createServer(
      { cert: certificates.certificate, key: certificates.key },
      (request, response) => {
        answer(listening, request, response);
      },
    );
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    server.once("error", () => {
      resume(Effect.fail("the synthetic upstream could not listen"));
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null ? address.port : 0;
      listening.host = `${UPSTREAM.hostname}:${String(port)}`;
      resume(Effect.succeed({ port, server, sockets }));
    });
  });

/**
 * The synthetic upstream for one run. Closing the scope ends every
 * connection and the server.
 * @param {Map<string, Gate>} gates
 * @param {Certificates} certificates
 */
const startUpstream = (gates, certificates) =>
  Effect.acquireRelease(
    openUpstream(gates, certificates),
    ({ server, sockets }) =>
      Effect.callback((resume) => {
        sockets.forEach((socket) => socket.destroy());
        server.close(() => {
          resume(Effect.void);
        });
      }),
  );

/**
 * The real file store, private to its owner, in a directory made for the run and removed
 * with it, holding the fake key the proxy reads on every request.
 */
const fileSecretStore = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const accounts = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-model-proxy-bench-",
  });
  yield* fileSystem.makeDirectory(join(accounts, CONNECTION), { mode: 0o700 });
  const store = yield* makeGatewayFileSecretStore(accounts);
  yield* store.put(gatewayKeyRef(CONNECTION), Redacted.make(KEY));
  return store;
}).pipe(Effect.mapError(() => "the synthetic key could not be stored"));

/**
 * The shipped transport, sent to the loopback upstream's port: the URL stays
 * HTTPS with the upstream name as Host and TLS server name, and the address
 * the proxy checked becomes loopback. `delayMs` adds a known cost to prove
 * the gate.
 * @param {Layer.Layer<UpstreamTransport>} transport
 * @param {number} port
 * @param {number} delayMs
 */
const loopbackUpstream = (transport, port, delayMs) =>
  Layer.effect(
    UpstreamTransport,
    Effect.gen(function* () {
      const inner = yield* UpstreamTransport;
      return {
        /** @param {import("../../dist/model-proxy/proxy.js").UpstreamRequest} request */
        send: (request) => {
          const url = new URL(request.url);
          url.port = String(port);
          const sent = inner.send({
            ...request,
            address: NetAddress.ipv4Loopback,
            url,
          });
          return delayMs > 0
            ? Effect.andThen(Effect.sleep(delayMs), sent)
            : sent;
        },
      };
    }),
  ).pipe(Layer.provide(transport));

/**
 * @typedef {Readonly<{
 *   agent: HttpAgent;
 *   bearer: string;
 *   headers: Readonly<Record<string, string>>;
 *   label: string;
 *   path: string;
 *   port: number;
 *   send: (options: import("node:https").RequestOptions, respond: (incoming: import("node:http").IncomingMessage) => void) => import("node:http").ClientRequest;
 *   servername?: string;
 * }>} Route
 */

/**
 * @typedef {Readonly<{
 *   gate: Gate;
 *   resume: (effect: Effect.Effect<Sample, string>) => void;
 *   started: number;
 * }>} Reading
 */

const CLOSED_EARLY = "the response closed before its end";

/**
 * The request options of a route, aborted by `signal`.
 * @param {Route} route
 * @param {string} id
 * @param {AbortSignal} signal
 */
const requestOptions = (route, id, signal) => ({
  agent: route.agent,
  headers: {
    ...route.headers,
    authorization: `Bearer ${route.bearer}`,
    ["content-type"]: "application/json",
    [REQUEST_ID]: id,
  },
  host: "127.0.0.1",
  method: "POST",
  path: route.path,
  port: route.port,
  servername: route.servername,
  signal,
});

/** Runs a gate's release once, if the upstream set one. @param {Gate} gate */
const releaseGate = (gate) => {
  const release = gate.release;
  gate.release = undefined;
  release?.();
};

/**
 * The sample of a response that ended: a 200 with every event, the first
 * read before the upstream sent the rest, or a failure that says what came instead.
 * @param {import("node:http").IncomingMessage} incoming
 * @param {Readonly<{ arrivals: ReadonlyArray<number>; chunks: ReadonlyArray<Buffer>; started: number }>} received
 * @returns {Effect.Effect<Sample, string>}
 */
const settle = (incoming, received) => {
  const finished = performance.now();
  const body = Buffer.concat(received.chunks);
  const { arrivals, started } = received;
  return incoming.statusCode === 200 &&
    body.equals(EXPECTED) &&
    arrivals.length > 1
    ? Effect.succeed({
        first: (arrivals[0] ?? finished) - started,
        total: finished - started,
      })
    : Effect.fail(
        `answered ${String(incoming.statusCode)} with ${String(body.length)} of ${String(EXPECTED.length)} bytes in ${String(arrivals.length)} reads`,
      );
};

/**
 * Reads one streamed response: times each read, releases the gate on the
 * first, and settles at its end or fails as soon as it breaks off. Times
 * come from `performance.now()` inside the socket callbacks, the one clock
 * that sees each byte arrive.
 * @param {import("node:http").IncomingMessage} incoming
 * @param {Reading} reading
 */
const readStreamed = (incoming, reading) => {
  /** @type {Array<number>} */
  const arrivals = [];
  /** @type {Array<Buffer>} */
  const chunks = [];
  incoming.on("data", (/** @type {Buffer} */ chunk) => {
    arrivals.push(performance.now());
    chunks.push(chunk);
    releaseGate(reading.gate);
  });
  incoming.once("end", () => {
    reading.resume(
      settle(incoming, { arrivals, chunks, started: reading.started }),
    );
  });
  incoming.once("error", () => {
    reading.resume(Effect.fail(CLOSED_EARLY));
  });
  incoming.once("close", () => {
    if (!incoming.complete) reading.resume(Effect.fail(CLOSED_EARLY));
  });
};

/**
 * Sends one streamed request on its route and reads the answer; an
 * interruption aborts the request.
 * @param {Route} route
 * @param {string} id
 * @param {Gate} gate
 * @returns {Effect.Effect<Sample, string>}
 */
const sendStreamed = (route, id, gate) =>
  Effect.callback((resume, signal) => {
    const started = performance.now();
    const outgoing = route.send(
      requestOptions(route, id, signal),
      (incoming) => {
        readStreamed(incoming, { gate, resume, started });
      },
    );
    outgoing.once("error", () => {
      resume(Effect.fail("the request failed"));
    });
    outgoing.end(REQUEST_BODY);
  });

/**
 * One streamed request with a gate of its own, removed and released whichever way
 * the request ends.
 * @param {Map<string, Gate>} gates
 * @param {Route} route
 * @returns {Effect.Effect<Sample, string>}
 */
const streamedRequest = (gates, route) =>
  Effect.suspend(() => {
    const id = randomUUID();
    /** @type {Gate} */
    const gate = { release: undefined };
    gates.set(id, gate);
    return sendStreamed(route, id, gate).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          gates.delete(id);
          gate.release = undefined;
        }),
      ),
    );
  });

/**
 * A streamed request bounded by the run's deadline, its failure named by the
 * route's label.
 * @param {Map<string, Gate>} gates
 * @param {number} timeoutMs
 * @param {Route} route
 * @returns {Effect.Effect<Sample, string>}
 */
const timedRequest = (gates, timeoutMs, route) =>
  streamedRequest(gates, route).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          `no complete answer within ${String(timeoutMs)} ms: the stream stalled or held its events to the end`,
        ),
    }),
    Effect.mapError((reason) => `${route.label}: ${reason}`),
  );

/** One socket, kept alive between requests, as a vendor CLI keeps its connection. */
const KEEP_ALIVE = { keepAlive: true, maxSockets: 1 };

/** A keep-alive client of one socket, destroyed with the scope. @param {() => HttpAgent} make */
const scopedAgent = (make) =>
  Effect.acquireRelease(Effect.sync(make), (agent) =>
    Effect.sync(() => {
      agent.destroy();
    }),
  );

/**
 * The upstream, the trust and the key store for one run, and the proxy in
 * front of them. The run's scope owns the transport and DNS layers, not
 * the proxy's start, so a transport that holds resources keeps them through
 * every round. Everything closes with the scope.
 * @param {Options} options
 * @param {Map<string, Gate>} gates
 */
const startPaths = (options, gates) =>
  Effect.gen(function* () {
    const certificates = issueCertificates();
    yield* trustAuthority(certificates.authority);
    const upstream = yield* startUpstream(gates, certificates);
    const secrets = yield* fileSecretStore;
    const services = yield* Layer.build(
      Layer.mergeAll(
        loopbackUpstream(options.transport, upstream.port, options.delayMs),
        Dns.layerStatic({
          hosts: { [UPSTREAM.hostname]: [PUBLIC_ANSWER] },
        }).pipe(Layer.orDie),
      ),
    );
    const proxyPort = yield* serveModelProxy({
      keyRef: gatewayKeyRef(CONNECTION),
      listenHost: "127.0.0.1",
      listenPort: 0,
      secrets,
      sessionToken: Redacted.make(TOKEN),
      upstream: UPSTREAM,
    }).pipe(
      Effect.mapError(({ reason }) => `the proxy refused to start: ${reason}`),
      Effect.provideContext(services),
    );
    return { proxyPort, upstreamPort: upstream.port };
  });

/**
 * The two routes of a run, each with a keep-alive client of one socket that
 * closes with the scope: HTTPS straight to the upstream, verifying its
 * certificate for the upstream's name, and HTTP to the proxy's listener.
 * @param {Readonly<{ proxyPort: number; upstreamPort: number }>} ports
 */
const openRoutes = ({ proxyPort, upstreamPort }) =>
  Effect.gen(function* () {
    const directAgent = yield* scopedAgent(() => new HttpsAgent(KEEP_ALIVE));
    const proxiedAgent = yield* scopedAgent(() => new HttpAgent(KEEP_ALIVE));
    /** @type {Route} */
    const direct = {
      agent: directAgent,
      bearer: KEY,
      headers: { host: `${UPSTREAM.hostname}:${String(upstreamPort)}` },
      label: "direct",
      path: TARGET,
      port: upstreamPort,
      send: httpsRequest,
      servername: UPSTREAM.hostname,
    };
    /** @type {Route} */
    const proxied = {
      agent: proxiedAgent,
      bearer: TOKEN,
      headers: {},
      label: "proxied",
      path: PATH,
      port: proxyPort,
      send: httpRequest,
    };
    return { direct, proxied };
  });

/**
 * The round numbers from 0 to `count`, exclusive.
 * @param {number} count
 */
const indexes = (count) => Array.from({ length: count }, (_, index) => index);

/**
 * The warm-up rounds, then the sampled rounds, one request at a time; even
 * rounds go direct first and odd rounds proxied first. Answers each path's
 * samples in round order.
 * @param {Options} options
 * @param {Map<string, Gate>} gates
 * @param {Readonly<{ direct: Route; proxied: Route }>} routes
 */
const runRounds = (options, gates, routes) => {
  const direct = timedRequest(gates, options.timeoutMs, routes.direct);
  const proxied = timedRequest(gates, options.timeoutMs, routes.proxied);
  /** @param {number} index */
  const round = (index) =>
    Effect.gen(function* () {
      if (index % 2 === 0) {
        const first = yield* direct;
        return { direct: first, proxied: yield* proxied };
      }
      const first = yield* proxied;
      return { direct: yield* direct, proxied: first };
    });
  return Effect.gen(function* () {
    yield* Effect.forEach(indexes(options.warmup), round);
    const rounds = yield* Effect.forEach(indexes(options.samples), round);
    return {
      direct: rounds.map((sample) => sample.direct),
      proxied: rounds.map((sample) => sample.proxied),
    };
  });
};

/**
 * One run: the paths, the routes and the rounds in one scope, which closes
 * everything on success, failure or interruption. Answers both paths'
 * samples and the ports it closed.
 * @param {Options} options
 */
export const measure = (options) =>
  Effect.gen(function* () {
    /** @type {Map<string, Gate>} */
    const gates = new Map();
    const ports = yield* startPaths(options, gates);
    const routes = yield* openRoutes(ports);
    const samples = yield* runRounds(options, gates, routes);
    return { ...samples, ports: [ports.proxyPort, ports.upstreamPort] };
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        nodeLoopbackListener,
        NodeFileSystem.layer,
        NodeCrypto.layer,
      ),
    ),
  );

/** @param {number} value */
const ms = (value) => `${value.toFixed(3)} ms`;

/**
 * @param {Verdict} result
 * @param {Options} options
 */
export const report = (result, options) =>
  [
    `model proxy added latency, ${String(options.samples)} interleaved streamed requests a path after ${String(options.warmup)} warm-up rounds${options.delayMs > 0 ? `, ${String(options.delayMs)} ms injected` : ""}`,
    `  direct    last byte p50 ${ms(result.totals.direct.p50)} p99 ${ms(result.totals.direct.p99)} max ${ms(result.totals.direct.max)}`,
    `  proxied   last byte p50 ${ms(result.totals.proxied.p50)} p99 ${ms(result.totals.proxied.p99)} max ${ms(result.totals.proxied.max)}`,
    `  first byte p99 direct ${ms(result.firsts.direct.p99)} proxied ${ms(result.firsts.proxied.p99)} added ${ms(result.addedFirstP99)}`,
    `  added p99 ${ms(result.addedP99)} (budget ${ms(result.budgetMs)}): ${result.pass ? "pass" : "FAIL"}`,
  ].join("\n");

const usage =
  "Usage: model-proxy-latency.mjs [--samples 100..100000] [--warmup 0..10000] [--budget-ms >0..1000] [--inject-delay-ms 0..1000]";

/** The flags and their defaults. @satisfies {import("node:util").ParseArgsOptionsConfig} */
const FLAGS = {
  ["budget-ms"]: { default: "2", type: "string" },
  ["inject-delay-ms"]: { default: "0", type: "string" },
  samples: { default: "2000", type: "string" },
  warmup: { default: "200", type: "string" },
};

/**
 * A flag's finite number within its bounds, or none.
 * @param {unknown} text
 * @param {number} low
 * @param {number} high
 * @returns {number | undefined}
 */
const bounded = (text, low, high) => {
  const value = Number(text);
  return Number.isFinite(value) && value >= low && value <= high
    ? value
    : undefined;
};

/**
 * The run's options from parsed flags: whole sample and warm-up counts, a
 * positive budget, every value finite and bounded; none otherwise.
 * @param {Readonly<Record<string, unknown>>} values
 * @returns {Options | undefined}
 */
const toOptions = (values) => {
  const samples = bounded(values.samples, 100, 100_000);
  const warmup = bounded(values.warmup, 0, 10_000);
  const budgetMs = bounded(values["budget-ms"], 0, 1000);
  const delayMs = bounded(values["inject-delay-ms"], 0, 1000);
  return samples !== undefined &&
    Number.isInteger(samples) &&
    warmup !== undefined &&
    Number.isInteger(warmup) &&
    budgetMs !== undefined &&
    budgetMs > 0 &&
    delayMs !== undefined
    ? {
        budgetMs,
        delayMs,
        samples,
        timeoutMs: 5000,
        transport: nodeUpstreamTransport,
        warmup,
      }
    : undefined;
};

/**
 * @param {ReadonlyArray<string>} argv
 * @returns {Result.Result<Options, string>}
 */
export const parseOptions = (argv) => {
  const parsed = Result.try(
    () => parseArgs({ args: [...argv], options: FLAGS, strict: true }).values,
  );
  const options = Result.isSuccess(parsed)
    ? toOptions(parsed.success)
    : undefined;
  return options === undefined ? Result.fail(usage) : Result.succeed(options);
};

/** A run on a busy machine says so; wall time there is noisy. */
const loadNote = () => {
  const [load = 0] = loadavg();
  return load > availableParallelism() * 0.7
    ? `note: load average ${load.toFixed(1)} on ${String(availableParallelism())} CPUs; wall time is noisy\n`
    : "";
};

/** @param {ReadonlyArray<string>} argv */
export const main = (argv) =>
  Effect.gen(function* () {
    const options = yield* Effect.fromResult(parseOptions(argv));
    const samples = yield* measure(options);
    const result = verdict(samples.direct, samples.proxied, options.budgetMs);
    yield* Console.log(`${loadNote()}${report(result, options)}`);
    yield* Console.log(JSON.stringify({ metric, value: result.addedP99 }));
    if (!result.pass)
      return yield* Effect.fail(
        `the proxy adds ${ms(result.addedP99)} at p99, above the ${ms(result.budgetMs)} budget`,
      );
  });

if (isDirectRun(import.meta.url))
  NodeRuntime.runMain(
    main(process.argv.slice(2)).pipe(
      Effect.tapError((reason) => Console.error(reason)),
    ),
    { disableErrorReporting: true },
  );
