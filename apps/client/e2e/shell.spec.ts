import { mkdir } from "node:fs/promises";
import process from "node:process";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  type CockpitFixture,
  installCockpitFixture,
  SMALL_FIXTURE,
} from "./cockpit-fixture";
import { installInteractionFixture } from "./interaction-fixture";

const DESKTOP = { height: 960, name: "desktop", width: 1440 } as const;
const PHONE = { height: 844, name: "mobile", width: 390 } as const;
/** A running Session of the small fixture that the Node does not flag. */
const RESTED = "session_2_0";

const capture = process.env.MAIA_CAPTURE_DIR;

/** Console errors and uncaught exceptions fail every journey. */
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

const open = async (
  page: Page,
  size: typeof DESKTOP | typeof PHONE,
  fixture: CockpitFixture = SMALL_FIXTURE,
) => {
  await Effect.runPromise(installCockpitFixture(page, fixture));
  const errors = watchErrors(page);
  await page.setViewportSize({ height: size.height, width: size.width });
  return errors;
};

const shot = async (page: Page, name: string) => {
  if (capture === undefined) return;
  await mkdir(capture, { recursive: true });
  await page.screenshot({ path: `${capture}/${name}.png` });
};

const accessible = async (page: Page, where: string) => {
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(axe.violations, where).toEqual([]);
};

[DESKTOP, PHONE].forEach((size) => {
  test(`@desktop the page navigation names each page and marks the current one at ${size.name}`, async ({
    page,
  }) => {
    const errors = await open(page, size);
    await page.goto("/");
    const pages = page.getByRole("navigation", { name: "Pages" });
    const home = pages.getByRole("button", { exact: true, name: "Home" });
    await expect(home).toHaveAttribute("aria-current", "page");
    await expect(home).not.toHaveAttribute("aria-pressed", /.*/u);
    const sessions = pages.getByRole("button", {
      exact: true,
      name: "Sessions",
    });
    await expect(sessions).not.toHaveAttribute("aria-current", /.*/u);
    // A pointer resting on an icon shows its page's name.
    await sessions.hover();
    await expect(pages.getByText("Sessions", { exact: true })).toBeVisible();
    await shot(page, `nav-tooltip-${size.name}`);
    await accessible(page, `/ at ${size.name}`);
    const tip = pages.getByText("Sessions", { exact: true });
    // Escape hides it under a resting pointer, and does nothing else.
    await page.keyboard.press("Escape");
    await expect(tip).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/u);
    await shot(page, `nav-tooltip-dismissed-${size.name}`);
    await page.mouse.move(0, 0);
    await sessions.hover();
    await expect(tip).toBeVisible();
    // A shortcut hides it too, so one Escape closes the overlay it opened.
    await page.keyboard.press("ControlOrMeta+k");
    const launcher = page.getByRole("dialog", { name: "Launcher" });
    await expect(launcher).toBeVisible();
    await expect(tip).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(launcher).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(tip).toHaveCount(0);
    // Keyboard focus shows it too, and Escape dismisses it in place.
    await sessions.focus();
    await expect(tip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tip).toHaveCount(0);
    await sessions.click();
    await expect(page).toHaveURL(/\/sessions$/u);
    await expect(
      pages.getByRole("button", { exact: true, name: "Sessions" }),
    ).toHaveAttribute("aria-current", "page");
    await page.goto("/settings");
    await expect(
      page.getByRole("button", { exact: true, name: "Settings" }),
    ).toHaveAttribute("aria-current", "page");
    expect(errors).toEqual([]);
  });
});

test("@mobile a phone names the Workspace in its switcher and gives compact choices a 44 px target", async ({
  page,
}) => {
  const errors = await open(page, PHONE);
  await page.goto("/w/container_1");
  const switcher = page.getByRole("button", {
    name: "Workspace: Workspace 1. Switch",
  });
  await expect(
    switcher.getByText("Workspace 1", { exact: true }),
  ).toBeVisible();
  // The switcher names the page; its heading stays, hidden, for screen readers.
  const heading = page.getByRole("heading", {
    exact: true,
    level: 1,
    name: "Workspace 1",
  });
  await expect(heading).toHaveCount(1);
  const drawn = await heading.boundingBox();
  expect(drawn?.width).toBeLessThanOrEqual(1);
  await shot(page, "workspace-switcher-mobile");
  await accessible(page, "/w/container_1 at mobile");
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "New Session task" })
    .fill("Fix the login redirect");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  const project = sheet.getByRole("button", { exact: true, name: "Project 1" });
  await expect(project).toBeVisible();
  const touch = await project.boundingBox();
  expect(touch?.height).toBeGreaterThanOrEqual(44);
  await shot(page, "new-session-mobile");
  expect(errors).toEqual([]);
});

