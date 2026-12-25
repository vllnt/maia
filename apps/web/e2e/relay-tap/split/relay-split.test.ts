import { describe, expect, it } from "vitest";

import {
  closeExchange,
  emptySplitLog,
  markLeg,
  openExchange,
  relaySplitLines,
  startProbe,
  stopSplit,
} from "./relay-split.ts";
import { field, LINE, ms } from "./testing/rig.ts";

describe("relaySplitLines on a fake clock", () => {
  it("prints the shape of a 504 that took 12.9 s with the Node answering late", () => {
    const log = emptySplitLog();
    const exchange = openExchange(log, 1000);
    exchange.operation = "turn.send";
    markLeg(exchange, "body", 1004);
    markLeg(exchange, "sent", 1006);
    markLeg(exchange, "first", 13_912);
    closeExchange(log, exchange, { at: 13_913, outcome: "504" });
    log.probes.push({ endedAt: 13_900, ok: true, startedAt: 2000 });
    log.lags.push({ at: 5000, lag: 120 });
    expect(relaySplitLines(log, 14_000)).toEqual([
      "maestro-node.mjs: relay split n=1 outcome=504 op=turn.send body=4 sent=6 first=12912 end=none gone=none tap_lag=120 probe=11900 probe_bad=0",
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
    expect(line).toContain("n=1 outcome=ECONNRESET op=none body=none sent=3");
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
