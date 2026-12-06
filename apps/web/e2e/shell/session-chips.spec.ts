import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../faked.ts";
import { nodeClientOf, stopSession } from "../node.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  type Theme,
  watchPage,
} from "./shell.ts";

/**
 * The chips over a Session's composer on the seeded Node: the goal chip
 * sets and edits the goal from the bottom of the page, follows a change
 * made elsewhere and never saves over it. A turn that starts with `Wait:`
 * runs for 20 seconds on the stand-in Codex (`codex-driver.ts`).
 */

const chips = (page: Page) =>
  page.getByRole("group", { name: "Session at a glance" });

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.beforeEach(({ page }) => {
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation?.method !== "session.start") return;
    const sessionId: unknown =
      typeof operation.parameters === "object" && operation.parameters !== null
        ? Reflect.get(operation.parameters, "sessionId")
        : undefined;
    if (typeof sessionId === "string") started.push(sessionId);
  });
});

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** Starts a Session in the Web Project with `words`, in `theme`, and returns its id. */
const startSession = async (page: Page, words: string, theme: Theme) => {
  await openIn(page, await projectUrl("web", "/s/new"), { theme });
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  return id;
};

/** Below the desktop width every chip is a 44 px touch target, and the row keeps one line. */
const expectThumbRow = async (page: Page) => {
  const boxes = await chips(page)
    .locator(":scope > button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { height, top } = button.getBoundingClientRect();
        return { height, top };
      }),
    );
  expect(boxes.length).toBeGreaterThan(0);
  const touch = (page.viewportSize()?.width ?? 0) < 1100;
  boxes.forEach(({ height, top }) => {
    if (touch) expect(height).toBeGreaterThanOrEqual(44);
    expect(top).toBe(boxes[0]?.top);
  });
};

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};

test.describe(
  "The chips over a Session's composer",
  { tag: "@flow:session-chips" },
  () => {
    test("the goal chip sets and edits the goal and follows a change made elsewhere", async ({
      page,
    }) => {
      const guards = watchPage(page);
      const sessionId = await startSession(
        page,
        ownWords("Wait: build the chip row"),
        "light",
      );
      const setGoal = chips(page).getByRole("button", { name: "Set goal" });
      await expect(setGoal).toBeVisible({ timeout: 15_000 });
      await expectThumbRow(page);
      await shoot(page, "chips-no-goal-light");

      await setGoal.click();
      const sheet = page.getByRole("form", { name: "Set the goal" });
      await sheet
        .getByRole("textbox", { name: "Goal" })
        .fill("Ship the chip row");
      await sheet.getByRole("button", { name: "Save goal" }).click();
      const goalChip = chips(page).getByRole("button", {
        name: "Goal: Ship the chip row",
      });
      await expect(goalChip).toBeVisible({ timeout: 15_000 });
      await expect(sheet).toHaveCount(0);
      await expect(goalChip).toHaveAttribute("aria-expanded", "false");

      // Escape closes the sheet unchanged and gives the focus back to the chip.
      await goalChip.click();
      const edit = page.getByRole("form", { name: "Edit the goal" });
      await expect(edit.getByRole("textbox", { name: "Goal" })).toHaveValue(
        "Ship the chip row",
      );
      await shoot(page, "chips-goal-open-light");
      await page.keyboard.press("Escape");
      await expect(edit).toHaveCount(0);
      await expect(goalChip).toBeFocused();

      // Another client changes the goal while the sheet is open: the sheet
      // shows the goal as it stands and saves nothing over it.
      await goalChip.click();
      await edit.getByRole("textbox", { name: "Goal" }).fill("Ship it");
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      const { goal } = await client.showGoal(
        { sessionId },
        { messageId: `request_web_chips_show_${sessionId}` },
      );
      await client.updateGoal(
        {
          commandId: `command_web_chips_update_${sessionId}`,
          expectedRevision: goal?.revision ?? "",
          sessionId,
          text: "Ship the chip row, tests first",
        },
        { messageId: `request_web_chips_update_${sessionId}` },
      );
      await expect(edit.getByTestId("current-goal")).toHaveText(
        "Ship the chip row, tests first",
        { timeout: 15_000 },
      );
      await expect(edit.getByRole("button", { name: "Save goal" })).toHaveCount(
        0,
      );
      await edit.getByRole("button", { name: "Edit the current goal" }).click();
      const text = edit.getByRole("textbox", { name: "Goal" });
      await expect(text).toHaveValue("Ship the chip row, tests first");
      await text.fill("Ship the chip row, tests and docs");
      await edit.getByRole("button", { name: "Save goal" }).click();
      await expect(
        chips(page).getByRole("button", {
          name: "Goal: Ship the chip row, tests and docs",
        }),
      ).toBeVisible({ timeout: 15_000 });
      await expectLayoutHolds(page);
      expectQuiet(guards);
    });

    test("the goal sheet opens upward from the chip, above the composer, in the dark theme", async ({
      page,
    }) => {
      const guards = watchPage(page);
      await startSession(page, ownWords("Wait: open the goal sheet"), "dark");
      const setGoal = chips(page).getByRole("button", { name: "Set goal" });
      await expect(setGoal).toBeVisible({ timeout: 15_000 });
      await expectThumbRow(page);
      await setGoal.click();
      const sheet = page.getByRole("form", { name: "Set the goal" });
      await expect(sheet).toBeInViewport();
      await expect(sheet.getByRole("textbox", { name: "Goal" })).toBeFocused();
      await expectThumbRow(page);
      const sheetBox = await sheet.boundingBox();
      const chipBox = await setGoal.boundingBox();
      expect((sheetBox?.y ?? 0) + (sheetBox?.height ?? 0)).toBeLessThanOrEqual(
        chipBox?.y ?? 0,
      );
      await shoot(page, "chips-goal-open-dark");
      await expectLayoutHolds(page);
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(setGoal).toBeFocused();
      expectQuiet(guards);
    });
  },
);
