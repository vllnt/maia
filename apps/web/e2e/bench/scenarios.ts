/**
 * TEST INFRASTRUCTURE. The lists the benchmark opens in the web app, and one
 * measured page load of a list: a fresh, signed-in Chromium context, the
 * probe and the operation recorder installed before the list's address
 * opens, then the numbers once its target row shows and the main thread
 * settles, and a fast scroll last.
 */
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { appUrl, freshCode, signInUrl, type Stack } from "../stack.ts";

import {
  domOf,
  frameRate,
  interactiveAt,
  median,
  metricsOf,
  type Operation,
  probeOn,
  quantile,
  recordOperations,
  scrollFrames,
  seenOn,
  since,
  stampsOf,
} from "./measure.ts";
import { BENCH, type BenchSeeded } from "./seed.ts";

/** A test stack with the benchmark's seed. */
export type BenchStack = Omit<Stack, "seeded"> & {
  readonly seeded: BenchSeeded;
};

/** The widths the benchmark opens each list at: a desktop window and a phone. */
export const VIEWPORTS = {
  desktop: { height: 900, width: 1440 },
  phone: { height: 844, width: 390 },
} as const;

type Width = keyof typeof VIEWPORTS;

/** One list a person opens: where, at which width, the rows that make it, the read that feeds it and its scroll. */
export type Scenario = {
  /** The Node operations whose answer the target row waits on. */
  readonly feeds: readonly string[];
  readonly name: string;
  readonly path: (seeded: BenchSeeded) => string;
  /** The button a person presses to show the list where the width hides it, pressed once it shows. */
  readonly reveal?: string;
  /** Every row of the list. */
  readonly row: string;
  readonly scroll: "down" | "up";
  /** Text of the target row, among the last rows the selector finds. */
  readonly target: string;
  readonly width: Width;
};

const projectPath = (seeded: BenchSeeded) =>
  `/w/${seeded.homes[seeded.first] ?? ""}/p/${seeded.first}`;

const CHAT_ROW = '[role="log"][aria-label="Conversation"] article';

/** The long chat: its newest message is the stand-in's reply to the turn that filled it. */
const chat = (width: Width): Scenario => ({
  feeds: ["session.history.read"],
  name: `chat ${width}`,
  path: (seeded) => `${projectPath(seeded)}/s/${seeded.chat}`,
  row: CHAT_ROW,
  scroll: "up",
  target: `Heard: Fill: ${String(BENCH.chatItems)}`,
  width,
});

/** The Project's Session list: the right panel, which a phone opens from its button. */
const sessions = (width: Width): Scenario => ({
  feeds: ["session.list"],
  name: `sessions ${width}`,
  path: projectPath,
  ...(width === "phone" ? { reveal: "Show the panel" } : {}),
  row: 'section[aria-label="Sessions"] a',
  scroll: "down",
  target: "Bench",
  width,
});

/** The lists, in the order they run: the chat last, as its reads alone reach Codex. */
export const SCENARIOS: readonly Scenario[] = [
  sessions("desktop"),
  sessions("phone"),
  {
    feeds: ["project.list", "container.index.list"],
    name: "projects desktop",
    path: projectPath,
    row: '[role="tree"] [role="treeitem"]',
    scroll: "down",
    target: "Bench",
    width: "desktop",
  },
  chat("desktop"),
  chat("phone"),
];

const TARGET_TIMEOUT_MS = 60_000;
const SETTLE_TIMEOUT_MS = 60_000;
const SCROLL_MS = 2000;

/** The page's Node operations of a load, by method: count, bytes and latency at the page. */
const byMethod = (operations: readonly Operation[]) =>
  Object.fromEntries(
    [...new Set(operations.map(({ method }) => method))]
      .toSorted()
      .map((method) => {
        const mine = operations.filter((each) => each.method === method);
        const times = mine.map(({ end, start }) => end - start);
        return [
          method,
          {
            bytes: mine.reduce((sum, { bytes }) => sum + bytes, 0),
            count: mine.length,
            p50Ms: median(times),
            p95Ms: quantile(times, 0.95),
          },
        ];
      }),
  );

