import { mkdir } from "node:fs/promises";
import process from "node:process";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import { installCockpitFixture, SMALL_FIXTURE } from "./cockpit-fixture";
import { type LifecycleScript, READY } from "./lifecycle-fixture";

/** The Pencil core frames: desktop, portrait tablet and phone. */
const SIZES = [
  { height: 960, name: "desktop", width: 1600 },
  { height: 1376, name: "tablet", width: 1032 },
  { height: 844, name: "mobile", width: 390 },
] as const;

/** Every route with the heading that proves it rendered. */
const ROUTES = [
  { heading: "Home", name: "home", path: "/" },
  { heading: "Projects", name: "workspace", path: "/w/container_0" },
  { heading: "Project 1", name: "project", path: "/p/project_1" },
  {
    heading: "Project 1",
    name: "project-active",
    path: "/p/project_1?state=settled",
  },
  { heading: "Project 1", name: "session", path: "/s/session_1_0" },
  { heading: "Needs attention", name: "attention", path: "/attention" },
  { heading: "Sessions", name: "sessions", path: "/sessions" },
  { heading: "Sessions", name: "sessions-page-2", path: "/sessions?page=2" },
  { heading: "Nodes", name: "nodes", path: "/nodes" },
  { heading: "Get started", name: "start", path: "/start" },
  { heading: "Settings", name: "settings", path: "/settings" },
  { heading: "Voice", name: "voice", path: "/voice" },
] as const;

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

const capture = process.env.MAIA_CAPTURE_DIR;

/** Opens every route in one color scheme, saving each when capturing. */
const visitRoutes = (
  page: Page,
  size: (typeof SIZES)[number],
  scheme: "dark" | "light",
) =>
  ROUTES.reduce(
    (previous, route) =>
      previous.then(async () => {
        await page.goto(route.path);
        await expect(
          page
            .getByRole("heading", { exact: true, name: route.heading })
            .first(),
        ).toBeVisible();
        if (size.name === "desktop" && scheme === "light") {
          const axe = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa"])
            .analyze();
          expect(axe.violations, route.path).toEqual([]);
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        );
        expect(overflow, route.path).toBe(false);
        if (capture === undefined) return;
        await mkdir(capture, { recursive: true });
        await page.screenshot({
          path: `${capture}/${route.name}-${size.name}-${scheme}.png`,
        });
      }),
    Promise.resolve(),
  );

