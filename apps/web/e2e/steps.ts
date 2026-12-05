/**
 * TEST INFRASTRUCTURE. Counts what a person does to reach a goal in the
 * page: each click or tap, each key press and each text entry is one step,
 * and the pointer's travel is the distance in CSS pixels between the
 * centres of the targets it reaches, in order. A spec drives the page
 * through the counter, so the count is the exact path the test takes, and
 * asserts the count with the goal's outcome.
 */
import type { Locator, Page } from "@playwright/test";

/** What one path to a goal cost. `steps` is `clicks + keys + entries`. */
export type Effort = {
  readonly clicks: number;
  /** Text typed into a field, one step whatever its length. */
  readonly entries: number;
  readonly keys: number;
  readonly steps: number;
  /** Pointer travel between successive targets, in CSS pixels, rounded. */
  readonly travel: number;
};

type Point = { readonly x: number; readonly y: number };

const centreOf = async (target: Locator): Promise<Point> => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("The target is not on the page.");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** The count so far, and where the pointer is. */
type Counter = {
  at?: Point;
  clicks: number;
  entries: number;
  keys: number;
  travel: number;
};

/** Moves the pointer onto a target: the travel from the last target counts. */
const reach = async (count: Counter, target: Locator) => {
  const next = await centreOf(target);
  const { at } = count;
  if (at !== undefined)
    count.travel += Math.hypot(next.x - at.x, next.y - at.y);
  count.at = next;
};

const effortOf = (count: Counter): Effort => ({
  clicks: count.clicks,
  entries: count.entries,
  keys: count.keys,
  steps: count.clicks + count.keys + count.entries,
  travel: Math.round(count.travel),
});

/**
 * A counter for one goal. Drive the page through it; `effort()` reads the
 * count so far. The first target the pointer reaches costs no travel.
 */
export const stepsOf = (page: Page) => {
  const count: Counter = { clicks: 0, entries: 0, keys: 0, travel: 0 };
  return {
    /** A click or a tap on a touch screen. */
    click: async (
      target: Locator,
      options?: Parameters<Locator["click"]>[0],
    ) => {
      await reach(count, target);
      count.clicks += 1;
      await target.click(options);
    },
    effort: () => effortOf(count),
    /** Text typed into the field that has focus, or into `target`. */
    fill: async (text: string, target?: Locator) => {
      count.entries += 1;
      await (target === undefined
        ? page.keyboard.insertText(text)
        : target.fill(text));
    },
    /** Moves the pointer onto a target without a step: hover reveals, it does not act. */
    hover: async (target: Locator) => {
      await reach(count, target);
      await target.hover();
    },
    /** One key or chord (`Enter`, `ControlOrMeta+K`), to the page or a target. */
    press: async (key: string, target?: Locator) => {
      count.keys += 1;
      await (target === undefined
        ? page.keyboard.press(key)
        : target.press(key));
    },
  };
};

export type Steps = ReturnType<typeof stepsOf>;
