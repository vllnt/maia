import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";

/** What React rendered since the last reset, by the props a component holds. */
export type RenderCounts = {
  /** Components holding an approval item. */
  readonly approvals: number;
  /** Components holding any other streamed item. */
  readonly otherItems: number;
  /** Rows of the sidebar tree, and the trees that hold them. */
  readonly sidebarRows: number;
  readonly sidebarTrees: number;
  /** Conversation turns that hold an approval, and those that do not. */
  readonly turnsWithApproval: number;
  readonly turnsWithoutApproval: number;
};

/** Counts renders on every page load. Call it before `page.goto`. */
export const installRenderCounter = (page: Page) =>
  page.addInitScript({
    path: fileURLToPath(
      new URL("render-counter-browser.fixture.js", import.meta.url),
    ),
  });

/** Zeroes the counters, so the next reading covers one interaction. */
export const resetRenderCounts = (page: Page) =>
  page.evaluate(() => {
    const counts: unknown = Reflect.get(globalThis, "__RENDER_COUNTS__");
    if (typeof counts !== "object" || counts === null) return;
    Object.keys(counts).forEach((key) => {
      Reflect.set(counts, key, 0);
    });
  });

/** What rendered since the last reset. */
export const renderCounts = (page: Page): Promise<RenderCounts> =>
  page.evaluate(
    () => Reflect.get(globalThis, "__RENDER_COUNTS__") as RenderCounts,
  );
