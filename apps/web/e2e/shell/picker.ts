import { expect, type Page } from "@playwright/test";

/** The chip beside Send that opens the Session picker. */
export const pickerOf = (page: Page) =>
  page.getByRole("button", { name: /Change model and effort/u }).first();

/** The open picker: a popover on a wide screen, a bottom sheet on a phone, with one name. */
export const pickerPanelOf = (page: Page) =>
  page.getByRole("dialog", { name: "What this Session runs on" });

const ROLES = {
  ["Effort"]: ["radiogroup", "radio", "aria-checked"],
  ["Harness"]: ["tablist", "tab", "aria-selected"],
  ["Model"]: ["listbox", "option", "aria-selected"],
} as const;

/** A choice in one of the picker's controls, by name. */
export const optionIn = (
  page: Page,
  control: keyof typeof ROLES,
  name: RegExp | string,
) => {
  const [group, option] = ROLES[control];
  return pickerPanelOf(page)
    .getByRole(group, { name: control })
    .getByRole(option, { name });
};

export const expectSelected = async (
  page: Page,
  control: keyof typeof ROLES,
  name: RegExp | string,
) => {
  await expect(optionIn(page, control, name)).toHaveAttribute(
    ROLES[control][2],
    "true",
  );
};

/** Closes the picker while open: a model pick stays on for the effort. */
export const closePicker = async (page: Page) => {
  const panel = pickerPanelOf(page);
  const query = await panel
    .getByRole("combobox", { name: "Search models" })
    .evaluateAll(([search]) =>
      search instanceof HTMLInputElement ? search.value : undefined,
    );
  if (query !== undefined) {
    if (query !== "") await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
  await expect(panel).toBeHidden();
};
