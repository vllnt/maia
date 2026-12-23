import { expect, type Locator, type Page, test } from "@playwright/test";

import { LONG_TURNS, replyTo } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import { nodeClientOf } from "../../stack/node.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  projectUrl,
  seededOf,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * Long lists hold still in every engine, WebKit too: a chat opens at its
 * newest message, a scripted scroll moves once, and rows the Node adds
 * above the viewport leave the rows in view where they were. The
 * `mobile-webkit` project runs this file in WebKit at an iPhone's size.
 */
test.skip(
  ({ viewport }) =>
    (viewport?.width ?? 0) >= 768 && (viewport?.width ?? 0) < 1100,
  "Scrolling does not change with the width; desktop and the phone run it.",
);

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/** Waits two frames in the page, so a scroll and the render after it land. */
const twoFrames = (scroller: Locator) =>
  scroller.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );

const openLongTranscript = async (page: Page) => {
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Web app thread" }),
  ).toBeVisible();
};

/** In the page: scrolls `element` by `by` and reports how far it moved three frames later. */
const stepBy = async (element: Element, by: number) => {
  const from = element.scrollTop;
  element.scrollBy(0, by);
  await new Promise((resolve) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
  return Math.round(element.scrollTop - from);
};

test.describe(
  "a long transcript opens at its end and scrolls as asked",
  { tag: "@flow:session-transcript" },
  () => {
    test("opens at the newest message with no Jump to latest", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openLongTranscript(page);
      const newest = conversation(page).getByText(
        replyTo(LONG_TURNS.at(-1) ?? ""),
      );
      await expect(newest).toBeInViewport();
      // It stays there once the list measures the rows past the first screen.
      await twoFrames(conversation(page));
      await expect(newest).toBeInViewport();
      await expect(
        page.getByRole("button", { name: "Jump to latest" }),
      ).toHaveCount(0);
      expectQuiet(watched);
    });

    test("one scripted scroll step moves the transcript once", async ({
      page,
    }) => {
      await openLongTranscript(page);
      const scroller = conversation(page);
      await expect(scroller.getByRole("article").first()).toBeVisible();
      await twoFrames(scroller);
      // Two steps toward the older messages, then one back.
      const moves = [
        await scroller.evaluate(stepBy, -120),
        await scroller.evaluate(stepBy, -120),
        await scroller.evaluate(stepBy, 120),
      ];
      expect(moves).toEqual([-120, -120, 120]);
    });
  },
);

/**
 * In the page: each pair of neighbouring rows of a windowed list that do
 * not touch, as "index: gap px": a row drawn at a stale height leaves a
 * gap or overlaps the next one.
 */
const misfitsOf = (scroller: Element) => {
  const pairs = [
    ...scroller.querySelectorAll<HTMLElement>("[data-index]"),
  ].flatMap((row) => {
    const next = row.nextElementSibling;
    return next instanceof HTMLElement &&
      Number(next.dataset.index) === Number(row.dataset.index) + 1
      ? [{ next, row }]
      : [];
  });
  if (pairs.length === 0) return ["no neighbouring rows"];
  return pairs.flatMap(({ next, row }) => {
    const gap = Math.round(
      next.getBoundingClientRect().top - row.getBoundingClientRect().bottom,
    );
    return Math.abs(gap) > 1
      ? [`${row.dataset.index ?? ""}: ${String(gap)}`]
      : [];
  });
};

/** A width on the other side of the phone breakpoint from `width`, where every row wraps anew. */
const otherSize = (width: number) =>
  width >= 768 ? { height: 844, width: 390 } : { height: 768, width: 1024 };

const homeRow = (page: Page) => page.locator("[data-home-row]");

/** The scroller around Home's list. */
const homeScroller = (page: Page) =>
  page.locator(".overflow-y-auto:has([data-home-list])");

/**
 * In the page: a Home row's place in its group, which grows as rows arrive
 * above it: the windowed row's index, else its place among its siblings.
 */
const rankOf = (row: Element) =>
  Number(
    row.closest("[data-index]")?.getAttribute("data-index") ??
      [...(row.parentElement?.children ?? [])].indexOf(row),
  );

