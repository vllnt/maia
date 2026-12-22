import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  makeTestService,
  openPortLeaseDatabase,
  operator,
} from "../testing/port-lease-database.js";

import { systemPortProbe } from "./bind-probe.js";
import type { PortLeaseResult } from "./store/index.js";

const CYCLES = 1000;
const P95_BUDGET_MILLISECONDS = 10;

const percentile = (samples: readonly number[], fraction: number): number => {
  const sorted = samples.toSorted((left, right) => left - right);
  return (
    sorted[
      Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)
    ] ?? Number.NaN
  );
};

const leaseIdOf = (result: PortLeaseResult): string =>
  result.method === "port.lease.list" ? "" : result.lease.leaseId;

/** One grant timed on the wall clock, then its release. */
const cycle = (
  service: Effect.Success<ReturnType<typeof makeTestService>>,
  index: number,
) =>
  Effect.gen(function* () {
    const started = performance.now();
    const acquired = yield* service.execute(operator, {
      method: "port.lease.acquire",
      parameters: { commandId: `acquire_${String(index)}`, purpose: "bench" },
    });
    const elapsed = performance.now() - started;
    yield* service.execute(operator, {
      method: "port.lease.release",
      parameters: {
        commandId: `release_${String(index)}`,
        leaseId: leaseIdOf(acquired),
      },
    });
    return elapsed;
  });

describe("port lease acquire latency", () => {
  it.runIf(process.env.MAIA_NODE_RUN_PORT_LEASE_BENCHMARK === "1")(
    "keeps 1,000 acquire/release cycles on a file database under the p95 budget",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "maia-port-lease-bench-"));
      const database = openPortLeaseDatabase(join(root, "node.sqlite"));
      try {
        const samples = await Effect.runPromise(
          Effect.gen(function* () {
            const service = yield* makeTestService({
              database,
              probe: systemPortProbe,
              range: { end: 41_999, start: 41_000 },
            });
            return yield* Effect.forEach(
              Array.from({ length: CYCLES }, (_, index) => index),
              (index) => cycle(service, index),
            );
          }),
        );
        const p50 = percentile(samples, 0.5);
        const p95 = percentile(samples, 0.95);
        process.stdout.write(
          `${JSON.stringify({ budgetMs: P95_BUDGET_MILLISECONDS, cycles: CYCLES, p50Ms: p50, p95Ms: p95 })}\n`,
        );
        expect(samples).toHaveLength(CYCLES);
        expect(p95).toBeLessThanOrEqual(P95_BUDGET_MILLISECONDS);
      } finally {
        database.close();
        rmSync(root, { force: true, recursive: true });
      }
    },
  );
});
