import { expect, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_MODEL_NAMES } from "../codex-driver.ts";

import {
  closePicker,
  expectSelected,
  optionIn,
  pickerOf,
  pickerPanelOf,
} from "./picker.ts";
import {
  composer,
  expectNoHorizontalOverflow,
  expectNoSeriousViolations,
  expectQuiet,
  openIn,
  projectUrl,
  shotOf,
  THEMES,
  watchPage,
} from "./shell.ts";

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
          panel.getByRole("listbox", { name: "Effort" }).getByRole("option"),
        ).toHaveText([/^Low\s*Default/u, /^Medium/u]);
        await expect(
          panel.getByRole("listbox", { name: "Effort" }),
        ).toBeFocused();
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

    test("the keys open it at a column, walk it, pick by place and close it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/s/new"));
      const panel = pickerPanelOf(page);
      const search = panel.getByRole("combobox", { name: "Search models" });
      const efforts = panel.getByRole("listbox", { name: "Effort" });
      await expect(pickerOf(page)).toBeVisible({ timeout: 20_000 });

      // Alt M from the message box opens the picker at the model search.
      await composer(page).click();
      await page.keyboard.press("Alt+KeyM");
      await expect(search).toBeFocused();
      await search.fill("large");
      await expect(
        panel.getByRole("listbox", { name: "Model" }).getByRole("option"),
      ).toHaveText([new RegExp(LARGE, "u")]);
      // Enter picks the first match and moves on to its efforts; Down and Enter pick one and close.
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(efforts).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(panel).toBeHidden();
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${LARGE} · High`, "u"),
      );

      // Alt E opens it at the efforts; Left moves to the models' search, Escape closes.
      await composer(page).click();
      await page.keyboard.press("Alt+KeyE");
      await expect(efforts).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(search).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();

      // Mod+1 picks the first model from anywhere in the picker.
      await pickerOf(page).click();
      await search.focus();
      await page.keyboard.press("ControlOrMeta+Digit1");
      await closePicker(page);
      await expect(pickerOf(page)).toHaveAccessibleName(/^Default model/u);

      // Tab reaches the typed model field before the Effort column.
      await pickerOf(page).click();
      await search.focus();
      await page.keyboard.press("Tab");
      await expect(
        panel.getByRole("textbox", { name: "Other model…" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(efforts).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(panel).toBeHidden();
      await expect(pickerOf(page)).toHaveAccessibleName(/^Default model/u);
      await pickerOf(page).click();
      await search.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(
        panel.getByRole("listbox", { name: "Harness" }),
      ).toBeFocused();
      await closePicker(page);
      expectQuiet(watched);
    });

    test("Alt E focuses model search when the selected model has no effort levels", async ({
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
      await page.keyboard.press("Alt+KeyE");
      await expect(
        panel.getByRole("combobox", { name: "Search models" }),
      ).toBeFocused();
      await expect(panel.getByRole("listbox", { name: "Effort" })).toHaveCount(
        0,
      );
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(input).toHaveValue("Keep this draft");
      expectQuiet(watched);
    });
  },
);
