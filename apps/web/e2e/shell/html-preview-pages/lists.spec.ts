import { expect, type Locator, type Request, test } from "@playwright/test";

import {
  GOAL_TITLE_LENGTH,
  LOAD_COUNT,
  loadName,
  LONG_TITLE,
  longName,
  UI_PAGE_SIZE,
} from "../../flows/fixture.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  openRail,
  projectUrl,
  rightPanel,
  showPanel,
  sidebar,
  watchPage,
} from "../layout/shell.ts";

/**
 * The Load Project holds 105 numbered Sessions, Agents, Routines and goals
 * plus one of each under the longest name, more than the 100 rows one page
 * of each list holds. Every list shows each record once: no row missing past
 * the first page and no row twice.
 */
test.skip(
  ({ viewport }) =>
    (viewport?.width ?? 0) >= 768 && (viewport?.width ?? 0) < 1100,
  "The rows do not change with the width; the tablet band runs the layout checks of `overflow.spec.ts`.",
);

/** The names the seed gave one kind of the Load Project's records. */
const loadNames = (kind: string, long = longName(kind)) => [
  ...Array.from({ length: LOAD_COUNT }, (_, index) => loadName(kind, index)),
  long,
];

/** What `texts` lacks of `names`, and the names it holds more than once. */
const tally = (texts: readonly string[], names: readonly string[]) => {
  const countOf = (name: string) =>
    texts.filter((text) => text.includes(name)).length;
  return {
    missing: names.filter((name) => countOf(name) === 0),
    twice: names.filter((name) => countOf(name) > 1),
  };
};

/** Whether `request` asks the Node for `method` on the Session `sessionId`. */
const asksAbout = (request: Request, method: string, sessionId: string) => {
  const body = request.postData() ?? "";
  return (
    request.url().endsWith("/panel/api/operations") &&
    body.includes(`"${method}"`) &&
    body.includes(`"${sessionId}"`)
  );
};

/** The text of every link `scope` holds, as a person reads it. */
const linkTexts = (scope: Locator) =>
  scope
    .getByRole("link")
    .evaluateAll((links) =>
      links.map(
        (link) =>
          `${link.textContent ?? ""} ${link.getAttribute("title") ?? ""}`,
      ),
    );

/**
 * In the page: the text of every link of the windowed lists under `root`,
 * which render the rows near their viewport. It scrolls their scroller from
 * the top to the end, half a screen at a time, and keeps each link once by
 * its address; a link twice on one screen counts twice. The scroller is the
 * one inside `root` when the rows scroll there (the Tasks page holds every
 * lane in one), else the one around `root`.
 */
const readWindowed = async (root: Element) => {
  const scrollerOf = (element: Element | null): Element | undefined => {
    if (element === null) return undefined;
    return /auto|scroll/u.test(getComputedStyle(element).overflowY)
      ? element
      : scrollerOf(element.parentElement);
  };
  const row = root.querySelector("[data-index]");
  const rowsScroller = row === null ? undefined : scrollerOf(row.parentElement);
  const scroller =
    rowsScroller !== undefined && root.contains(rowsScroller)
      ? rowsScroller
      : (scrollerOf(root.parentElement) ?? root);
  const seen = new Map<string, string>();
  const twice: string[] = [];
  const read = () => {
    const hrefs = new Set<string>();
    root.querySelectorAll("a").forEach((link) => {
      const href = link.getAttribute("href") ?? "";
      const text = `${link.textContent ?? ""} ${link.getAttribute("title") ?? ""}`;
      if (hrefs.has(href)) twice.push(text);
      hrefs.add(href);
      seen.set(href, text);
    });
  };
  const step = async (): Promise<void> => {
    await new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
    read();
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1)
      return;
    scroller.scrollTop += scroller.clientHeight / 2;
    return step();
  };
  scroller.scrollTop = 0;
  await step();
  return [...seen.values(), ...twice];
};

/** The sum of the counts the lane headings in `scope` name, such as "Todo, 12". */
const laneTotal = async (scope: Locator) => {
  const labels = await scope
    .getByRole("heading", { level: 2 })
    .evaluateAll((headings) =>
      headings.map((heading) => heading.getAttribute("aria-label") ?? ""),
    );
  return labels.reduce(
    (sum, label) => sum + Number(label.split(", ").at(-1)),
    0,
  );
};

const expectEachOnce = async (
  scope: Locator,
  names: readonly string[],
  windowed = false,
) => {
  // A row that holds a number padded to three digits never contains another.
  const texts = windowed
    ? await scope.evaluate(readWindowed)
    : await linkTexts(scope);
  const { missing, twice } = tally(texts, names);
  expect(
    {
      missing: missing.slice(0, 10),
      shown: names.length - missing.length,
      twice,
    },
    `every one of ${String(names.length)} rows once (the shell reads ${String(UI_PAGE_SIZE)} at a time)`,
  ).toEqual({ missing: [], shown: names.length, twice: [] });
};

