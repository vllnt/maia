import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  type CodeHostCall,
  fakePullRequests,
} from "../../codex/faked/code-host.ts";
import { layNodeStatus } from "../../codex/faked/lay.ts";
import { nodeClientOf } from "../../stack/node.ts";
import {
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * A Session row's menu and card open where the pointer is: a right-click
 * opens the menu at the pointer, a hover opens the card beside it, each
 * kept in the viewport. The "…" button and the keyboard keep the menu at
 * the row. Runs at the desktop and phone widths, with a mouse at both.
 */
type Box = { height: number; width: number; x: number; y: number };
type Spot = { readonly x: number; readonly y: number };

/** How far a popup may sit from the pointer it opened at, in CSS pixels. */
const NEAR = 16;

test.skip(
  ({ viewport }) =>
    viewport !== null && viewport.width >= 768 && viewport.width < 1100,
  "The desktop and phone widths cover the panel's row.",
);

const rowOf = async (page: Page, name: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${name}`;
  const title = `Pointer ${key}`;
  const { session } = await client.createSession(
    {
      commandId: `command_web_pointer_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_pointer_create_${key}` },
  );
  // The test Node runs no `gh`: the card reads no pull request.
  await fakePullRequests(page, ({ parameters }: CodeHostCall) => ({
    sessionId: parameters.sessionId,
    statuses: [],
  }));
  await layNodeStatus(page, { hostName: "build-box" });
  await openIn(page, await projectUrl("docs"));
  await showPanel(page);
  // The panel shows the Sessions alone until the Project's Home arrives, then
  // draws them again inside it: the row is the Home's.
  await expect(
    rightPanel(page).getByRole("heading", { exact: true, name: "Home" }),
  ).toBeVisible();
  const row = rightPanel(page).locator(
    `[data-session-id="${session.id}"] [data-session-row]`,
  );
  await row.scrollIntoViewIfNeeded();
  return { row, title };
};

/** The box once its open animation ends: mid-animation the zoom and slide move a popup's box. */
const boxOf = async (locator: Locator): Promise<Box> => {
  await locator.evaluate((element) =>
    Promise.allSettled(element.getAnimations().map(({ finished }) => finished)),
  );
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box ?? { height: 0, width: 0, x: 0, y: 0 };
};

/** Two places on the row's title, left and right, clear of its "…" actions. */
const spotsOf = (row: Box): readonly [Spot, Spot] => {
  const y = Math.round(row.y + row.height / 2);
  return [
    { x: Math.round(row.x + row.width * 0.15), y },
    { x: Math.round(row.x + row.width * 0.55), y },
  ];
};

/** The popup is whole in the viewport. */
const expectInViewport = (page: Page, box: Box) => {
  const view = page.viewportSize();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view?.width ?? 0);
  expect(box.y + box.height).toBeLessThanOrEqual(view?.height ?? 0);
};

/**
 * The popup opened at the spot: the spot is within its width, and its top
 * sits below the spot or its bottom above, within `NEAR` (flipped near an edge).
 */
const expectAt = (box: Box, spot: Spot) => {
  expect(spot.x).toBeGreaterThanOrEqual(box.x - NEAR);
  expect(spot.x).toBeLessThanOrEqual(box.x + box.width + NEAR);
  const below = box.y - spot.y;
  const above = spot.y - (box.y + box.height);
  expect(
    (below >= 0 && below <= NEAR) || (above >= 0 && above <= NEAR),
    `popup ${JSON.stringify(box)} opens at ${JSON.stringify(spot)}`,
  ).toBe(true);
};

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};

const menuOf = (page: Page) => page.getByRole("menu");
const cardOf = (page: Page) => page.locator("[data-session-card]");

/** Right-clicks the row at the spot: the menu opens there, whole in the viewport, with no card. */
const menuAt = async (page: Page, spot: Spot, shot: number) => {
  await page.mouse.click(spot.x, spot.y, { button: "right" });
  await expect(menuOf(page)).toBeVisible();
  // The pointer rests past the card's 500 ms hover delay: the card stays off the menu.
  await page.waitForTimeout(900);
  await expect(cardOf(page)).toHaveCount(0);
  const menu = await boxOf(menuOf(page));
  expectAt(menu, spot);
  expectInViewport(page, menu);
  await shoot(page, `row-menu-at-pointer-${String(shot)}`);
  await page.keyboard.press("Escape");
  await expect(menuOf(page)).toHaveCount(0);
  return menu;
};

/** Rests the pointer on the row at the spot: the card opens beside it, clear of the pointer. */
const cardAt = async (
  page: Page,
  title: string,
  { shot, spot }: { readonly shot: number; readonly spot: Spot },
) => {
  await page.mouse.move(spot.x, spot.y);
  await expect(cardOf(page)).toBeVisible({ timeout: 10_000 });
  await expect(cardOf(page).getByText(title)).toBeVisible();
  // The card's box, its padding and border with it.
  const card = await boxOf(page.getByLabel(`About ${title}`, { exact: true }));
  expectAt(card, spot);
  expectInViewport(page, card);
  expect(
    spot.y < card.y || spot.y > card.y + card.height,
    "the card leaves the pointer uncovered",
  ).toBe(true);
  await shoot(page, `row-card-at-pointer-${String(shot)}`);
  await page.mouse.move(2, 2);
  await expect(cardOf(page)).toHaveCount(0);
  return card;
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("A row's menu at the pointer", () => {
  test(
    "a right-click opens the row menu where the pointer is, the button and the keys keep it at the row",
    { tag: "@flow:session-row-actions" },
    async ({ page }) => {
      const guards = watchPage(page);
      const { row, title } = await rowOf(page, "menu");
      const [left, right] = spotsOf(await boxOf(row));
      const first = await menuAt(page, left, 1);
      const second = await menuAt(page, right, 2);
      // The menu moved with the pointer.
      expect(second.x).toBeGreaterThan(first.x);

      // The "…" button opens it under the button, its right edge on the button's.
      await row.hover();
      const more = page.getByRole("button", { name: `More for ${title}` });
      await more.click();
      await expect(menuOf(page)).toBeVisible();
      const button = await boxOf(more);
      const byButton = await boxOf(menuOf(page));
      expect(
        Math.abs(byButton.x + byButton.width - (button.x + button.width)),
      ).toBeLessThanOrEqual(NEAR);
      expectInViewport(page, byButton);
      await page.keyboard.press("Escape");
      await expect(menuOf(page)).toHaveCount(0);

      // Shift+F10 on the focused row opens the same menu at the row, as the button does.
      await row.focus();
      await page.keyboard.press("Shift+F10");
      await expect(menuOf(page)).toBeVisible();
      const byKey = await boxOf(menuOf(page));
      expect(Math.abs(byKey.x - byButton.x)).toBeLessThanOrEqual(1);
      await page.keyboard.press("Escape");
      expectQuiet(guards);
    },
  );
});

test.describe("A row's card beside the pointer", () => {
  test(
    "hovering a row at two places opens the card beside each, clear of the pointer",
    { tag: "@flow:session-card" },
    async ({ page }) => {
      const guards = watchPage(page);
      const { row, title } = await rowOf(page, "card");
      const [left, right] = spotsOf(await boxOf(row));
      const first = await cardAt(page, title, { shot: 1, spot: left });
      const second = await cardAt(page, title, { shot: 2, spot: right });
      // The card moved with the pointer, unless the viewport's edge held it.
      const view = page.viewportSize()?.width ?? 0;
      const held = second.x + second.width >= view - 9;
      if (!held) expect(second.x).toBeGreaterThan(first.x);

      // A right-click closes the card for the menu.
      await page.mouse.move(left.x, left.y);
      await expect(cardOf(page)).toBeVisible({ timeout: 10_000 });
      await page.mouse.click(left.x, left.y, { button: "right" });
      await expect(menuOf(page)).toBeVisible();
      await expect(cardOf(page)).toHaveCount(0);
      await page.keyboard.press("Escape");
      expectQuiet(guards);
    },
  );
});
