import {
  createServer,
  type IncomingMessage,
  request as httpRequest,
} from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { relayReportLines, startRelayTap } from "../relay-tap.ts";

import {
  closeExchange,
  emptySplitLog,
  markLeg,
  openExchange,
  relaySplitLines,
  startProbe,
  stopSplit,
} from "./relay-split.ts";

/** What every line may hold: integers and closed words, nothing else. */
const LINE =
  /^maestro-node\.mjs: relay split n=\d+ outcome=(?:[1-5]\d\d|[A-Z][A-Z0-9_]{0,23}|client_gone|pending|other) body=(?:\d+|none) sent=(?:\d+|none) first=(?:\d+|none) end=(?:\d+|none) gone=(?:\d+|none) tap_lag=\d+ probe=\d+ probe_bad=\d+$/u;

const field = (line: string, name: string) =>
  new RegExp(`${name}=(\\S+)`, "u").exec(line)?.[1] ?? "";

const ms = (line: string, name: string) => Number(field(line, name));

describe("relaySplitLines on a fake clock", () => {
  it("prints the shape of a 504 that took 12.9 s with the Node answering late", () => {
    const log = emptySplitLog();
    const exchange = openExchange(log, 1000);
    markLeg(exchange, "body", 1004);
    markLeg(exchange, "sent", 1006);
    markLeg(exchange, "first", 13_912);
    closeExchange(log, exchange, { at: 13_913, outcome: "504" });
    log.probes.push({ endedAt: 13_900, ok: true, startedAt: 2000 });
    log.lags.push({ at: 5000, lag: 120 });
    expect(relaySplitLines(log, 14_000)).toEqual([
      "maestro-node.mjs: relay split n=1 outcome=504 body=4 sent=6 first=12912 end=none gone=none tap_lag=120 probe=11900 probe_bad=0",
    ]);
  });

  it("counts a probe still running by its age, and a failed probe as bad", () => {
    const log = emptySplitLog();
    const exchange = openExchange(log, 1000);
    closeExchange(log, exchange, { at: 13_913, outcome: "504" });
    log.probes.push(
      { endedAt: 4000, ok: false, startedAt: 3000 },
      { startedAt: 2000 },
    );
    const [line = ""] = relaySplitLines(log, 14_000);
    expect(ms(line, "probe")).toBe(12_000);
    expect(field(line, "probe_bad")).toBe("1");
  });

  it("prints a reply that was never answered as pending, then once more when it ends", () => {
    const log = emptySplitLog();
    const exchange = openExchange(log, 0);
    markLeg(exchange, "sent", 3);
    expect(relaySplitLines(log, 2999)).toEqual([]);
    expect(relaySplitLines(log, 3500)).toHaveLength(1);
    expect(relaySplitLines(log, 4000)).toEqual([]);
    closeExchange(log, exchange, { at: 5300, outcome: "ECONNRESET" });
    const [line = ""] = relaySplitLines(log, 6000);
    expect(line).toContain("n=1 outcome=ECONNRESET body=none sent=3 ");
    expect(relaySplitLines(log, 7000)).toEqual([]);
  });

  it("prints nothing for a fast 2xx reply and a line for a fast refusal", () => {
    const log = emptySplitLog();
    closeExchange(log, openExchange(log, 0), { at: 40, outcome: "200" });
    closeExchange(log, openExchange(log, 100), { at: 140, outcome: "409" });
    expect(relaySplitLines(log, 200)).toEqual([
      expect.stringContaining("n=2 outcome=409 "),
    ]);
  });

  it("caps a report at 10 lines and carries the rest to the next", () => {
    const log = emptySplitLog();
    Array.from({ length: 13 }, (_, index) => index).forEach((index) => {
      closeExchange(log, openExchange(log, index), {
        at: index + 1,
        outcome: "504",
      });
    });
    const first = relaySplitLines(log, 100);
    expect(first).toHaveLength(11);
    expect(first.at(-1)).toBe("maestro-node.mjs: relay split more=3");
    const second = relaySplitLines(log, 200);
    expect(second.map((line) => field(line, "n"))).toEqual(["11", "12", "13"]);
  });

  it("keeps hostile text out of every field", () => {
    const log = emptySplitLog();
    [
      "504 token=abc",
      "/home/someone/file",
      "econnreset",
      "Bearer abc123",
      "ECONNRESET",
      "client_gone",
      "204",
    ].forEach((outcome) => {
      closeExchange(log, openExchange(log, 0), { at: 9000, outcome });
    });
    const lines = relaySplitLines(log, 10_000);
    expect(lines).toHaveLength(7);
    lines.forEach((line) => {
      expect(line).toMatch(LINE);
    });
    expect(lines.map((line) => field(line, "outcome"))).toEqual([
      "other",
      "other",
      "other",
      "other",
      "ECONNRESET",
      "client_gone",
      "204",
    ]);
  });
});