const signedIn = async (browser: Browser, stack: BenchStack, width: Width) => {
  const context = await browser.newContext({
    colorScheme: "light",
    ignoreHTTPSErrors: true,
    viewport: VIEWPORTS[width],
  });
  const page = await context.newPage();
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
  return { context, page };
};

/** What a load came to: the target showed, or the page said it could not load the list. */
const outcomeOf = async (page: Page) => {
  if (await seenOn(page)) return "seen";
  const alert = page.getByRole("alert").filter({ hasText: /couldn.t load/iu });
  return (await alert.count()) > 0
    ? `failed: ${(await alert.first().textContent()) ?? ""}`
    : undefined;
};

/** What a load came to; a target that never shows and no alert either fail the load, not the benchmark. */
const waitForOutcome = async (page: Page) => {
  const found = { outcome: "" };
  await expect
    .poll(
      async () => {
        found.outcome = (await outcomeOf(page)) ?? "";
        return found.outcome;
      },
      { intervals: [50], timeout: TARGET_TIMEOUT_MS },
    )
    .not.toBe("")
    .catch(() => {
      found.outcome = `failed: no target row within ${String(TARGET_TIMEOUT_MS / 1000)} s`;
    });
  return found.outcome;
};

/** Waits until the main thread has had a second free of long tasks since the target showed. */
const settle = async (page: Page) => {
  await expect
    .poll(
      async () => {
        const { longTasks, now, seen } = await stampsOf(page);
        return interactiveAt(longTasks, seen ?? 0, now) !== undefined;
      },
      { intervals: [250], timeout: SETTLE_TIMEOUT_MS },
    )
    .toBe(true);
  return stampsOf(page);
};

type Opened = {
  readonly before: Readonly<Record<string, number>>;
  readonly cdp: Awaited<ReturnType<BrowserContext["newCDPSession"]>>;
  readonly outcome: string;
  readonly recorder: ReturnType<typeof recordOperations>;
};