test.describe(
  "lists past one page on the Load Project",
  { tag: "@flow:lists-paging" },
  () => {
    test("the Sessions panel lists every Session once", async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("load"));
      await showPanel(page);
      // The Home lists the Sessions alone while it reads its page, then mounts them anew in the page's block; the walk reads that one.
      const sessions = rightPanel(page)
        .getByRole("article")
        .getByRole("region", { name: "Sessions" });
      await expect(sessions.getByRole("link").first()).toBeVisible();
      await expectEachOnce(sessions, loadNames("Session", LONG_TITLE), true);
      expectQuiet(watched);
    });

    test("Agents lists every Agent once", async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("load", "/agents"));
      const list = page.getByRole("list", { name: "Agents" });
      await expect(list.getByRole("link").first()).toBeVisible();
      await expectEachOnce(list, loadNames("Agent"));
      expectQuiet(watched);
    });

    test("Routines lists every Routine once across Active and Paused", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("load", "/routines"));
      const state = page.getByRole("radiogroup", { name: "State" });
      const main = page.getByRole("main");
      await state.getByRole("radio", { name: /^Active/u }).click();
      const active = await linkTexts(main);
      await state.getByRole("radio", { name: /^Paused/u }).click();
      await expect(main.getByRole("link").first()).toBeVisible();
      const paused = await linkTexts(main);
      const { missing, twice } = tally(
        [...active, ...paused],
        loadNames("Routine"),
      );
      expect({ missing: missing.slice(0, 10), twice }).toEqual({
        missing: [],
        twice: [],
      });
      expectQuiet(watched);
    });

    test("Tasks counts and lists every task once", async ({ page }) => {
      const watched = watchPage(page);
      // The board titles a goal with the first 120 characters of its text, so the long one shows cut there.
      const names = loadNames(
        "Goal",
        longName("Goal").slice(0, GOAL_TITLE_LENGTH),
      );
      await openIn(page, await inProject("load", "/tasks"));
      await expect(
        page.getByRole("heading", { level: 1 }),
      ).toHaveAccessibleName(`Tasks, ${String(names.length)}`);
      const main = page.getByRole("main");
      // Each lane windows its rows: the lane counts add up to the page's, and walking the page shows each task once.
      expect(
        await laneTotal(main),
        "the lane counts add up to the page's",
      ).toBe(names.length);
      await expectEachOnce(main, names, true);
      expectQuiet(watched);
    });

    test("a Session past the first page opens by its own link", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("load"));
      await showPanel(page);
      const link = rightPanel(page)
        .getByRole("region", { name: "Sessions" })
        .getByRole("link")
        .filter({ hasText: LONG_TITLE.slice(0, 40) })
        .first();
      const href = await link.getAttribute("href");
      expect(href, "the Session's row links to it").not.toBeNull();
      // The row links by path; the address resolves against the page's.
      const address = new URL(href ?? "", page.url());
      const sessionId = address.pathname.split("/").at(-1) ?? "";
      // An id that names no Session would let the check below pass by matching nothing.
      expect(sessionId, "the row's link ends with its Session id").toMatch(
        /^session_[\da-f]{32}$/u,
      );
      // The Load Project's Sessions are records with no executor, so the chat reads no command list for one.
      const listed: string[] = [];
      page.on("request", (request) => {
        if (asksAbout(request, "session.command.list", sessionId))
          listed.push(sessionId);
      });
      // The chat reads the Session as it opens; a command list read would leave within a moment of it.
      const opened = page.waitForResponse((response) =>
        asksAbout(response.request(), "session.show", sessionId),
      );
      await page.goto(address.toString());
      await expect(page.getByText(/^Nothing here/u)).toHaveCount(0);
      await expect(
        page.getByRole("main").getByText(LONG_TITLE.slice(0, 40)).first(),
      ).toBeVisible();
      await opened;
      await page
        .waitForRequest(
          (request) => asksAbout(request, "session.command.list", sessionId),
          { timeout: 1000 },
        )
        .catch(() => false);
      expect(
        listed,
        "command lists read for a Session without an executor",
      ).toEqual([]);
      expectQuiet(watched);
    });

    test("the sidebar counts every Agent and Routine, not the first page", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("load"));
      await openRail(page);
      const rail = sidebar(page);
      const total = String(LOAD_COUNT + 1);
      await expect(rail.getByRole("link", { name: /^Agents/u })).toContainText(
        total,
      );
      await expect(
        rail.getByRole("link", { name: /^Routines/u }),
      ).toContainText(total);
    });
  },
);
