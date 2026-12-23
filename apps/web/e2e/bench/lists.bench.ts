/**
 * The list benchmark: how the web app and the CLI load long lists, on a
 * fresh test Node seeded with 100 Projects, 500 Sessions, a 2,000-item chat
 * and about 1,000 inbox items (`seed.ts`). Each list opens in a fresh
 * headless Chromium context, at desktop and phone widths; the run records when its target row
 * first shows, when the main thread settles, the renderer's script and
 * layout time, the heap and the DOM, the frames of a fast scroll and every
 * Node operation the page sent. Then it times the same reads straight
 * through the SDK and through the built CLI. It writes
 * `.artifacts/benchmarks/web-lists.json`, which `pnpm metrics --suite lists`
 * reads, and fails when a value misses its budget (`budgets.ts`). Run it on
 * a quiet machine: `pnpm --filter @maiaos/web test:lists-benchmark`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { type Browser, expect, test } from "@playwright/test";

import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { inOrder } from "../seed/seed-steps.ts";
import { startSeeded, stopStack } from "../stack/stack.ts";

import { BUDGETS, overBudget } from "./budgets.ts";
import { cliRuns, nodeReads } from "./reads.ts";
import {
  type BenchStack,
  measureList,
  medianOf,
  SCENARIOS,
  VIEWPORTS,
} from "./scenarios.ts";
import { BENCH, seedBench } from "./seed.ts";

const EVIDENCE = fileURLToPath(
  new URL("../../../../.artifacts/benchmarks/web-lists.json", import.meta.url),
);

/** Page loads per list; the evidence keeps each list's median. */
const RUNS = Number(process.env.BENCH_RUNS ?? "3");

const startBench = async () =>
  startSeeded(seedBench, { codexDriver: CODEX_DRIVER_SOURCE });

/** Every run of one list, summed up as their medians. */
const measureRuns = async (
  browser: Browser,
  stack: BenchStack,
  scenario: (typeof SCENARIOS)[number],
) =>
  [
    scenario.name,
    medianOf(
      await inOrder(Array.from({ length: RUNS }), async () =>
        measureList(browser, stack, scenario),
      ),
    ),
  ] as const;

/** The web lists, then the SDK reads, then the CLI, with every value past its budget. */
const measureAll = async (browser: Browser, stack: BenchStack) => {
  const lists = Object.fromEntries(
    await inOrder(SCENARIOS, async (scenario) =>
      measureRuns(browser, stack, scenario),
    ),
  );
  const reads = await nodeReads(stack);
  const cli = await cliRuns(stack);
  return { cli, lists, overBudget: overBudget(lists, reads), reads };
};

const writeEvidence = (measured: Awaited<ReturnType<typeof measureAll>>) => {
  mkdirSync(dirname(EVIDENCE), { recursive: true });
  const evidence = {
    ...measured,
    budgets: BUDGETS,
    createdAt: new Date().toISOString(),
    loadAverage: loadavg(),
    runs: RUNS,
    schema: "maia.web-lists/v1",
    seed: BENCH,
    viewports: VIEWPORTS,
  };
  writeFileSync(EVIDENCE, `${JSON.stringify(evidence, undefined, 2)}\n`);
};

const held: { stack?: Awaited<ReturnType<typeof startBench>> } = {};

const HOUR_MS = 60 * 60_000;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(HOUR_MS);
  held.stack = await startBench();
});

test.afterAll(async () => {
  await stopStack(held.stack);
});

test("long lists load within their budgets", async ({ browser }) => {
  test.setTimeout(HOUR_MS);
  const { stack } = held;
  if (stack === undefined)
    throw new Error("The benchmark stack did not start.");
  const measured = await measureAll(browser, stack);
  writeEvidence(measured);
  expect(measured.overBudget, `budgets (evidence: ${EVIDENCE})`).toEqual([]);
});