SIZES.forEach((size) => {
  test(`@desktop every route renders at ${size.name} ${String(size.width)}×${String(size.height)}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
    const errors = watchErrors(page);
    await page.setViewportSize({ height: size.height, width: size.width });
    await page.emulateMedia({ colorScheme: "light" });
    await visitRoutes(page, size, "light");
    if (capture !== undefined) {
      await page.emulateMedia({ colorScheme: "dark" });
      await visitRoutes(page, size, "dark");
    }
    expect(errors).toEqual([]);
  });
});

const open = async (page: Page, lifecycle?: LifecycleScript) => {
  await Effect.runPromise(
    installCockpitFixture(page, SMALL_FIXTURE, lifecycle),
  );
  return watchErrors(page);
};

const title = (page: Page, name: string) =>
  page.getByRole("heading", { exact: true, level: 1, name });

test("@desktop deep links land on their page, and back and forward replay them", async ({
  page,
}) => {
  const errors = await open(page);
  await page.goto("/p/project_1?state=settled");
  await expect(title(page, "Project 1")).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: "Idle" }),
  ).toBeVisible();
  // No history yet: the back arrow leads to the Project's Workspace.
  await page.getByRole("button", { exact: true, name: "Back" }).click();
  await expect(page).toHaveURL(/\/w\/container_0$/u);
  await page.getByRole("button", { name: /^Project 1, /u }).click();
  await expect(page).toHaveURL(/\/p\/project_1$/u);
  await page
    .getByRole("button", { name: /^Idle: Project 1, session_1_2$/u })
    .click();
  await expect(page).toHaveURL(/\/s\/session_1_2$/u);
  await page.keyboard.press("ControlOrMeta+[");
  await expect(page).toHaveURL(/\/p\/project_1$/u);
  await page.keyboard.press("ControlOrMeta+[");
  await expect(page).toHaveURL(/\/w\/container_0$/u);
  await page.keyboard.press("ControlOrMeta+]");
  await expect(page).toHaveURL(/\/p\/project_1$/u);
  await page.goForward();
  await expect(page).toHaveURL(/\/s\/session_1_2$/u);
  await page.goBack();
  await expect(title(page, "Project 1")).toBeVisible();
  await page.goto("/s/session_missing");
  await expect(
    page.getByText("This Session isn’t on this Node."),
  ).toBeVisible();
  await page.goto("/nowhere");
  await page.getByRole("button", { exact: true, name: "Go home" }).click();
  await expect(title(page, "Home")).toBeVisible();
  expect(errors).toEqual([]);
});

test("@desktop the scope switcher and launcher move by route", async ({
  page,
}) => {
  const errors = await open(page);
  await page.goto("/");
  await page
    .getByRole("button", { name: "Workspace: All Workspaces. Switch" })
    .click();
  await page.getByRole("menuitem", { name: "Workspace 1" }).click();
  await expect(page).toHaveURL(/\/w\/container_1$/u);
  await expect(
    page.getByRole("button", { name: "Workspace: Workspace 1. Switch" }),
  ).toBeVisible();
  await page
    .getByRole("button", { exact: true, name: "Needs attention, 5" })
    .click();
  await expect(page).toHaveURL(/\/attention$/u);
  await page.keyboard.press("3");
  await expect(page).toHaveURL(/\/sessions$/u);
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/\/$/u);
  expect(errors).toEqual([]);
});

test("@desktop pagination pages through the rows that fit, by URL and keys", async ({
  page,
}) => {
  const errors = await open(page);
  await page.setViewportSize({ height: 760, width: 1600 });
  await page.goto("/sessions");
  const pages = page.getByRole("navigation", { name: "Sessions pages" });
  await expect(pages.getByRole("status")).toHaveText(/^1–\d+ of 18$/u);
  const first = (await pages.getByRole("status").textContent()) ?? "";
  const size = Number(/–(\d+)/u.exec(first)?.[1]);
  expect(size).toBeGreaterThanOrEqual(3);
  await expect(
    pages.getByRole("button", { name: "Previous page" }),
  ).toBeDisabled();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("]");
  await expect(page).toHaveURL(/\/sessions\?page=2$/u);
  await expect(pages.getByRole("status")).toHaveText(
    `${String(size + 1)}–${String(Math.min(18, size * 2))} of 18`,
  );
  await pages.getByRole("button", { name: "Previous page" }).click();
  await expect(page).toHaveURL(/\/sessions$/u);
  await page
    .getByRole("button", { exact: true, name: "Needs attention" })
    .click();
  await expect(page).toHaveURL(/\/sessions\?state=attention$/u);
  await expect(
    page.getByRole("button", { name: "Needs attention", pressed: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Needs attention pages" })
      .getByRole("status"),
  ).toHaveText(/^1–\d+ of 5$/u);
  await page.goto("/sessions?page=99");
  await expect(pages.getByRole("status")).toHaveText(/ of 18$/u);
  await expect(pages.getByRole("button", { name: "Next page" })).toBeDisabled();
  expect(errors).toEqual([]);
});

test("@desktop a slow Node shows one starting line, then the routes", async ({
  page,
}) => {
  const errors = await open(page, {
    start: [{ state: "starting" }],
    status: [
      { state: "starting" },
      { state: "starting" },
      { state: "starting" },
      READY,
    ],
  });
  await page.goto("/attention");
  await expect(page.getByText("Starting Maia…")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 1, name: "Needs attention" }),
  ).toBeVisible({ timeout: 10_000 });
  const lifecycle = await page.evaluate(
    () =>
      (Reflect.get(globalThis, "__LIFECYCLE__") as { calls: string[] }).calls,
  );
  expect(lifecycle).toEqual(["status", "start", "status", "status", "status"]);
  expect(errors).toEqual([]);
});

test("@desktop a Node that will not start offers one Start Maia action", async ({
  page,
}) => {
  const errors = await open(page, {
    start: [{ reason: "spawn_failed", state: "failed" }, READY],
    status: [{ reason: "node_not_running", state: "unavailable" }],
  });
  await page.goto("/");
  await expect(page.getByText("Maia isn’t running.")).toBeVisible();
  await page.getByRole("button", { exact: true, name: "Start Maia" }).click();
  await expect(title(page, "Home")).toBeVisible();
  const lifecycle = await page.evaluate(
    () =>
      (Reflect.get(globalThis, "__LIFECYCLE__") as { calls: string[] }).calls,
  );
  expect(lifecycle).toEqual(["status", "start", "status", "start"]);
  expect(errors).toEqual([]);
});

/**
 * Waits until no ancestor of the `role` element still hides it: a web modal
 * mounts hidden and shows on its next effect.
 */
const shown = (page: Page, role: string) =>
  page.waitForFunction((target) => {
    const ancestors = (element: Element | null): Element[] =>
      element === null ? [] : [element, ...ancestors(element.parentElement)];
    const element = document.querySelector(`[role="${target}"]`);
    return (
      element !== null &&
      ancestors(element).every(
        (ancestor) => getComputedStyle(ancestor).opacity !== "0",
      )
    );
  }, role);

/** Overlays and boot states, saved when capturing for review. */
SIZES.forEach((size) => {
  test(`@desktop capture overlays and boot states at ${size.name}`, async ({
    page,
  }) => {
    test.skip(capture === undefined, "Captures run only for design review.");
    const directory = capture ?? "";
    await mkdir(directory, { recursive: true });
    await open(page, {
      start: [{ state: "starting" }, READY],
      status: [
        { state: "starting" },
        { reason: "node_not_running", state: "unavailable" },
      ],
    });
    await page.setViewportSize({ height: size.height, width: size.width });
    const shot = (name: string) =>
      page.screenshot({ path: `${directory}/${name}-${size.name}-light.png` });
    await page.goto("/");
    await expect(page.getByText("Starting Maia…")).toBeVisible();
    await shot("boot-starting");
    await expect(page.getByText("Maia isn’t running.")).toBeVisible();
    await shot("boot-stopped");
    await page.getByRole("button", { exact: true, name: "Start Maia" }).click();
    await expect(title(page, "Home")).toBeVisible();
    await page
      .getByRole("button", { name: "Workspace: All Workspaces. Switch" })
      .click();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    await shown(page, "menu");
    await shot("scope-menu");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+k");
    await page
      .getByRole("dialog", { name: "Launcher" })
      .getByRole("textbox")
      .fill("Project 1");
    await shot("launcher");
    await page.keyboard.press("Escape");
    await page
      .getByRole("textbox", { name: "New Session task" })
      .fill("Fix the login redirect");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "New Session" }),
    ).toBeVisible();
    await shot("new-session");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+k");
    await page
      .getByRole("dialog", { name: "Launcher" })
      .getByRole("textbox")
      .fill("session_1_0");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { exact: true, name: "Questions" }).click();
    await expect(page.getByRole("dialog", { name: "Questions" })).toBeVisible();
    await shot("questions");
  });
});
