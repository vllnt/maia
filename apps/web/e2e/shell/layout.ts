import { expect, type Page } from "@playwright/test";

import { expectNoHorizontalOverflow } from "./shell.ts";

/**
 * The layout checks every page runs, on what a person sees in the window:
 * no element shows content past its own box, cut-off text keeps its full
 * value, and every open menu or dialog lies inside the window. Each scan
 * runs in the page, so it holds no reference outside itself.
 */

/** The frame's regions: the checks scan what they hold, and a dialog's own box. */
const REGIONS =
  ":is(header, main, aside, nav, section, [role=dialog], [role=alertdialog], [role=menu], [role=listbox]) *, [role=dialog], [role=alertdialog]";

/**
 * What may scroll sideways on purpose: a code block, a table and what they
 * hold. The UI package's code block scrolls in a region it labels
 * "<language> code", around its `pre`. A table cannot scroll itself, so its scroller passes too: the
 * element whose direct child is a table and whose `overflow-x` is `auto` or
 * `scroll` (`scanOverflow`). A box that holds a table without scrolling it,
 * and spills it, still fails; a scroller wider than its parent fails on the
 * parent.
 */
const SIDEWAYS_OK =
  "pre, pre *, [role=region][aria-label$=' code'], table, table *, [role=table], [role=table] *, [role=grid], [role=grid] *";

/** Overlays that must stay inside the window. */
const OVERLAYS =
  "[role=menu], [role=listbox], [role=dialog], [role=alertdialog], [role=tooltip]";

/**
 * Every visible element in the regions whose content runs past its box
 * and shows: it spills (`overflow-x: visible`) or scrolls sideways. A fixed
 * dialog has no offset parent, so visible means it lays out boxes. Text cut
 * off with an ellipsis, or clipped, passes here.
 */
const scanOverflow = ([regions, exempt]: readonly [string, string]) =>
  [...document.querySelectorAll(regions)].flatMap((element) => {
    if (
      !(element instanceof HTMLElement) ||
      element.getClientRects().length === 0
    )
      return [];
    const overflow = element.scrollWidth - element.clientWidth;
    if (overflow <= 1 || element.matches(exempt)) return [];
    const { overflowX, textOverflow } = getComputedStyle(element);
    if (textOverflow === "ellipsis" || ["clip", "hidden"].includes(overflowX))
      return [];
    const scrollsTable =
      ["auto", "scroll"].includes(overflowX) &&
      element.querySelector(":scope > table") !== null;
    if (scrollsTable) return [];
    const near = element.closest<HTMLElement>(
      "[data-testid], [aria-label], [role]",
    );
    const where =
      near?.dataset.testid ??
      near?.getAttribute("aria-label") ??
      near?.getAttribute("role") ??
      "";
    const how = overflowX === "visible" ? "spills" : "scrolls sideways";
    const text = (element.textContent ?? "").trim().slice(0, 60);
    return [
      `${element.tagName.toLowerCase()} in [${where.slice(0, 40)}] ${how} +${String(overflow)}px "${text}"`,
    ];
  });

/**
 * Every element that cuts its text off with an ellipsis and lacks the whole
 * text in its own or an ancestor's `title` or `aria-label`.
 */
const scanTruncation = () =>
  [...document.querySelectorAll("body *")].flatMap((element) => {
    if (!(element instanceof HTMLElement) || element.offsetParent === null)
      return [];
    if (getComputedStyle(element).textOverflow !== "ellipsis") return [];
    if (element.scrollWidth - element.clientWidth <= 1) return [];
    const text = (element.textContent ?? "").trim();
    const title = element.closest("[title]")?.getAttribute("title") ?? "";
    const label =
      element.closest("[aria-label]")?.getAttribute("aria-label") ?? "";
    return text === "" || title.includes(text) || label.includes(text)
      ? []
      : [text.slice(0, 80)];
  });

/** Every open overlay that reaches past the window, with its box. */
const scanOverlays = (selector: string) =>
  [...document.querySelectorAll(selector)].flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) return [];
    const inside =
      box.left >= -1 &&
      box.top >= -1 &&
      box.right <= window.innerWidth + 1 &&
      box.bottom <= window.innerHeight + 1;
    const name = `${element.getAttribute("role") ?? ""}[${element.getAttribute("aria-label") ?? ""}]`;
    const at = [box.left, box.top, box.width, box.height].map(Math.round);
    return inside ? [] : [`${name} at ${at.join(",")}`];
  });

/** No element in the frame's regions shows content past its own box. */
export const expectNoElementOverflow = async (page: Page) => {
  const offenders = await page.evaluate(scanOverflow, [
    REGIONS,
    SIDEWAYS_OK,
  ] as const);
  expect(offenders, "elements overflowing their box").toEqual([]);
};

/** Text cut off with an ellipsis keeps its whole value in a title or label. */
export const expectTruncationKeepsText = async (page: Page) => {
  const lost = await page.evaluate(scanTruncation);
  expect(lost, "cut-off text without its full value").toEqual([]);
};

/** Every open menu, listbox, dialog and tooltip lies inside the window. */
export const expectOverlaysInView = async (page: Page) => {
  const outside = await page.evaluate(scanOverlays, OVERLAYS);
  expect(outside, "overlays outside the window").toEqual([]);
};

/**
 * Waits for the page's finite animations to end, so a drawer or menu is
 * checked where it comes to rest, not while it slides in. The endless ones
 * (a running Session's ASCII motion) never end, so the wait skips them.
 */
export const settleAnimations = async (page: Page) => {
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().iterations !== Infinity,
      );
    await Promise.allSettled(finite.map(async ({ finished }) => finished));
  });
};

/** Every layout check: no page or element overflow, truncation keeps its text, overlays in view. */
export const expectLayoutHolds = async (page: Page) => {
  await settleAnimations(page);
  await expectNoHorizontalOverflow(page);
  await expectNoElementOverflow(page);
  await expectTruncationKeepsText(page);
  await expectOverlaysInView(page);
};
