/**
 * TEST INFRASTRUCTURE. Splits the time of one slow or failed Node operation
 * request into the legs the relay tap sees. The job log is public, so a line
 * holds integers and closed words: no text of a request, a reply or the
 * Node, and no log of the Node.
 */
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";

import { methodOf } from "../operations.ts";

const PREFIX = "maestro-node.mjs:";
const OPERATIONS_PATH = "/api/v1/operations";
/** A request that ran this long, open or closed, earns a line. */
export const SLOW_MS = 3000;
const MAX_LINES = 10;
/** Samples kept per series: over an hour at one a second. */
const MAX_KEPT = 4000;
/** A timer later than this counts as late. */
const MIN_LAG_MS = 50;
const LAG_TICK_MS = 100;
const STATUS_PATTERN = /^[1-5]\d\d$/u;
const NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,23}$/u;
/** A method id: lower-case words joined by dots. Any other text reads `other`. */
const METHOD_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/u;
/** The listener keeps a body up to this size; a larger one fails to parse and reads `other`. */
const MAX_BODY_BYTES = 262_144;

/** The moments the tap marks on one request, counted from its headers. */
export type Leg = "body" | "end" | "first" | "gone" | "sent";

export type SplitExchange = {
  closedAt?: number;
  readonly legs: Map<Leg, number>;
  readonly number: number;
  readonly openedAt: number;
  /** The method id the body names, once the body has ended. */
  operation?: string;
  outcome?: string;
  printed: "done" | "none" | "pending";
};

type LagSample = { readonly at: number; readonly lag: number };

/** One call of the probe: still running while `endedAt` is missing. */
export type ProbeSample = {
  endedAt?: number;
  ok?: boolean;
  readonly startedAt: number;
};

export type SplitLog = {
  readonly done: SplitExchange[];
  readonly lags: LagSample[];
  readonly open: Map<number, SplitExchange>;
  readonly probes: ProbeSample[];
  sequence: number;
  readonly stops: (() => void)[];
};

export const emptySplitLog = (): SplitLog => ({
  done: [],
  lags: [],
  open: new Map(),
  probes: [],
  sequence: 0,
  stops: [],
});

const keep = <T>(series: T[], sample: T) => {
  series.push(sample);
  if (series.length > MAX_KEPT) series.shift();
};

const count = (value: number) =>
  Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

const isServerAnswer = (outcome: string | undefined) =>
  outcome !== undefined && /^2\d\d$/u.test(outcome);

/** A request is worth a line when it ran long or did not end in a 2xx reply. */
const worthALine = (exchange: SplitExchange) =>
  (exchange.closedAt ?? 0) - exchange.openedAt >= SLOW_MS ||
  !isServerAnswer(exchange.outcome);

export const openExchange = (log: SplitLog, now: number): SplitExchange => {
  log.sequence += 1;
  const exchange: SplitExchange = {
    legs: new Map(),
    number: log.sequence,
    openedAt: now,
    printed: "none",
  };
  log.open.set(exchange.number, exchange);
  return exchange;
};

export const markLeg = (exchange: SplitExchange, leg: Leg, now: number) => {
  if (exchange.closedAt === undefined && !exchange.legs.has(leg))
    exchange.legs.set(leg, count(now - exchange.openedAt));
};

export const closeExchange = (
  log: SplitLog,
  exchange: SplitExchange,
  end: { readonly at: number; readonly outcome: string },
) => {
  if (exchange.closedAt !== undefined) return;
  exchange.closedAt = end.at;
  exchange.outcome = end.outcome;
  log.open.delete(exchange.number);
  if (worthALine(exchange)) keep(log.done, exchange);
};

type Watched = {
  readonly incoming: IncomingMessage;
  readonly response: ServerResponse;
  readonly upstream: ClientRequest;
};

const isOperation = ({ method, url }: IncomingMessage) =>
  method === "POST" && url?.split("?")[0] === OPERATIONS_PATH;

type Reply = { status?: string };

/** One request's exchange with the clock bound to it. */
type Tracker = {
  readonly close: (outcome: string) => void;
  readonly exchange: SplitExchange;
  readonly mark: (leg: Leg) => void;
};

const trackerOf = (log: SplitLog): Tracker => {
  const exchange = openExchange(log, performance.now());
  return {
    close: (outcome) => {
      closeExchange(log, exchange, { at: performance.now(), outcome });
    },
    exchange,
    mark: (leg) => {
      markLeg(exchange, leg, performance.now());
    },
  };
};

/** The Node's side: the flush to it, its first byte, its end and its failure. */
const watchUpstream = (
  { close, exchange, mark }: Tracker,
  upstream: ClientRequest,
  reply: Reply,
) => {
  upstream.once("finish", () => {
    mark("sent");
  });
  upstream.once("error", (error: NodeJS.ErrnoException) => {
    close(exchange.legs.has("gone") ? "client_gone" : (error.code ?? "ERROR"));
  });
  upstream.once("response", (answer) => {
    reply.status = String(answer.statusCode ?? 0);
    mark("first");
    if (exchange.legs.has("gone")) close("client_gone");
    answer.once("end", () => {
      mark("end");
      close(exchange.legs.has("gone") ? "client_gone" : (reply.status ?? "0"));
    });
  });
};

/** The shell's side: the end of its body, and its leaving before the reply ends. */
const watchShell = (
  { close, mark }: Tracker,
  { incoming, response }: Pick<Watched, "incoming" | "response">,
  reply: Reply,
) => {
  incoming.once("end", () => {
    mark("body");
  });
  response.once("close", () => {
    if (response.writableFinished) return;
    mark("gone");
    if (reply.status !== undefined) close("client_gone");
  });
};