describe("startProbe", () => {
  it("marks a rejecting and a hanging call bad and never throws", async () => {
    const log = emptySplitLog();
    let calls = 0;
    startProbe(
      log,
      () => {
        calls += 1;
        return calls % 2 === 0
          ? Promise.reject(new Error("refused with a secret"))
          : new Promise<never>(() => {
              // Never settles: the probe's deadline ends it.
            });
      },
      { deadlineMs: 60, everyMs: 10 },
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    stopSplit(log);
    const finished = log.probes.filter(({ ok }) => ok !== undefined);
    expect(finished.length).toBeGreaterThanOrEqual(2);
    expect(finished.every(({ ok }) => ok === false)).toBe(true);
    const settled = log.probes.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(log.probes.length).toBe(settled);
  });
});

/** A Node stand-in whose replies wait as the test plants. */
type Plan = {
  /** Close a request still waiting for its body after this long, as the Node's own clock does. */
  readonly nodeClockMs?: number;
  /** Wait before replying to any other body. */
  readonly otherMs: number;
  /** Wait before replying to a `turn.send` body. */
  readonly turnMs: number;
};

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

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

const startUpstream = async (plan: Plan) => {
  /** When this stand-in saw a request close before its body ended. */
  const abandoned: number[] = [];
  const server = createServer((incoming, response) => {
    watchBodyClock(incoming, plan, abandoned);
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
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  );
  return { abandoned, origin };
};

type Shell = {
  /** Drop the connection this long after sending. */
  readonly abortAfterMs?: number;
  /** Send the body this long after the headers. */
  readonly bodyAfterMs?: number;
  /** Send the first half of the body with the headers and the rest after `bodyAfterMs`. */
  readonly halfBody?: boolean;
  readonly operation: "node.status" | "turn.send";
};

const post = (origin: string, shell: Shell) =>
  new Promise<number>((resolve) => {
    const url = new URL(origin);
    const body = JSON.stringify({ method: shell.operation });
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
  });

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Starts the tap before a planted upstream and a probe that calls the upstream directly. */
const startRig = async (plan: Plan) => {
  const { abandoned, origin } = await startUpstream(plan);
  const tap = await startRelayTap(origin);
  closers.push(tap.close);
  startProbe(
    tap.stats.split,
    () => post(origin, { operation: "node.status" }),
    { deadlineMs: 5000, everyMs: 30 },
  );
  return { abandoned, tap, upstream: origin };
};

const only = (lines: readonly string[]) => {
  const turns = lines.filter((line) => line.includes("outcome=504 "));
  expect(turns).toHaveLength(1);
  return turns[0] ?? "";
};

describe("each reading rule lands on its own field", () => {
  it("1: a shell that sends its body late shows in body and sent, not in first", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 20 });
    await post(tap.origin, { bodyAfterMs: 700, operation: "turn.send" });
    const line = only(relaySplitLines(tap.stats.split, performance.now()));
    expect(line).toMatch(LINE);
    expect(ms(line, "body")).toBeGreaterThanOrEqual(650);
    expect(ms(line, "sent")).toBeGreaterThanOrEqual(650);
    expect(ms(line, "first") - ms(line, "sent")).toBeLessThan(300);
  });

  it("2: a slow handler on a healthy Node shows in first, with a quick probe", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 900 });
    await post(tap.origin, { operation: "turn.send" });
    const line = only(relaySplitLines(tap.stats.split, performance.now()));
    expect(line).toMatch(LINE);
    expect(ms(line, "sent")).toBeLessThan(300);
    expect(ms(line, "first") - ms(line, "sent")).toBeGreaterThanOrEqual(800);
    expect(ms(line, "probe")).toBeLessThan(300);
    expect(field(line, "probe_bad")).toBe("0");
  });

  it("3: a Node that answers everything slowly shows the same delay in probe, with an idle tap", async () => {
    const { tap } = await startRig({ otherMs: 700, turnMs: 900 });
    await post(tap.origin, { operation: "turn.send" });
    const line = only(relaySplitLines(tap.stats.split, performance.now()));
    expect(line).toMatch(LINE);
    expect(ms(line, "first") - ms(line, "sent")).toBeGreaterThanOrEqual(800);
    expect(ms(line, "probe")).toBeGreaterThanOrEqual(600);
    expect(ms(line, "tap_lag")).toBeLessThan(250);
  });

  it("4: a stalled tap process shows in tap_lag", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 900 });
    const sent = post(tap.origin, { operation: "turn.send" });
    await wait(200);
    // Holds the event loop for 600 ms, as a starved host does.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    await sent;
    const line = only(relaySplitLines(tap.stats.split, performance.now()));
    expect(line).toMatch(LINE);
    expect(ms(line, "tap_lag")).toBeGreaterThanOrEqual(450);
  });

  it("5: a shell that leaves first shows gone before first, and the outcome client_gone", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 900 });
    await post(tap.origin, { abortAfterMs: 300, operation: "turn.send" });
    await wait(900);
    const lines = relaySplitLines(tap.stats.split, performance.now());
    expect(lines).toHaveLength(1);
    const [line = ""] = lines;
    expect(line).toMatch(LINE);
    expect(field(line, "outcome")).toBe("client_gone");
    expect(ms(line, "gone")).toBeGreaterThanOrEqual(250);
    expect(ms(line, "first")).toBeGreaterThan(ms(line, "gone"));
  });

  it("forwards the reply untouched while timing it", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 20 });
    const status = await post(tap.origin, { operation: "turn.send" });
    expect(status).toBe(504);
  });
});

