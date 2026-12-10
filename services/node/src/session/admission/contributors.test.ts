import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { contributorResources, makeContributorWindow } from "./contributors.js";

const GIB = 1024 ** 3;

describe("Sessions behind host pressure", () => {
  it.effect(
    "reports CPU over the real window between reads, not the cumulative total",
    () =>
      Effect.gen(function* () {
        const window = makeContributorWindow();
        const first = yield* window(
          [
            { cpuTimeMilliseconds: 600_000, rssBytes: GIB, sessionId: "a" },
            { cpuTimeMilliseconds: 10, rssBytes: 3 * GIB, sessionId: "b" },
          ],
          0,
          ["cpu"],
        );
        expect(first).toEqual([]);
        const second = yield* window(
          [
            { cpuTimeMilliseconds: 600_100, rssBytes: GIB, sessionId: "a" },
            { cpuTimeMilliseconds: 10_010, rssBytes: 3 * GIB, sessionId: "b" },
          ],
          5000,
          ["cpu", "memory"],
        );
        expect(second).toEqual([
          {
            cpuPercent: 200,
            rssBytes: 3 * GIB,
            sampleWindowMs: 5000,
            sessionId: "b",
          },
          {
            cpuPercent: 2,
            rssBytes: GIB,
            sampleWindowMs: 5000,
            sessionId: "a",
          },
        ]);
      }),
  );

  it.effect(
    "ranks by memory, keeps five, and omits CPU on a stale or reset window",
    () =>
      Effect.gen(function* () {
        const window = makeContributorWindow();
        const sessions = Array.from({ length: 7 }, (_, index) => ({
          cpuTimeMilliseconds: 1000,
          rssBytes: (index + 1) * GIB,
          sessionId: `s-${String(index)}`,
        }));
        yield* window(sessions, 0, []);
        const stale = yield* window(sessions, 60_000, ["memory"]);
        expect(stale.map(({ sessionId }) => sessionId)).toEqual([
          "s-6",
          "s-5",
          "s-4",
          "s-3",
          "s-2",
        ]);
        expect(stale.every((item) => item.cpuPercent === undefined)).toBe(true);
        const reset = yield* window(
          [{ cpuTimeMilliseconds: 10, rssBytes: GIB, sessionId: "s-0" }],
          65_000,
          ["cpu"],
        );
        expect(reset).toEqual([]);
      }),
  );

  it("explains CPU and memory pressure, never disk or calm", () => {
    expect(contributorResources()).toEqual([]);
    expect(contributorResources({ level: "ok", resources: [] })).toEqual([]);
    expect(
      contributorResources({ level: "warn", resources: ["disk", "memory"] }),
    ).toEqual(["memory"]);
  });
});