test("@desktop New Session says why Preview is disabled until a Project is chosen", async ({
  page,
}) => {
  const errors = await open(page, DESKTOP);
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "New Session task" })
    .fill("Fix the login redirect");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  const preview = sheet.getByRole("button", { exact: true, name: "Preview" });
  await expect(preview).toBeDisabled();
  await expect(sheet.getByText("Choose a Project to preview.")).toBeVisible();
  // A pointer aims at compact choices; they stay 32 px on a desktop.
  const project = sheet.getByRole("button", { exact: true, name: "Project 1" });
  const pointer = await project.boundingBox();
  expect(pointer?.height).toBeLessThan(44);
  await shot(page, "new-session-hint-desktop");
  await accessible(page, "New Session");
  await project.click();
  await expect(preview).toBeEnabled();
  await expect(sheet.getByText("Choose a Project to preview.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop a running Session whose turn finished reads Idle in its header", async ({
  page,
}) => {
  const errors = await open(page, DESKTOP, {
    ...SMALL_FIXTURE,
    restedSessions: [RESTED],
  });
  await page.goto(`/s/${RESTED}`);
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Project 2" }),
  ).toBeVisible();
  await expect(page.getByText("Idle", { exact: true })).toBeVisible();
  await expect(page.getByText("Running", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop a filtered Project offers the filter tabs, and All returns to its groups", async ({
  page,
}) => {
  const errors = await open(page, DESKTOP);
  await page.goto("/p/project_1?state=settled");
  const filters = page.getByRole("group", { name: "Filter by state" });
  await expect(
    filters.getByRole("button", { name: "Idle", pressed: true }),
  ).toBeVisible();
  await shot(page, "project-filtered-desktop");
  await accessible(page, "/p/project_1?state=settled");
  await filters.getByRole("button", { exact: true, name: "Active" }).click();
  await expect(page).toHaveURL(/\/p\/project_1\?state=active$/u);
  await filters.getByRole("button", { exact: true, name: "All" }).click();
  await expect(page).toHaveURL(/\/p\/project_1$/u);
  expect(errors).toEqual([]);
});

test("@desktop the launcher tells two Sessions of one Project apart", async ({
  page,
}) => {
  const errors = await open(page, DESKTOP);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Home" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const launcher = page.getByRole("dialog", { name: "Launcher" });
  await launcher.getByRole("textbox").fill("session_2_");
  await expect(
    launcher.getByRole("button", { name: /^Project 2; Session …_2_0 · / }),
  ).toBeVisible();
  await expect(
    launcher.getByRole("button", { name: /^Project 2; Session …_2_1 · / }),
  ).toBeVisible();
  await shot(page, "launcher-sessions-desktop");
  expect(errors).toEqual([]);
});

[DESKTOP, PHONE].forEach((size) => {
  test(`@desktop the Questions dialog keeps 44 px targets on phones and reads in both schemes at ${size.name}`, async ({
    page,
  }) => {
    await Effect.runPromise(installInteractionFixture(page));
    const errors = watchErrors(page);
    await page.setViewportSize({ height: size.height, width: size.width });
    await (["light", "dark"] as const).reduce(
      (previous, scheme) =>
        previous.then(async () => {
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto("/s/session_notes");
          await page
            .getByRole("button", { exact: true, name: "Questions" })
            .click();
          const dialog = page.getByRole("dialog", { name: "Questions" });
          await expect(
            dialog.getByText("Answers don’t approve actions."),
          ).toBeVisible();
          await dialog
            .getByRole("button", {
              exact: true,
              name: "Select: Decisions only",
            })
            .click();
          if (size === PHONE)
            await Promise.all(
              [
                dialog.getByRole("button", { exact: true, name: "Close" }),
                dialog
                  .getByRole("button", { exact: true, name: "Reload" })
                  .first(),
              ].map(async (control) => {
                const box = await control.boundingBox();
                expect(box?.height).toBeGreaterThanOrEqual(44);
              }),
            );
          await page.mouse.move(0, 0);
          if (scheme === "light")
            await accessible(page, `Questions at ${size.name}`);
          await shot(page, `questions-${size.name}-${scheme}`);
        }),
      Promise.resolve(),
    );
    expect(errors).toEqual([]);
  });

  test(`@desktop New Session opens on its Project search in both schemes at ${size.name}`, async ({
    page,
  }) => {
    const errors = await open(page, size);
    await page.goto("/");
    await page
      .getByRole("textbox", { name: "New Session task" })
      .fill("Fix the login redirect");
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "New Session" });
    await expect(
      sheet.getByRole("textbox", { name: "Find a Project" }),
    ).toBeFocused();
    await shot(page, `new-session-${size.name}-light`);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, `new-session-${size.name}-dark`);
    await page.emulateMedia({ colorScheme: "light" });
    expect(errors).toEqual([]);
  });
});
