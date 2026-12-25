import { afterEach, describe, expect, it } from "vitest";

import { relayReportLines } from "../relay-tap.ts";

import { relaySplitLines } from "./relay-split.ts";
import {
  closeRigs,
  field,
  LINE,
  ms,
  only,
  post,
  startRig,
  wait,
} from "./testing/rig.ts";

afterEach(closeRigs);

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

/** Bodies the shell could send that name no method id in the grammar. */
const unreadable = [
  JSON.stringify({ payload: { method: "turn.send Bearer abc123" } }),
  "turn.send {not json",
  JSON.stringify({
    filler: "x".repeat(300_000),
    payload: { method: "turn.send" },
  }),
];

describe("each line names its operation", () => {
  it("prints the method id the body carries", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 20 });
    expect(await post(tap.origin, { operation: "turn.send" })).toBe(504);
    const line = only(relaySplitLines(tap.stats.split, performance.now()));
    expect(line).toMatch(LINE);
    expect(field(line, "op")).toBe("turn.send");
  });

  it("prints other for text outside the grammar and none before the body ends", async () => {
    const { tap } = await startRig({ otherMs: 0, turnMs: 20 });
    await Promise.all([
      ...unreadable.map((body) =>
        post(tap.origin, { body, operation: "turn.send" }),
      ),
      post(tap.origin, {
        abortAfterMs: 300,
        bodyAfterMs: 1500,
        operation: "turn.send",
      }),
    ]);
    await wait(200);
    const lines = relaySplitLines(tap.stats.split, performance.now() + 4000);
    expect(lines).toHaveLength(4);
    lines.forEach((line) => {
      expect(line).toMatch(LINE);
    });
    expect(lines.map((line) => field(line, "op")).toSorted()).toEqual([
      "none",
      "other",
      "other",
      "other",
    ]);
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
