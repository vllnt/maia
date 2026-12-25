import { describe, expect, it } from "vitest";

import {
  closeExchange,
  emptySplitLog,
  markLeg,
  openExchange,
  startProbe,
  stopSplit,
} from "./relay-split.ts";
import { field, LINE, ms } from "./testing/rig.ts";

/** The run's two clocks read at one moment: the fake clock's 0 is 17:00:00.000Z. */
const ORIGIN = { perf: 0, wall: Date.UTC(2026, 11, 25, 17, 0, 0) };

/** A log on the fake clock, and the lines its sink has taken so far. */
const fakeLog = () => {
  const lines: string[] = [];
  const log = emptySplitLog(ORIGIN);
  log.sink = (line) => {
    lines.push(line);
  };
  return { lines, log };
};

describe("the split line on a fake clock", () => {
  it("writes the line the moment the request ends, and nothing while it runs", () => {
    const { lines, log } = fakeLog();
    const exchange = openExchange(log, 1000);
    markLeg(exchange, "first", 1040);
    expect(lines).toEqual([]);
    markLeg(exchange, "end", 1050);
    expect(lines).toEqual([]);
    closeExchange(log, exchange, { at: 1050, outcome: "200" });
    expect(lines).toEqual([
      "maestro-node.mjs: relay split n=1 outcome=200 op=none start_at=17:00:01.000Z body=none sent=none first=40 first_at=17:00:01.040Z end=50 end_at=17:00:01.050Z gone=none tap_lag=0 probe=0 probe_bad=0",
    ]);
  });

  it("prints the shape of a 504 that took 12.9 s with the Node answering late", () => {
    const { lines, log } = fakeLog();
    log.probes.push({ endedAt: 13_900, ok: true, startedAt: 2000 });
    log.lags.push({ at: 5000, lag: 120 });
    const exchange = openExchange(log, 1000);
    exchange.operation = "turn.send";
    markLeg(exchange, "body", 1004);
    markLeg(exchange, "sent", 1006);
    markLeg(exchange, "first", 13_912);
    closeExchange(log, exchange, { at: 13_913, outcome: "504" });
    expect(lines).toEqual([
      "maestro-node.mjs: relay split n=1 outcome=504 op=turn.send start_at=17:00:01.000Z body=4 sent=6 first=12912 first_at=17:00:13.912Z end=none end_at=none gone=none tap_lag=120 probe=11900 probe_bad=0",
    ]);
  });

  it("counts a probe still running by its age, and a failed probe as bad", () => {
    const { lines, log } = fakeLog();
    log.probes.push(
      { endedAt: 4000, ok: false, startedAt: 3000 },
      { startedAt: 2000 },
    );
    closeExchange(log, openExchange(log, 1000), { at: 13_913, outcome: "504" });
    const [line = ""] = lines;
    expect(ms(line, "probe")).toBe(11_913);
    expect(field(line, "probe_bad")).toBe("1");
  });

  it("writes a line for every request, a fast 2xx reply too, in the order they end", () => {
    const { lines, log } = fakeLog();
    const slow = openExchange(log, 0);
    const refused = openExchange(log, 100);
    closeExchange(log, refused, { at: 140, outcome: "409" });
    closeExchange(log, slow, { at: 150, outcome: "200" });
    expect(lines.map((line) => field(line, "n"))).toEqual(["2", "1"]);
    expect(lines.map((line) => field(line, "outcome"))).toEqual(["409", "200"]);
  });

  it("writes one line for a request that closes twice", () => {
    const { lines, log } = fakeLog();
    const exchange = openExchange(log, 0);
    closeExchange(log, exchange, { at: 40, outcome: "200" });
    closeExchange(log, exchange, { at: 90, outcome: "ECONNRESET" });
    expect(lines).toHaveLength(1);
  });

  it("writes a request still open at the stop as pending, and no line after", () => {
    const { lines, log } = fakeLog();
    const exchange = openExchange(log, 0);
    markLeg(exchange, "sent", 3);
    stopSplit(log, 4000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "n=1 outcome=pending op=none start_at=17:00:00.000Z body=none sent=3 first=none first_at=none end=none end_at=none",
    );
    closeExchange(log, exchange, { at: 5300, outcome: "ECONNRESET" });
    expect(lines).toHaveLength(1);
  });

  it("writes nothing when no sink is set", () => {
    const log = emptySplitLog(ORIGIN);
    expect(() => {
      closeExchange(log, openExchange(log, 0), { at: 40, outcome: "200" });
      stopSplit(log, 50);
    }).not.toThrow();
  });

  it("keeps hostile text out of every field", () => {
    const { lines, log } = fakeLog();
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
