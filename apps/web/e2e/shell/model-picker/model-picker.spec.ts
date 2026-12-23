import { expect, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_MODEL_NAMES } from "../../codex/codex-driver.ts";
import {
  composer,
  expectNoHorizontalOverflow,
  expectNoSeriousViolations,
  expectQuiet,
  expectTouchTargets,
  openIn,
  projectUrl,
  shotOf,
  THEMES,
  watchPage,
} from "../layout/shell.ts";
import {
  closePicker,
  expectSelected,
  optionIn,
  pickerOf,
  pickerPanelOf,
} from "../picker/picker.ts";

const [LARGE = "", SMALL = "", FIXED = ""] = CODEX_DRIVER_MODEL_NAMES;

/** The message box's frame: the row that holds the field, the chip and Send. */
const composerBoxOf = (page: Page) =>
  page
    .locator("div")
    .filter({ has: composer(page) })
    .filter({ has: page.getByRole("button", { name: "Send message" }) })
    .last();

test.describe(
  "the model and effort chip in the composer",
  { tag: "@flow:session-picker" },
  () => {
    THEMES.map((theme) => {
      test(`sits beside Send and opens one picker with the harness, models and efforts (${theme})`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await openIn(page, await projectUrl("web", "/s/new"), { theme });
        const chip = pickerOf(page);
        // The chip lives inside the message box, with no strip under it.
        await expect(
          composerBoxOf(page).getByRole("button", {
            name: /Change model and effort/u,
          }),
        ).toBeVisible({ timeout: 20_000 });
        await expect(chip).toHaveAccessibleName(
          /^Default model · Default effort, Codex/u,
        );
        await chip.click();
        const panel = pickerPanelOf(page);
        await expect(panel).toBeVisible();
        await expectSelected(page, "Harness", /^Codex/u);
        await expectSelected(page, "Model", /^Default/u);
        const search = panel.getByRole("combobox", { name: "Search models" });
        if ((page.viewportSize()?.width ?? 1440) < 768) {
          await expect(search).not.toBeFocused();
          await optionIn(page, "Model", SMALL).tap();
          await optionIn(page, "Harness", /^Codex/u).tap();
          await expect(search).not.toBeFocused();
        } else {
          await expect(search).toBeFocused();
        }
        // A model offers the efforts the Node lists for it, its default marked.
        await optionIn(page, "Model", SMALL).click();
        await expect(
          panel.getByRole("radiogroup", { name: "Effort" }).getByRole("radio"),
        ).toHaveText([/^Low\s*Default/u, /^Medium/u]);
        await expect(optionIn(page, "Effort", /^Low/u)).toBeFocused();
        if (
          await page.evaluate(() => matchMedia("(pointer: coarse)").matches)
        ) {
          const targets = await panel
            .getByRole("tab")
            .or(
              panel.getByRole("listbox", { name: "Model" }).getByRole("option"),
            )
            .or(panel.getByRole("radio"))
            .or(panel.getByRole("button", { name: /Favorite/u }))
            .or(panel.getByRole("link", { name: "Add connection" }))
            .or(panel.getByRole("combobox", { name: "Checkout" }))
            .or(panel.getByRole("button", { name: /^(Access · |More…|Done)/u }))
            .or(search)
            .all();
          await Promise.all(
            targets.map(async (target) => {
              const bounds = await target.boundingBox();
              expect(bounds?.width).toBeGreaterThanOrEqual(44);
              expect(bounds?.height).toBeGreaterThanOrEqual(44);
            }),
          );
        }
        await expectNoHorizontalOverflow(page);
        await expectNoSeriousViolations(page);
        await shotOf(page, "model-picker-open", theme);
        await optionIn(page, "Effort", /^Medium/u).click();
        await expect(panel).toBeHidden();
        await expect(chip).toHaveAccessibleName(
          new RegExp(`^${SMALL} · Medium, Codex`, "u"),
        );
        await shotOf(page, "model-picker-chip", theme);
        expectQuiet(watched);
      });
    });

    THEMES.map((theme) => {
      test(`lays out every effort whole, none overlapping or clipped (${theme})`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await openIn(page, await projectUrl("web", "/s/new"), { theme });
        const chip = pickerOf(page);
        await expect(chip).toBeVisible({ timeout: 20_000 });
        await chip.click();
        await optionIn(page, "Model", LARGE).click();
        const group = pickerPanelOf(page).getByRole("radiogroup", {
          name: "Effort",
        });
        const radios = group.getByRole("radio");
        await expect(radios).toHaveText([
          /^Low/u,
          /^Medium\s*Default/u,
          /^High/u,
          /^Extra high/u,
          /^Max/u,
          /^Ultra/u,
        ]);
        const frame = await group.evaluate((element) => {
          const { left, right } = element.getBoundingClientRect();
          return {
            left,
            right,
            scrolls: element.scrollWidth > element.clientWidth,
          };
        });
        const boxes = await radios.evaluateAll((elements) =>
          elements.map((element) => {
            const { bottom, left, right, top } =
              element.getBoundingClientRect();
            return {
              bottom,
              clipped: element.scrollWidth > element.clientWidth,
              label: element.textContent,
              left,
              right,
              top,
            };
          }),
        );
        expect(frame.scrolls, "the row scrolls sideways").toBe(false);
        boxes.forEach((box, index) => {
          expect(box.clipped, `${box.label} clipped`).toBe(false);
          expect(box.left).toBeGreaterThanOrEqual(frame.left - 0.5);
          expect(box.right).toBeLessThanOrEqual(frame.right + 0.5);
          boxes.slice(index + 1).forEach((other) => {
            const apart =
              box.right <= other.left + 0.5 ||
              other.right <= box.left + 0.5 ||
              box.bottom <= other.top + 0.5 ||
              other.bottom <= box.top + 0.5;
            expect(apart, `${box.label} overlaps ${other.label}`).toBe(true);
          });
        });
        await expectTouchTargets(page, await radios.all());
        await expectNoHorizontalOverflow(page);
        await shotOf(page, "model-picker-efforts", theme);
        await closePicker(page);
        expectQuiet(watched);
      });
    });

    test("keyboard selection scopes digits, clears search before closing, and restores each opener", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/s/new"));
      const panel = pickerPanelOf(page);
      const search = panel.getByRole("combobox", { name: "Search models" });
      const models = panel.getByRole("listbox", { name: "Model" });
      const input = composer(page);
      const chip = pickerOf(page);
      await expect(chip).toBeVisible({ timeout: 20_000 });

      await input.focus();
      await page.keyboard.press("Alt+KeyM");
      await expect(search).toBeFocused();
      await page.keyboard.type("large 2");
      await expect(search).toHaveValue("large 2");
      await page.keyboard.press("Escape");
      await expect(search).toHaveValue("");
      await expect(search).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(input).toBeFocused();

      await chip.focus();
      await page.keyboard.press("Enter");
      await search.focus();
      await page.keyboard.press("Tab");
      await expect(models).toBeFocused();
      await expect(optionIn(page, "Model", LARGE)).toHaveAttribute(
        "aria-keyshortcuts",
        "2",
      );
      await page.keyboard.press("2");
      const effort = panel.getByRole("radiogroup", { name: "Effort" });
      await expect(effort.locator(":focus")).toBeVisible();
      await page.keyboard.press("ArrowRight");
      await expect(effort.locator(":focus")).toHaveAttribute("tabindex", "0");
      await page.keyboard.press("Space");
      await expect(panel).toBeHidden();
      await expect(chip).toBeFocused();
      await expect(chip).toHaveAccessibleName(new RegExp(LARGE, "u"));

      await input.focus();
      await page.keyboard.press("Alt+Shift+KeyE");
      await expect(effort.locator(":focus")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(input).toBeFocused();
      expectQuiet(watched);
    });

    test("harness tabs wrap and starred models survive a reload", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web", "/s/new"));
      const chip = pickerOf(page);
      await chip.click();
      const codex = optionIn(page, "Harness", /^Codex/u);
      const favorites = optionIn(page, "Harness", "Favorites");
      await codex.focus();
      await page.keyboard.press("ArrowRight");
      await expect(favorites).toBeFocused();
      await expectSelected(page, "Harness", "Favorites");
      await page.keyboard.press("ArrowLeft");
      await expect(codex).toBeFocused();
      const panel = pickerPanelOf(page);
      const search = panel.getByRole("combobox", { name: "Search models" });
      await search.fill("small");
      await page.keyboard.press("Tab");
      await page.keyboard.press("f");
      await expect(
        panel.getByRole("button", { name: /Favorite.*Small/iu }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.reload();
      await chip.click();
      await favorites.click();
      await expect(
        optionIn(page, "Model", new RegExp(SMALL, "u")),
      ).toBeVisible();
      await panel.getByRole("button", { name: /Favorite.*Small/iu }).click();
      await expect(
        panel.getByText("Star a model to keep it here."),
      ).toBeVisible();
      await closePicker(page);
    });

    test("Escape dismisses sandbox confirmation before it clears the model search", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      const panel = pickerPanelOf(page);
      const search = panel.getByRole("combobox", { name: "Search models" });
      await search.fill("large");
      await panel
        .getByRole("button", { name: /Access · Maia sandbox/u })
        .click();
      const access = page.getByRole("dialog", { name: "Access" });
      await access.getByRole("button", { name: "Never ask" }).click();
      const exit = page.getByRole("alertdialog", {
        name: "Leave the Maia sandbox?",
      });
      await expect(
        exit.getByRole("button", { name: "Keep the sandbox" }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(exit).toBeHidden();
      if (await access.isVisible()) await page.keyboard.press("Escape");
      await expect(search).toHaveValue("large");
      await page.keyboard.press("Escape");
      await expect(search).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
    });

    test("Alt+Shift+E focuses model search when the selected model has no effort levels", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/s/new"));
      const chip = pickerOf(page);
      await expect(chip).toBeVisible({ timeout: 20_000 });
      await chip.click();
      await optionIn(page, "Model", FIXED).click();
      const panel = pickerPanelOf(page);
      await expect(panel).toBeHidden();

      const input = composer(page);
      await input.fill("Keep this draft");
      await page.keyboard.press("Alt+Shift+KeyE");
      await expect(
        panel.getByRole("combobox", { name: "Search models" }),
      ).toBeFocused();
      await expect(
        panel.getByRole("radiogroup", { name: "Effort" }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(input).toHaveValue("Keep this draft");
      expectQuiet(watched);
    });
  },
);