describe("a shell that leaves before its body ends", () => {
  const leave = {
    abortAfterMs: 200,
    bodyAfterMs: 1500,
    halfBody: true,
    operation: "turn.send",
  } as const;

  it("ends the request to the Node at once", async () => {
    const { abandoned, tap } = await startRig({ otherMs: 0, turnMs: 20 });
    await post(tap.origin, leave);
    await wait(300);
    expect(abandoned).toHaveLength(1);
  });

  it("reads as client_gone and not as a failure of the Node", async () => {
    const { tap } = await startRig({
      nodeClockMs: 500,
      otherMs: 0,
      turnMs: 20,
    });
    await post(tap.origin, leave);
    await wait(900);
    expect(tap.stats.failures).toEqual([]);
    expect(tap.stats.httpStatuses.get(502)).toBeUndefined();
    const lines = relaySplitLines(tap.stats.split, performance.now());
    expect(lines.map((line) => field(line, "outcome"))).toEqual([
      "client_gone",
    ]);
  });

  it("still notes a Node that resets a request whose shell stays", async () => {
    const { tap } = await startRig({
      nodeClockMs: 300,
      otherMs: 0,
      turnMs: 20,
    });
    const status = await post(tap.origin, {
      bodyAfterMs: 1200,
      halfBody: true,
      operation: "turn.send",
    });
    expect(status).toBe(502);
    expect(tap.stats.failures.map(({ outcome }) => outcome)).toEqual([
      "ECONNRESET",
    ]);
    const lines = relaySplitLines(tap.stats.split, performance.now());
    expect(lines.map((line) => field(line, "outcome"))).toEqual(["ECONNRESET"]);
  });
});

/** The split lines of a report, as the run log prints them. */
const splitLines = (lines: readonly string[]) =>
  lines.filter((line) => line.includes(" relay split "));

describe("the relay report", () => {
  it("carries each split line once, as the run log prints it", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 20 });
    await post(tap.origin, { operation: "turn.send" });
    // A Node that does not answer leaves the report without its events.
    const seeded = {
      node: {
        client: {
          listSessionEvents: () => Promise.reject(new Error("no events")),
        },
      },
      sessionId: "ses_stub",
      tap,
    };
    const first = splitLines(
      await relayReportLines(seeded, 0, { final: false }),
    );
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(LINE);
    expect(
      splitLines(await relayReportLines(seeded, 0, { final: true })),
    ).toEqual([]);
  });
});