/** In the page: scrolls Home to the middle and reads the first row wholly in view. */
const holdMiddle = async (element: Element) => {
  element.scrollTop = Math.round(
    (element.scrollHeight - element.clientHeight) / 2,
  );
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  const top = element.getBoundingClientRect().top;
  const row = [
    ...element.querySelectorAll<HTMLElement>("[data-home-row]"),
  ].find((candidate) => candidate.getBoundingClientRect().top >= top);
  return {
    id: row?.dataset.homeRow ?? "",
    top: row?.getBoundingClientRect().top ?? 0,
  };
};

/** In the page: a finger lands on `element` and drags it 40 px toward the top, then the row wholly in view and the offset. */
const dragDown = async (element: Element) => {
  element.dispatchEvent(new Event("touchstart", { bubbles: true }));
  element.scrollTop -= 40;
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  const top = element.getBoundingClientRect().top;
  const row = [
    ...element.querySelectorAll<HTMLElement>("[data-home-row]"),
  ].find((candidate) => candidate.getBoundingClientRect().top >= top);
  return {
    id: row?.dataset.homeRow ?? "",
    scrollTop: element.scrollTop,
    top: row?.getBoundingClientRect().top ?? 0,
  };
};

/**
 * In the page: scrolls Home to the middle and on until its top cuts a row
 * in half that has a row of its own list after it, marks that row
 * `data-cut` and reads where it sits.
 */
const cutRow = async (element: Element) => {
  element.scrollTop = Math.round(
    (element.scrollHeight - element.clientHeight) / 2,
  );
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  const top = element.getBoundingClientRect().top;
  const row = [...element.querySelectorAll<HTMLElement>("[data-index]")].find(
    (candidate) => {
      const next = candidate.nextElementSibling;
      return (
        candidate.getBoundingClientRect().top >= top &&
        next instanceof HTMLElement &&
        Number(next.dataset.index) === Number(candidate.dataset.index) + 1
      );
    },
  );
  if (row === undefined) return;
  const { height, top: rowTop } = row.getBoundingClientRect();
  element.scrollTop += Math.round(rowTop - top + height / 2);
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  row.dataset.cut = "";
  return row.getBoundingClientRect().top;
};

/** In the page: a row's height. */
const heightOf = (element: Element) => element.getBoundingClientRect().height;

/** Creates three Sessions in the Load Workspace, as another client would: the newest, so the top of the list. */
const addSessions = async (stamp: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const add = (index: number) =>
    client.createSession(
      {
        commandId: `command_web_anchor_${stamp}_${String(index)}`,
        expectedRevision: "0",
        title: `Arrived above ${stamp} ${String(index)}`,
        workspaceId: stack.seeded.workspaces.load,
      },
      { messageId: `request_web_anchor_${stamp}_${String(index)}` },
    );
  await add(1);
  await add(2);
  await add(3);
};

test.describe(
  "long lists keep their rows packed when the window changes width",
  { tag: ["@flow:workspace-home", "@flow:session-transcript"] },
  () => {
    test("Workspace Home and a long transcript draw each row at its new height", async ({
      page,
      viewport,
    }) => {
      // The browser reports a ResizeObserver loop on the window alone.
      await page.context().addInitScript(() => {
        addEventListener("error", ({ message }) => {
          console.error(message);
        });
      });
      const watchedHome = watchPage(page);
      await openIn(page, await inProject("load"));
      await expect(homeRow(page).first()).toBeVisible();
      await page.setViewportSize(otherSize(viewport?.width ?? 0));
      await expect
        .poll(() => homeScroller(page).evaluate(misfitsOf))
        .toEqual([]);
      expectQuiet(watchedHome);
      // WebKit rejects a page's open requests as it leaves it, so the
      // transcript opens in a page of its own, with its own guards.
      const transcript = await page.context().newPage();
      const watchedTranscript = watchPage(transcript);
      await openLongTranscript(transcript);
      await expect(
        conversation(transcript).getByRole("article").first(),
      ).toBeVisible();
      await transcript.setViewportSize(otherSize(viewport?.width ?? 0));
      await expect
        .poll(() => conversation(transcript).evaluate(misfitsOf))
        .toEqual([]);
      expectQuiet(watchedTranscript);
    });
  },
);

