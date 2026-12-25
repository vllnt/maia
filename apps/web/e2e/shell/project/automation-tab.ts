import type { Page } from "@playwright/test";

import { rightPanel } from "../layout/shell.ts";

/** The right panel's Automation tab, which holds the Agents and the Routines. */
export const automationTab = (page: Page) =>
  rightPanel(page).getByRole("tab", { exact: true, name: "Automation" });