/** The method id a body names, or `other` for a body that names none in the id grammar. */
const operationOf = (body: Buffer) => {
  try {
    const method = methodOf(JSON.parse(body.toString("utf8")));
    return METHOD_PATTERN.test(method) ? method : "other";
  } catch {
    return "other";
  }
};

/** Reads the method id from the body as it passes; the body goes on untouched. */
const watchName = (exchange: SplitExchange, incoming: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  incoming.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  });
  incoming.once("end", () => {
    exchange.operation = operationOf(Buffer.concat(chunks));
  });
};

/**
 * Times one operation request through its legs. It listens and changes
 * nothing: the tap forwards the same bytes at the same moments with or
 * without it.
 */
export const watchExchange = (log: SplitLog, watched: Watched) => {
  if (!isOperation(watched.incoming)) return;
  const tracker = trackerOf(log);
  const reply: Reply = {};
  watchUpstream(tracker, watched.upstream, reply);
  watchShell(tracker, watched, reply);
  watchName(tracker.exchange, watched.incoming);
};

type Window = {
  readonly bad: number;
  readonly lag: number;
  readonly probe: number;
};

const windowOf = (
  log: SplitLog,
  exchange: SplitExchange,
  now: number,
): Window => {
  const from = exchange.openedAt;
  const to = exchange.closedAt ?? now;
  const lag = log.lags
    .filter(({ at }) => at >= from && at <= to)
    .reduce((worst, sample) => Math.max(worst, sample.lag), 0);
  const probes = log.probes.filter(
    ({ endedAt, startedAt }) => startedAt <= to && (endedAt ?? now) >= from,
  );
  const probe = probes.reduce(
    (worst, { endedAt, startedAt }) =>
      Math.max(worst, (endedAt ?? now) - startedAt),
    0,
  );
  return {
    bad: probes.filter(({ ok }) => ok === false).length,
    lag,
    probe,
  };
};

const outcomeWord = (raw: string | undefined) => {
  if (raw === undefined) return "pending";
  if (raw === "client_gone") return raw;
  return STATUS_PATTERN.test(raw) || NAME_PATTERN.test(raw) ? raw : "other";
};

const legText = (exchange: SplitExchange, leg: Leg) => {
  const ms = exchange.legs.get(leg);
  return ms === undefined ? "none" : String(count(ms));
};

export const relaySplitLine = (
  log: SplitLog,
  exchange: SplitExchange,
  now: number,
) => {
  const { bad, lag, probe } = windowOf(log, exchange, now);
  const legs = (["body", "sent", "first", "end", "gone"] as const)
    .map((leg) => `${leg}=${legText(exchange, leg)}`)
    .join(" ");
  return `${PREFIX} relay split n=${String(exchange.number)} outcome=${outcomeWord(exchange.outcome)} op=${exchange.operation ?? "none"} ${legs} tap_lag=${String(count(lag))} probe=${String(count(probe))} probe_bad=${String(bad)}`;
};

/** The lines not printed yet: closed requests worth a line, and open ones past the slow mark. */
export const relaySplitLines = (log: SplitLog, now: number): string[] => {
  const fresh = [
    ...log.done.filter(({ printed }) => printed !== "done"),
    ...[...log.open.values()].filter(
      ({ openedAt, printed }) =>
        printed === "none" && now - openedAt >= SLOW_MS,
    ),
  ].toSorted((left, right) => left.number - right.number);
  const shown = fresh.slice(0, MAX_LINES);
  shown.forEach((exchange) => {
    exchange.printed = exchange.closedAt === undefined ? "pending" : "done";
  });
  const lines = shown.map((exchange) => relaySplitLine(log, exchange, now));
  const more = fresh.length - shown.length;
  return more > 0
    ? [...lines, `${PREFIX} relay split more=${String(more)}`]
    : lines;
};

/** Notes how late the tap's own timer runs: a busy host runs it late. */
export const startLagSampler = (log: SplitLog) => {
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = Math.round(now - last - LAG_TICK_MS);
    last = now;
    if (lag >= MIN_LAG_MS) keep(log.lags, { at: now, lag });
  }, LAG_TICK_MS);
  timer.unref();
  log.stops.push(() => {
    clearInterval(timer);
  });
};

/** The probe's pace: one call a second, each given 20 seconds. */
const PROBE_PACE = { deadlineMs: 20_000, everyMs: 1000 };

type ProbePace = typeof PROBE_PACE;

const withDeadline = (run: () => Promise<unknown>, deadlineMs: number) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("probe deadline"));
    }, deadlineMs);
    run().then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("probe failed"));
      },
    );
  });

/** One probe call, marked by how it ended. The promise never rejects. */
const probeOnce = (
  log: SplitLog,
  run: () => Promise<unknown>,
  deadlineMs: number,
) => {
  const sample: ProbeSample = { startedAt: performance.now() };
  keep(log.probes, sample);
  const finish = (ok: boolean) => {
    sample.endedAt = performance.now();
    sample.ok = ok;
  };
  return withDeadline(run, deadlineMs).then(
    () => {
      finish(true);
    },
    () => {
      finish(false);
    },
  );
};

/**
 * Calls `run` once a second, the next call after the last ends. A failure
 * marks the sample bad and nothing else: the probe never changes how the
 * flow ends.
 */
export const startProbe = (
  log: SplitLog,
  run: () => Promise<unknown>,
  pace: ProbePace = PROBE_PACE,
) => {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const next = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      probeOnce(log, run, pace.deadlineMs).then(next, next);
    }, pace.everyMs);
    timer.unref();
  };
  next();
  log.stops.push(() => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  });
};

export const stopSplit = (log: SplitLog) => {
  log.stops.splice(0).forEach((stop) => {
    stop();
  });
};
