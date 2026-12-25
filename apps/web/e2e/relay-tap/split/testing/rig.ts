import {
  type ClientRequest,
  createServer,
  type IncomingMessage,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import { expect } from "vitest";

import { startRelayTap } from "../../relay-tap.ts";
import { startProbe } from "../relay-split.ts";

/** What every line may hold: integers, wall-clock times and closed words, nothing else. */
export const LINE =
  /^maestro-node\.mjs: relay split n=\d+ outcome=(?:[1-5]\d\d|[A-Z][A-Z0-9_]{0,23}|client_gone|pending|other) op=(?:[a-z][a-z0-9._-]{0,63}|none|other) start_at=\d\d:\d\d:\d\d\.\d{3}Z body=(?:\d+|none) sent=(?:\d+|none) first=(?:\d+|none) first_at=(?:\d\d:\d\d:\d\d\.\d{3}Z|none) end=(?:\d+|none) end_at=(?:\d\d:\d\d:\d\d\.\d{3}Z|none) gone=(?:\d+|none) tap_lag=\d+ probe=\d+ probe_bad=\d+$/u;

export const field = (line: string, name: string) =>
  new RegExp(`${name}=(\\S+)`, "u").exec(line)?.[1] ?? "";

export const ms = (line: string, name: string) => Number(field(line, name));

/** A Node stand-in whose replies wait as the test plants. */
export type Plan = {
  /** Close a request still waiting for its body after this long, as the Node's own clock does. */
  readonly nodeClockMs?: number;
  /** Wait before replying to any other body. */
  readonly otherMs: number;
  /** Wait before replying to a `turn.send` body. */
  readonly turnMs: number;
};

const closers: (() => Promise<void>)[] = [];

/** Closes every server and tap a rig started; a test file calls it after each test. */
export const closeRigs = async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
};

/** Notes each request that closes before its body ends, and applies the Node's body clock. */
const watchBodyClock = (
  incoming: IncomingMessage,
  plan: Plan,
  abandoned: number[],
) => {
  incoming.on("close", () => {
    if (!incoming.complete) abandoned.push(performance.now());
  });
  if (plan.nodeClockMs === undefined) return;
  setTimeout(() => {
    if (!incoming.complete) incoming.socket.destroy();
  }, plan.nodeClockMs);
};

/** Replies once a request's body ends: a `turn.send` body gets a 504 after `turnMs`, any other a 200 after `otherMs`. */
const replyAfterBody = (
  incoming: IncomingMessage,
  response: ServerResponse,
  plan: Plan,
) => {
  let body = "";
  incoming.on("data", (chunk: Buffer) => {
    body += chunk.toString("utf8");
  });
  incoming.on("end", () => {
    const turn = body.includes("turn.send");
    setTimeout(
      () => {
        response.writeHead(turn ? 504 : 200, {
          "content-type": "application/json",
        });
        response.end("{}");
      },
      turn ? plan.turnMs : plan.otherMs,
    );
  });
};

/** Listens on a free loopback port and queues the server's close; returns its origin. */
const listen = async (server: Server) => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  );
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
};

const startUpstream = async (plan: Plan) => {
  /** When this stand-in saw a request close before its body ended. */
  const abandoned: number[] = [];
  const server = createServer((incoming, response) => {
    watchBodyClock(incoming, plan, abandoned);
    replyAfterBody(incoming, response, plan);
  });
  return { abandoned, origin: await listen(server) };
};

type Shell = {
  /** Drop the connection this long after sending. */
  readonly abortAfterMs?: number;
  /** Send this text instead of the envelope that names the operation. */
  readonly body?: string;
  /** Send the body this long after the headers. */
  readonly bodyAfterMs?: number;
  /** Send the first half of the body with the headers and the rest after `bodyAfterMs`. */
  readonly halfBody?: boolean;
  readonly operation: "node.status" | "turn.send";
};

/** Sends the body as the shell does: in two parts, late, or cut off, as its fields say. */
const sendBody = (request: ClientRequest, body: string, shell: Shell) => {
  request.flushHeaders();
  const first = shell.halfBody === true ? Math.ceil(body.length / 2) : 0;
  if (first > 0) request.write(body.slice(0, first));
  setTimeout(() => {
    request.end(body.slice(first));
  }, shell.bodyAfterMs ?? 0);
  if (shell.abortAfterMs !== undefined)
    setTimeout(() => {
      request.destroy();
    }, shell.abortAfterMs);
};

export const post = (origin: string, shell: Shell) =>
  new Promise<number>((resolve) => {
    const url = new URL(origin);
    const body =
      shell.body ?? JSON.stringify({ payload: { method: shell.operation } });
    const request = httpRequest(
      {
        headers: { "content-length": String(Buffer.byteLength(body)) },
        host: url.hostname,
        method: "POST",
        path: "/api/v1/operations",
        port: url.port,
      },
      (reply) => {
        reply.resume();
        reply.on("end", () => {
          resolve(reply.statusCode ?? 0);
        });
      },
    );
    request.on("error", () => {
      resolve(0);
    });
    sendBody(request, body, shell);
  });

export const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Starts the tap before a planted upstream and a probe that calls the
 * upstream directly. `lines` holds the split lines the tap wrote, each as
 * its request ended.
 */
export const startRig = async (plan: Plan) => {
  const { abandoned, origin } = await startUpstream(plan);
  const tap = await startRelayTap(origin);
  const lines: string[] = [];
  tap.stats.split.sink = (line) => {
    lines.push(line);
  };
  closers.push(tap.close);
  startProbe(
    tap.stats.split,
    () => post(origin, { operation: "node.status" }),
    { deadlineMs: 5000, everyMs: 30 },
  );
  return { abandoned, lines, tap, upstream: origin };
};

export const only = (lines: readonly string[]) => {
  const turns = lines.filter((line) => line.includes("outcome=504 "));
  expect(turns).toHaveLength(1);
  return turns[0] ?? "";
};
