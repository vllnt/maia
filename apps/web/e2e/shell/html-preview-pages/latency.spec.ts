import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../../seed/seed.ts";
import {
  openIn,
  projectUrl,
  seededOf,
  signIn,
  urlOf,
} from "../layout/shell.ts";

/**
 * Load on the seeded Node: the count of reads a page that stays open asks of
 * the Node, and that it never meets a 429. The page's own clock runs the time
 * the page stays open (`page.clock`), so the spec counts reads, not wall time.
 * The timing budgets (the first data within 2 s, the reads' p95) hold on a
 * quiet host alone, so they run under `E2E_TIMING=1`
 * (`pnpm --filter @maiaos/web test:e2e:timing`).
 */

/** Whether the run checks wall-clock budgets: a quiet host's run alone sets it. */
const TIMED = process.env.E2E_TIMING === "1";

/** The p95 of read times the page may see: 50 ms on loopback, 150 ms over a private network (`E2E_REMOTE=1`). */
const READ_P95_MS = process.env.E2E_REMOTE === "1" ? 150 : 50;

/** How soon after the address opens the page shows the Node's own data. */
const FIRST_DATA_MS = 2000;

/** How long a page stays open while the spec counts its reads, on the page's clock. */
const SESSION_MS = 30_000;

/**
 * The reads a page may start while it stays open for `SESSION_MS`. Its polls
 * start 29 to 60 in that time (29 Nov, desktop and phone widths); a read that
 * loops or a retry with no backoff starts hundreds. 100 sits between them:
 * it catches a flood, not a new poll.
 */
const MAX_READS = 100;

type Read = {
  readonly method: string;
  readonly ms: number;
  readonly status: number;
};

const OPERATIONS = "/panel/api/operations";

const methodOf = (body: unknown) => {
  const payload: unknown =
    typeof body === "object" && body !== null && "payload" in body
      ? body.payload
      : undefined;
  return typeof payload === "object" && payload !== null && "method" in payload
    ? String(payload.method)
    : "unknown";
};

/** Every Node operation the page sends: the count started, the count in flight, and each answer with its time and status. */
const watchReads = (page: Page) => {
  const reads: Read[] = [];
  const count = { inFlight: 0, started: 0 };
  page.on("request", (request) => {
    if (!request.url().endsWith(OPERATIONS)) return;
    count.started += 1;
    count.inFlight += 1;
  });
  page.on("requestfailed", (request) => {
    if (request.url().endsWith(OPERATIONS)) count.inFlight -= 1;
  });
  page.on("requestfinished", (request) => {
    if (!request.url().endsWith(OPERATIONS)) return;
    const method = methodOf(request.postDataJSON());
    const timing = request.timing();
    void request.response().then((response) => {
      reads.push({
        method,
        ms: timing.responseEnd - timing.requestStart,
        status: response?.status() ?? 0,
      });
      count.inFlight -= 1;
    });
  });
  return { count, reads };
};

const p95 = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
};

/** Opens `url`, waits for the first data, runs the page's clock for `SESSION_MS`, and checks what the page asked. */
const expectWithinBudgets = async (
  page: Page,
  url: string,
  firstData: (page: Page) => ReturnType<Page["locator"]>,
) => {
  const { count, reads } = watchReads(page);
  // The installed clock's `performance.now()` counts from its install, not
  // from the document, so it goes in after the sign-in, right before the page.
  await signIn(page);
  await page.clock.install();
  await openIn(page, url, { signedIn: false });
  await expect(firstData(page)).toBeVisible(
    TIMED ? { timeout: FIRST_DATA_MS } : {},
  );
  if (TIMED) {
    // From the clock's install, right before the address opens.
    const shown = await page.evaluate(() => performance.now());
    expect(shown, "first data (ms)").toBeLessThanOrEqual(FIRST_DATA_MS);
  }
  const before = count.started;
  await page.clock.runFor(SESSION_MS);
  await expect.poll(() => count.inFlight, "reads in flight").toBe(0);
  const started = count.started - before;
  test.info().annotations.push({
    description: String(started),
    type: "reads while open",
  });
  expect(started, "reads while open").toBeLessThanOrEqual(MAX_READS);
  const answered = reads.filter(({ status }) => status !== 0);
  expect(answered.length, "reads").toBeGreaterThan(0);
  expect(
    answered.filter(({ status }) => status === 429).map(({ method }) => method),
    "reads the Node turned away as busy",
  ).toEqual([]);
  if (TIMED)
    expect(
      p95(answered.map(({ ms }) => ms)),
      "read p95 (ms)",
    ).toBeLessThanOrEqual(READ_P95_MS);
};

/**
 * The centre's region, named for the Workspace or Project the Node returned:
 * every width shows it (a phone keeps the sidebar's navigation in a drawer).
 */
const namedFromTheNode = (page: Page) =>
  page.getByRole("main").getByRole("region").first();

test.describe(
  "latency budgets on the seeded Node",
  { tag: "@flow:latency" },
  () => {
    test.setTimeout(60_000);

    test("Workspace home asks a bounded number of reads and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(page, await urlOf(), namedFromTheNode);
    });

    test("a Session asks a bounded number of reads and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(
        page,
        // A Session the stand-in ran a turn in, so it has a transcript to show.
        await projectUrl("web", `/s/${idOf(await seededOf(), "review")}`),
        (opened) => opened.getByRole("log", { name: "Conversation" }),
      );
    });

    test("the Load Project with over 100 Sessions asks a bounded number of reads and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(
        page,
        await projectUrl("load"),
        namedFromTheNode,
      );
    });
  },
);