/**
 * iOS 26's WebKit has no scroll anchoring (`overflow-anchor`); Chromium and
 * Playwright's WebKit do. Each engine runs both ways: without its own, as
 * the iOS shell, and with it, where the list must not move the rows twice.
 */
const ENGINE_ANCHORING = [
  { name: "without the engine's own scroll anchoring", own: false },
  { name: "with the engine's own scroll anchoring", own: true },
] as const;

test.describe(
  "Workspace Home keeps its rows in place as Sessions arrive",
  { tag: "@flow:workspace-home" },
  () => {
    ENGINE_ANCHORING.forEach(({ name, own }) => {
      test(`rows added above the viewport leave the first row in view where it was, ${name}`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await openIn(page, await inProject("load"));
        await expect(homeRow(page).first()).toBeVisible();
        if (!own)
          await page.addStyleTag({
            content: "* { overflow-anchor: none !important; }",
          });
        const scroller = homeScroller(page);
        const held = await scroller.evaluate(holdMiddle);
        expect(held.id).not.toBe("");
        const row = page.locator(`[data-home-row="${held.id}"]`);
        const rank = await row.evaluate(rankOf);
        await addSessions(
          `${test.info().project.name}_${String(own)}_${String(Date.now())}`,
        );
        // The new rows land above it once the change stream delivers them.
        await expect.poll(() => row.evaluate(rankOf)).toBeGreaterThan(rank);
        await twoFrames(scroller);
        const top = await row.evaluate(
          (element) => element.getBoundingClientRect().top,
        );
        expect(Math.abs(top - held.top)).toBeLessThanOrEqual(1);
        expectQuiet(watched);
      });
    });

    test("a row the top cuts that grows at its bottom keeps its part in view in place", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("load"));
      await expect(homeRow(page).first()).toBeVisible();
      await page.addStyleTag({
        content: "* { overflow-anchor: none !important; }",
      });
      const scroller = homeScroller(page);
      const top = await scroller.evaluate(cutRow);
      expect(top).toBeDefined();
      const row = page.locator("[data-cut]");
      const height = await row.evaluate(heightOf);
      // A status line wraps: the row grows at its bottom.
      await row.evaluate((element) => {
        if (element instanceof HTMLElement)
          element.style.paddingBottom = "40px";
      });
      await expect
        .poll(() => row.evaluate(heightOf))
        .toBeGreaterThanOrEqual(height + 40);
      await twoFrames(scroller);
      const now = await row.evaluate(
        (element) => element.getBoundingClientRect().top,
      );
      expect(Math.abs(now - (top ?? 0))).toBeLessThanOrEqual(1);
      expectQuiet(watched);
    });

    test("a correction waits while a finger drags the list, then lands once the scroll settles", async ({
      page,
    }, { project }) => {
      // iOS ignores a scroll written under a dragging finger and stops the
      // momentum after one: the iPhone project runs as iOS.
      test.skip(project.name !== "mobile-webkit", "iOS defers corrections.");
      await openIn(page, await inProject("load"));
      await expect(homeRow(page).first()).toBeVisible();
      await page.addStyleTag({
        content: "* { overflow-anchor: none !important; }",
      });
      const scroller = homeScroller(page);
      await scroller.evaluate(holdMiddle);
      const held = await scroller.evaluate(dragDown);
      expect(held.id).not.toBe("");
      const row = page.locator(`[data-home-row="${held.id}"]`);
      const rank = await row.evaluate(rankOf);
      await addSessions(`drag_${String(Date.now())}`);
      await expect.poll(() => row.evaluate(rankOf)).toBeGreaterThan(rank);
      await twoFrames(scroller);
      // The finger is still down: nothing wrote the scroller's offset.
      expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
        held.scrollTop,
      );
      await scroller.evaluate((element) => {
        element.dispatchEvent(new Event("touchend", { bubbles: true }));
      });
      await expect
        .poll(async () =>
          Math.abs(
            (await row.evaluate(
              (element) => element.getBoundingClientRect().top,
            )) - held.top,
          ),
        )
        .toBeLessThanOrEqual(1);
    });
  },
);
