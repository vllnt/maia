import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../seed.ts";

import { openIn, projectUrl, seededOf, urlOf } from "./shell.ts";

/**
 * Latency budgets on the seeded Node: how fast the Node answers the page's
 * reads, how soon the first data shows, and that a normal page session never
 * meets a 429. The spec times each read from the request leaving the page
 * to its response's end, as the browser's resource timing reports them.
 */

/** The p95 of read times the page may see: 50 ms on loopback, 150 ms over a private network (`E2E_REMOTE=1`). */
const READ_P95_MS = process.env.E2E_REMOTE === "1" ? 150 : 50;

/** How soon after the address opens the page shows the Node's own data. */
const FIRST_DATA_MS = 2000;

/** How long a page stays open while the spec watches its reads. */
const SESSION_MS = 30_000;

type Read = {
  readonly method: string;
  readonly ms: number;
  readonly status: number;
};

/** Every Node operation the page sends, with its time and its status. */
const watchReads = (page: Page) => {
  const reads: Read[] = [];
  page.on("requestfinished", (request) => {
    if (!request.url().endsWith("/panel/api/operations")) return;
    const body: unknown = request.postDataJSON();
    const payload: unknown =
      typeof body === "object" && body !== null && "payload" in body
        ? body.payload
        : undefined;
    const method =
      typeof payload === "object" && payload !== null && "method" in payload
        ? String(payload.method)
        : "unknown";
    const timing = request.timing();
    void request.response().then((response) => {
      reads.push({
        method,
        ms: timing.responseEnd - timing.requestStart,
        status: response?.status() ?? 0,
      });
    });
  });
  return reads;
};

const p95 = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
};

/** Opens `url`, times the first data, keeps the page open, and checks the budgets. */
const expectWithinBudgets = async (
  page: Page,
  url: string,
  firstData: (page: Page) => ReturnType<Page["locator"]>,
) => {
  const reads = watchReads(page);
  await openIn(page, url);
  await expect(firstData(page)).toBeVisible({ timeout: FIRST_DATA_MS });
  // From the address opening (the document's own clock), not from the sign-in before it.
  const shown = await page.evaluate(() => performance.now());
  expect(shown, "first data (ms)").toBeLessThanOrEqual(FIRST_DATA_MS);
  await page.waitForTimeout(SESSION_MS);
  const answered = reads.filter(({ status }) => status !== 0);
  expect(answered.length, "reads").toBeGreaterThan(0);
  expect(
    answered.filter(({ status }) => status === 429).map(({ method }) => method),
    "reads the Node turned away as busy",
  ).toEqual([]);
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
    test.setTimeout(SESSION_MS + 60_000);

    test("Workspace home answers fast, shows data within 2 s and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(page, await urlOf(), namedFromTheNode);
    });

    test("a Session answers fast, shows its transcript within 2 s and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(
        page,
        // A Session the stand-in ran a turn in, so it has a transcript to show.
        await projectUrl("web", `/s/${idOf(await seededOf(), "review")}`),
        (opened) => opened.getByRole("log", { name: "Conversation" }),
      );
    });

    test("the Load Project with over 100 Sessions answers fast and meets no 429", async ({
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
