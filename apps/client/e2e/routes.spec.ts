import { mkdir } from "node:fs/promises";
import process from "node:process";

import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import { installCockpitFixture, SMALL_FIXTURE } from "./cockpit-fixture";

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
  { heading: "Session", name: "session", path: "/s/session_1_0" },
  { heading: "Needs attention", name: "attention", path: "/attention" },
  { heading: "Sessions", name: "sessions", path: "/sessions" },
  { heading: "Sessions", name: "sessions-page-2", path: "/sessions?page=2" },
  { heading: "Nodes", name: "nodes", path: "/nodes" },
  { heading: "Get started", name: "start", path: "/start" },
  { heading: "Settings", name: "settings", path: "/settings" },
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
