import {
  Agent as HttpAgent,
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { Socket } from "node:net";

import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import {
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Redacted,
  Result,
  type Scope,
  Stream,
} from "effect";
import * as NetAddress from "effect/net/NetAddress";

import {
  LoopbackListener,
  ModelProxyError,
  type ProxyHandler,
  type ProxyHeaders,
  type ProxyResponse,
  type UpstreamRequest,
  UpstreamTransport,
} from "./proxy.js";

/** The most bytes one request body may carry; a larger one gets 413. */
const MAXIMUM_REQUEST_BYTES = 32 * 1024 * 1024;

const upstreamFailed = () => new ModelProxyError({ reason: "upstream_failed" });

const plainHeaders = (headers: IncomingHttpHeaders): ProxyHeaders =>
  Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      value === undefined
        ? []
        : [[name, Array.isArray(value) ? value.join(", ") : value]],
    ),
  );

/** The whole request body, or none once it passes the bound. */
const readBody = (request: IncomingMessage) =>
  Effect.callback<Option.Option<Uint8Array>>((resume) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    request.on("data", (chunk: Uint8Array) => {
      total += chunk.length;
      if (total > MAXIMUM_REQUEST_BYTES) {
        request.removeAllListeners("data");
        resume(Effect.succeedNone);
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => {
      resume(Effect.succeedSome(Buffer.concat(chunks)));
    });
    request.once("error", () => {
      resume(Effect.succeedNone);
    });
  });

/** Writes one chunk; when the socket is full, waits for it to drain. */
const writeChunk = (response: ServerResponse, chunk: Uint8Array) =>
  Effect.callback<boolean>((resume) => {
    if (response.write(chunk)) resume(Effect.succeed(true));
    else
      response.once("drain", () => {
        resume(Effect.succeed(true));
      });
  });

/**
 * The upstream response behind each body this transport answers, so the
 * listener can relay it without a stream step per chunk. Any other body, such
 * as a refusal, streams through Effect.
 */
const upstreamBodies = new WeakMap<ProxyResponse["body"], IncomingMessage>();

/**
 * Relays an upstream body as it arrives and ends the response with it. The
 * pipe writes each chunk at once and pauses the upstream while the client's
 * socket is full; an upstream that fails or closes before its end fails typed.
 * Interruption, such as the client leaving, closes the upstream response at
 * once, as the Effect stream does.
 */
const relay = (incoming: IncomingMessage, response: ServerResponse) =>
  Effect.callback<boolean, ModelProxyError>((resume) => {
    const cut = () => {
      resume(Effect.fail(upstreamFailed()));
    };
    incoming.pipe(response);
    incoming.once("end", () => {
      resume(Effect.succeed(true));
    });
    incoming.on("error", cut);
    incoming.once("close", () => {
      if (!incoming.readableEnded) cut();
    });
    return Effect.sync(() => {
      incoming.destroy();
    });
  });

/** Writes each chunk of an Effect body, then ends the response. */
const streamBody = (response: ServerResponse, body: ProxyResponse["body"]) =>
  Stream.runForEach(body, (chunk) => writeChunk(response, chunk)).pipe(
    Effect.andThen(Effect.sync(() => response.end())),
  );

/** Sends the headers at once, then each chunk as it arrives, holding none back. */
const respond = (response: ServerResponse, answer: ProxyResponse) =>
  Effect.gen(function* () {
    response.writeHead(answer.status, answer.headers);
    response.flushHeaders();
    const incoming = upstreamBodies.get(answer.body);
    yield* incoming === undefined
      ? streamBody(response, answer.body)
      : relay(incoming, response);
  }).pipe(Effect.catch(() => Effect.sync(() => response.destroy())));

const serveOne = (
  handle: ProxyHandler,
  request: IncomingMessage,
  response: ServerResponse,
) =>
  Effect.gen(function* () {
    const body = yield* readBody(request);
    if (Option.isNone(body)) {
      response.writeHead(413).end();
      return true;
    }
    const answer = yield* handle({
      body: body.value,
      headers: plainHeaders(request.headers),
      method: request.method ?? "GET",
      target: request.url ?? "/",
    });
    yield* respond(response, answer);
    return true;
  }).pipe(Effect.scoped);

const listenFailed = () => new ModelProxyError({ reason: "listen_failed" });

const listen = (server: Server, address: NetAddress.IpAddress, port: number) =>
  Effect.callback<number, ModelProxyError>((resume) => {
    server.once("error", () => {
      resume(Effect.fail(listenFailed()));
    });
    server.listen(
      { exclusive: true, host: NetAddress.formatIp(address), port },
      () => {
        const bound = server.address();
        resume(
          typeof bound === "object" && bound !== null
            ? Effect.succeed(bound.port)
            : Effect.fail(listenFailed()),
        );
      },
    );
  });

const shut = (server: Server, sockets: ReadonlySet<Socket>) =>
  Effect.callback<boolean>((resume) => {
    sockets.forEach((socket) => socket.destroy());
    server.close(() => {
      resume(Effect.succeed(true));
    });
  });

/** One request per fiber; a client that disconnects interrupts its request. */
const makeServer = (
  run: (effect: Effect.Effect<boolean>) => Fiber.Fiber<boolean>,
  handle: ProxyHandler,
  sockets: Set<Socket>,
) => {
  const server = createServer((request, response) => {
    const fiber = run(serveOne(handle, request, response));
    response.once("close", () => {
      if (!response.writableFinished)
        run(Fiber.interrupt(fiber).pipe(Effect.as(true)));
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return server;
};

/** A node:http listener that closes with every connection when the scope closes. */
export const nodeLoopbackListener = Layer.succeed(LoopbackListener, {
  serve: (address, port, handle) =>
    Effect.gen(function* () {
      const run = yield* FiberSet.makeRuntime<never, boolean, never>();
      const sockets = new Set<Socket>();
      const server = makeServer(run, handle, sockets);
      return yield* Effect.acquireRelease(listen(server, address, port), () =>
        shut(server, sockets),
      );
    }),
});

/**
 * The upstream connections one transport keeps: alive between requests, at
 * most four idle per address, port and TLS server name, each closed after
 * four idle seconds, the most recent reused first. Open connections are not
 * capped, so a long stream never holds back another request.
 */
const POOL = {
  keepAlive: true,
  maxFreeSockets: 4,
  scheduling: "lifo",
  timeout: 4000,
} as const;

/** The transport's own connection pools, never the process-wide agents. */
type Pools = {
  closed: boolean;
  readonly http: HttpAgent;
  readonly https: HttpsAgent;
};

/**
 * Connects to the checked IP itself, so no second resolution can swap it,
 * while the URL's name stays the Host header and the TLS server name that
 * the certificate must match. The pool keys each connection by that IP, port
 * and server name; a request takes a kept connection when all three match.
 */
const requestOptions = (request: UpstreamRequest, signal: AbortSignal) => {
  const name = request.url.hostname.replaceAll(/^\[|\]$/gu, "");
  return {
    headers: {
      ...request.headers,
      authorization: `Bearer ${Redacted.value(request.key)}`,
      host: request.url.host,
    },
    host: NetAddress.formatIp(request.address),
    method: request.method,
    path: `${request.url.pathname}${request.url.search}`,
    port: request.url.port === "" ? undefined : Number(request.url.port),
    servername: Result.isSuccess(NetAddress.ipFromString(name))
      ? undefined
      : name,
    signal,
  };
};

/**
 * Opens the request on the checked address and answers the response head.
 * Interruption aborts the request through `signal` and destroys a response
 * that lands after it; a synchronous throw, such as an invalid header value,
 * fails typed.
 */
const open = (request: UpstreamRequest, pools: Pools) =>
  Effect.callback<IncomingMessage, ModelProxyError>((resume, signal) => {
    const options = requestOptions(request, signal);
    const answered = (incoming: IncomingMessage) => {
      if (signal.aborted) incoming.destroy();
      else resume(Effect.succeed(incoming));
    };
    const outgoing = Result.try(() =>
      request.url.protocol === "http:"
        ? httpRequest({ ...options, agent: pools.http }, answered)
        : httpsRequest({ ...options, agent: pools.https }, answered),
    );
    if (Result.isFailure(outgoing)) {
      resume(Effect.fail(upstreamFailed()));
      return;
    }
    outgoing.success.once("error", () => {
      resume(Effect.fail(upstreamFailed()));
    });
    outgoing.success.end(request.body.length === 0 ? undefined : request.body);
  });

/**
 * A response read to its end has already handed its connection back to the
 * pool; any other, unread like a redirect's or cut off by an interruption,
 * closes its connection so no later request reads its leftover bytes.
 */
const release = (incoming: IncomingMessage) =>
  incoming.complete && incoming.readableEnded
    ? Effect.void
    : Effect.sync(() => incoming.destroy());

/** Sends over the pools while the layer lives, and fails closed after. */
const sendOver =
  (pools: Pools) =>
  (
    request: UpstreamRequest,
  ): Effect.Effect<ProxyResponse, ModelProxyError, Scope.Scope> =>
    Effect.suspend(() =>
      pools.closed
        ? Effect.fail(upstreamFailed())
        : Effect.acquireRelease(open(request, pools), release, {
            interruptible: true,
          }),
    ).pipe(
      Effect.map((incoming) => {
        const body = NodeStream.fromReadable({
          evaluate: () => incoming,
          onError: upstreamFailed,
        });
        upstreamBodies.set(body, incoming);
        return {
          body,
          headers: plainHeaders(incoming.headers),
          status: incoming.statusCode ?? 502,
        };
      }),
    );

/**
 * node:http(s) to the address the proxy checked. The key reaches the
 * `authorization` header of its own request and nothing else; a kept
 * connection holds no key. The transport follows no redirect; the
 * proxy decides each one. Connections live as long as the layer: closing its
 * scope closes every one, and a later request fails without connecting.
 */
export const nodeUpstreamTransport = Layer.effect(
  UpstreamTransport,
  Effect.acquireRelease(
    Effect.sync((): Pools => ({
      closed: false,
      http: new HttpAgent(POOL),
      https: new HttpsAgent(POOL),
    })),
    (pools) =>
      Effect.sync(() => {
        pools.closed = true;
        pools.http.destroy();
        pools.https.destroy();
      }),
  ).pipe(Effect.map((pools) => ({ send: sendOver(pools) }))),
);
