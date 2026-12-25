/**
 * TEST INFRASTRUCTURE. Splits the time of each Node operation request into
 * the legs the relay tap sees, and writes one line when the request ends.
 * The job log is public, so a line holds integers, wall-clock times and
 * closed words: no text of a request, a reply or the Node, and no log of
 * the Node.
 */
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";
import process from "node:process";

import { methodOf } from "../operations.ts";

const PREFIX = "maestro-node.mjs:";
const OPERATIONS_PATH = "/api/v1/operations";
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
};

type LagSample = { readonly at: number; readonly lag: number };

/** One call of the probe: still running while `endedAt` is missing. */
export type ProbeSample = {
  endedAt?: number;
  ok?: boolean;
  readonly startedAt: number;
};

/** Both clocks read at one moment: the tap times legs on `perf` and prints them on `wall`. */
export type ClockOrigin = { readonly perf: number; readonly wall: number };

export type SplitLog = {
  readonly lags: LagSample[];
  readonly open: Map<number, SplitExchange>;
  readonly origin: ClockOrigin;
  readonly probes: ProbeSample[];
  sequence: number;
  /** Takes each line as its request ends. Without one a log writes nothing. */
  sink?: ((line: string) => void) | undefined;
  readonly stops: (() => void)[];
};

/** A test passes its own origin to run the log on a fake clock. */
export const emptySplitLog = (origin?: ClockOrigin): SplitLog => ({
  lags: [],
  open: new Map(),
  origin: origin ?? { perf: performance.now(), wall: Date.now() },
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

/** A moment on the tap's clock as the wall clock reads it: `17:20:10.627Z`. */
const wallText = ({ origin }: SplitLog, at: number) =>
  new Date(origin.wall + at - origin.perf).toISOString().slice(11);

/** The wall-clock time of a leg, or `none` while the leg has not happened. */
const legClock = (log: SplitLog, exchange: SplitExchange, leg: Leg) => {
  const ms = exchange.legs.get(leg);
  return ms === undefined
    ? "none"
    : wallText(log, exchange.openedAt + count(ms));
};

export const relaySplitLine = (
  log: SplitLog,
  exchange: SplitExchange,
  now: number,
) => {
  const { bad, lag, probe } = windowOf(log, exchange, now);
  const leg = (name: Leg) => `${name}=${legText(exchange, name)}`;
  const stamped = (name: "end" | "first") =>
    `${leg(name)} ${name}_at=${legClock(log, exchange, name)}`;
  return `${PREFIX} relay split n=${String(exchange.number)} outcome=${outcomeWord(exchange.outcome)} op=${exchange.operation ?? "none"} start_at=${wallText(log, exchange.openedAt)} ${leg("body")} ${leg("sent")} ${stamped("first")} ${stamped("end")} ${leg("gone")} tap_lag=${String(count(lag))} probe=${String(count(probe))} probe_bad=${String(bad)}`;
};

export const openExchange = (log: SplitLog, now: number): SplitExchange => {
  log.sequence += 1;
  const exchange: SplitExchange = {
    legs: new Map(),
    number: log.sequence,
    openedAt: now,
  };
  log.open.set(exchange.number, exchange);
  return exchange;
};

export const markLeg = (exchange: SplitExchange, leg: Leg, now: number) => {
  if (exchange.closedAt === undefined && !exchange.legs.has(leg))
    exchange.legs.set(leg, count(now - exchange.openedAt));
};

/** Closes a request once and writes its line then, not at a later report. */
export const closeExchange = (
  log: SplitLog,
  exchange: SplitExchange,
  end: { readonly at: number; readonly outcome: string },
) => {
  if (exchange.closedAt !== undefined) return;
  exchange.closedAt = end.at;
  exchange.outcome = end.outcome;
  log.open.delete(exchange.number);
  log.sink?.(relaySplitLine(log, exchange, end.at));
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

/** Writes a line to the run's output, where the runner stamps it. */
export const writeLine = (line: string) => {
  process.stdout.write(`${line}\n`);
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

/**
 * Ends the log. A request still open gets its line now, as `pending`: a
 * run that stops on a request the Node never answered still says so. The
 * sink stops here, so the closes that follow write nothing.
 */
export const stopSplit = (log: SplitLog, now = performance.now()) => {
  log.open.forEach((exchange) => {
    log.sink?.(relaySplitLine(log, exchange, now));
  });
  log.sink = undefined;
  log.stops.splice(0).forEach((stop) => {
    stop();
  });
};
