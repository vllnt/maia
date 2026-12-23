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

/**
 * How far the page's clock runs before the spec waits for the reads in flight
 * to answer: shorter than the SDK's shortest request deadline (5 s,
 * `requestDeadlineMs`), so no read's deadline passes on the page's clock
 * while its answer is still on the way. One 30 s jump ran in under a second
 * of real time: the page dropped the reads in flight at their deadlines and
 * read them again, and the count followed the runner's speed (103 and 104 on
 * 23 Dec CI runs).
 */
const STEP_MS = 1000;

/** The time on the page's clock. */
const pageNow = (page: Page) => page.evaluate(() => Date.now());

/**
 * Runs the page's clock until `until`, one `STEP_MS` at a time, and lets
 * every read in flight answer between two steps. The page's clock also runs
 * while the spec waits, so the spec reads it rather than counting its steps.
 */
const stayOpen = async (
  page: Page,
  count: { readonly inFlight: number },
  until: number,
): Promise<void> => {
  const left = until - (await pageNow(page));
  if (left <= 0) return;
  await page.clock.runFor(Math.min(STEP_MS, left));
  await expect.poll(() => count.inFlight, "reads in flight").toBe(0);
  await stayOpen(page, count, until);
};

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

/** The sockets that carry the Node's changes and a Session's items to the page. */
const OBSERVATIONS = "/panel/api/observations";

/**
 * Every Node operation the page sends: the count started, the count in
 * flight, and each answer with its time and status; and each change socket
 * the page opens, with whether a frame came on it yet.
 */
const watchReads = (page: Page) => {
  const reads: Read[] = [];
  const count = { inFlight: 0, started: 0 };
  const sockets: { delivered: boolean }[] = [];
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== OBSERVATIONS) return;
    const watched = { delivered: false };
    sockets.push(watched);
    socket.on("framereceived", () => {
      watched.delivered = true;
    });
  });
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
  return { count, reads, sockets };
};

const p95 = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
};

/** What a page shows once it opened: its first data, and its count of change streams (the Node's, and a Session's own). */
type Shown = {
  readonly firstData: (page: Page) => ReturnType<Page["locator"]>;
  readonly streams: number;
};

/** Opens `url`, waits until it shows `shown`, runs the page's clock for `SESSION_MS`, and checks what the page asked. */
const expectWithinBudgets = async (
  page: Page,
  url: string,
  { firstData, streams }: Shown,
) => {
  const { count, reads, sockets } = watchReads(page);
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
  // A page that stays open has its change streams up and its first reads
  // answered. Until a stream's first frame the page reads on its fallback
  // clock, so the count starts once each one delivers.
  await expect
    .poll(
      () =>
        count.inFlight === 0 &&
        sockets.length >= streams &&
        sockets.every(({ delivered }) => delivered),
      { message: "change streams up and reads answered", timeout: 15_000 },
    )
    .toBe(true);
  const before = count.started;
  await stayOpen(page, count, (await pageNow(page)) + SESSION_MS);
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
      await expectWithinBudgets(page, await urlOf(), {
        firstData: namedFromTheNode,
        streams: 1,
      });
    });

    test("a Session asks a bounded number of reads and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(
        page,
        // A Session the stand-in ran a turn in, so it has a transcript to show.
        await projectUrl("web", `/s/${idOf(await seededOf(), "review")}`),
        {
          firstData: (opened) =>
            opened.getByRole("log", { name: "Conversation" }),
          streams: 2,
        },
      );
    });

    test("the Load Project with over 100 Sessions asks a bounded number of reads and meets no 429", async ({
      page,
    }) => {
      await expectWithinBudgets(page, await projectUrl("load"), {
        firstData: namedFromTheNode,
        streams: 1,
      });
    });
  },
);