/** Opens the list's address with the probe, the recorder and the renderer's counters running. */
const open = async (
  page: Page,
  stack: BenchStack,
  scenario: Scenario,
): Promise<Opened> => {
  await probeOn(page, { selector: scenario.row, text: scenario.target });
  const recorder = recordOperations(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const before = await metricsOf(cdp);
  await page.goto(appUrl(stack, scenario.path(stack.seeded)), {
    waitUntil: "commit",
  });
  if (scenario.reveal !== undefined)
    await page.getByRole("button", { name: scenario.reveal }).click();
  return { before, cdp, outcome: await waitForOutcome(page), recorder };
};

/** The renderer's work and memory since `before`, in ms and bytes, the heap after a collection. */
const rendererOf = async ({ before, cdp }: Opened) => {
  const after = await metricsOf(cdp);
  const spent = (name: string) =>
    ((after[name] ?? 0) - (before[name] ?? 0)) * 1000;
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = await metricsOf(cdp);
  return {
    heapBytes: heap.JSHeapUsedSize ?? 0,
    layoutMs: spent("LayoutDuration") + spent("RecalcStyleDuration"),
    scriptMs: spent("ScriptDuration"),
  };
};

/** The timings of a load that showed its target: first row, after the feeding read, interactive. */
const timingsOf = async (page: Page, opened: Opened, scenario: Scenario) => {
  const stamps = await settle(page);
  const seen = stamps.seen ?? 0;
  const interactive = interactiveAt(stamps.longTasks, seen, stamps.now) ?? 0;
  const recorded = await since(opened.recorder, stamps.timeOrigin);
  const load = recorded.filter(({ start }) => start <= interactive);
  const fed = load
    .filter(({ end, method }) => scenario.feeds.includes(method) && end <= seen)
    .map(({ end }) => end);
  return {
    afterReadMs: fed.length === 0 ? undefined : seen - Math.max(...fed),
    firstRowMs: seen,
    interactiveMs: interactive,
    load,
    longTaskMs: stamps.longTasks
      .filter(([start]) => start <= interactive)
      .reduce((sum, [, duration]) => sum + duration, 0),
  };
};

/** Everything one load of a list that showed its target measured. */
const measured = async (page: Page, opened: Opened, scenario: Scenario) => {
  const { load, ...timings } = await timingsOf(page, opened, scenario);
  const renderer = await rendererOf(opened);
  const dom = await domOf(page, scenario.row);
  const { frames, range } = await scrollFrames(page, {
    direction: scenario.scroll,
    durationMs: SCROLL_MS,
    row: scenario.row,
  });
  return {
    ...timings,
    ...renderer,
    ...dom,
    operations: byMethod(load),
    readBytes: load.reduce((sum, { bytes }) => sum + bytes, 0),
    reads: load.length,
    scroll: { range, ...frameRate(frames) },
  };
};

export type ListRun =
  | (Awaited<ReturnType<typeof measured>> & { readonly failed?: undefined })
  | {
      readonly failed: string;
      readonly operations: ReturnType<typeof byMethod>;
    };

/** One fresh page load of one list, measured; a list the page could not load comes back as `failed`. */
export const measureList = async (
  browser: Browser,
  stack: BenchStack,
  scenario: Scenario,
): Promise<ListRun> => {
  const { context, page } = await signedIn(browser, stack, scenario.width);
  try {
    const opened = await open(page, stack, scenario);
    if (opened.outcome !== "seen") {
      await page.screenshot({
        path: test.info().outputPath(`${scenario.name}.png`),
      });
      const { timeOrigin } = await stampsOf(page);
      const load = await since(opened.recorder, timeOrigin);
      return { failed: opened.outcome, operations: byMethod(load) };
    }
    return await measured(page, opened, scenario);
  } finally {
    await context.close();
  }
};

type Measured = Exclude<ListRun, { readonly failed: string }>;

/** The median of `read` over the runs that have it. */
const medianWhere = (
  runs: readonly Measured[],
  read: (run: Measured) => number | undefined,
) => {
  const values = runs.flatMap((run) => {
    const value = read(run);
    return value === undefined ? [] : [value];
  });
  return values.length === 0 ? undefined : median(values);
};

/** Each timing's median over the runs. */
const timingMedians = (runs: readonly Measured[]) => {
  const of = (read: (run: Measured) => number | undefined) =>
    medianWhere(runs, read);
  return {
    afterReadMs: of(({ afterReadMs }) => afterReadMs),
    firstRowMs: of(({ firstRowMs }) => firstRowMs),
    interactiveMs: of(({ interactiveMs }) => interactiveMs),
    layoutMs: of(({ layoutMs }) => layoutMs),
    longTaskMs: of(({ longTaskMs }) => longTaskMs),
    scriptMs: of(({ scriptMs }) => scriptMs),
  };
};

/** Each size's and the scroll's medians over the runs. */
const sizeMedians = (runs: readonly Measured[]) => {
  const of = (read: (run: Measured) => number | undefined) =>
    medianWhere(runs, read);
  return {
    elements: of(({ elements }) => elements),
    heapBytes: of(({ heapBytes }) => heapBytes),
    readBytes: of(({ readBytes }) => readBytes),
    reads: of(({ reads }) => reads),
    rows: of(({ rows }) => rows),
    scroll: {
      dropped: of(({ scroll }) => scroll.dropped),
      fps: of(({ scroll }) => scroll.fps),
      longestMs: of(({ scroll }) => scroll.longestMs),
      range: of(({ scroll }) => scroll.range),
    },
    visibleRows: of(({ visibleRows }) => visibleRows),
  };
};

/** One list's summary: each number's median over the runs, or the failure of a run that failed. */
export type ListSummary =
  | Extract<ListRun, { readonly failed: string }>
  | (ReturnType<typeof timingMedians> &
      ReturnType<typeof sizeMedians> & {
        readonly failed?: undefined;
        readonly operations?: Measured["operations"];
        readonly runs: number;
      });

/** Each number's median over the runs; a list that failed in any run reports that run's failure. */
export const medianOf = (runs: readonly ListRun[]): ListSummary => {
  const failed = runs.find(
    (run): run is Extract<ListRun, { readonly failed: string }> =>
      run.failed !== undefined,
  );
  if (failed !== undefined) return failed;
  const ok = runs.filter((run): run is Measured => run.failed === undefined);
  return {
    ...timingMedians(ok),
    ...sizeMedians(ok),
    ...(ok[0] === undefined ? {} : { operations: ok[0].operations }),
    runs: ok.length,
  };
};
