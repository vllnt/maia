import { expect, type Page } from "@playwright/test";

/** The chip beside Send that opens the Session picker. */
export const pickerOf = (page: Page) =>
  page.getByRole("button", { name: /Change model and effort/u }).first();

/** The open picker: a popover on a wide screen, a bottom sheet on a phone, with one name. */
export const pickerPanelOf = (page: Page) =>
  page.getByRole("dialog", { name: "What this Session runs on" });

/** A row of one of the picker's columns by name. */
export const optionIn = (
  page: Page,
  column: "Effort" | "Harness" | "Model",
  name: RegExp | string,
) =>
  pickerPanelOf(page)
    .getByRole("listbox", { name: column })
    .getByRole("option", { name });

/** Whether a row shows as the one picked. */
export const expectSelected = async (
  page: Page,
  column: "Effort" | "Harness" | "Model",
  name: RegExp | string,
) => {
  await expect(optionIn(page, column, name)).toHaveAttribute(
    "aria-selected",
    "true",
  );
};

/** Closes the picker while open: a model pick stays on for the effort. */
export const closePicker = async (page: Page) => {
  if (await pickerPanelOf(page).isVisible())
    await page.keyboard.press("Escape");
  await expect(pickerPanelOf(page)).toBeHidden();
};
