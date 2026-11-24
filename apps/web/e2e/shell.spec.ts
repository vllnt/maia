import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { type Front, startFront } from "../scripts/front.ts";
import { webPorts } from "../scripts/ports.ts";

import { pairingLink, startNode, type TestNode } from "./node.ts";
import { SEEDED, seedNode } from "./seed.ts";

/** Where the screenshots of a run land; git ignores the folder. */
const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".artifacts",
  "web",
);

const LATER = "Arrives in a later version.";

/** The fixture Project's slug: its name, lower-cased, with hyphens. */
const SLUG = "web-fixture";

type Stack = { readonly front: Front; readonly node: TestNode };

const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

/** The HTTPS front's origin is a setting of the Node, so the Node starts first and the front after it. */
const startStack = async (): Promise<Stack> => {
  const { front: frontPort, next: nextPort } = webPorts().e2e;
  const node = await startNode(`https://127.0.0.1:${String(frontPort)}`);
  try {
    await seedNode(node.client, node.root);
    const nodePort = Number(new URL(node.origin).port);
    const front = await startFront({ nextPort, nodePort, port: frontPort });
    return { front, node };
  } catch (error: unknown) {
    await node.stop();
    throw error;
  }
};

/** Collects the console errors and uncaught exceptions the page raises. */
const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

/** A fresh sign-in link for the front, as `maia panel open` prints it. */
const freshLink = () => {
  const { front, node } = stackOf();
  return pairingLink(node, front.origin);
};

const codeOf = (link: string) => new URL(link).hash.replace("#code=", "");

const sessionsHeading = (page: Page) =>
  page.getByRole("heading", { level: 2, name: "Sessions" });

const signInAgain = (page: Page) =>
  page.getByRole("heading", { name: "Sign in again" });

const sidebarOf = (page: Page) =>
  page.getByRole("complementary", { name: "Sidebar" });

const menuButton = (page: Page) => page.getByRole("button", { name: "Menu" });

const inspectorToggle = (page: Page) =>
  page.getByRole("button", { name: "Inspector" });

const inspectorPanel = (page: Page) => page.locator("#inspector");

/** The size of an element on the page, in pixels. */
const sizeOf = async (target: Locator) => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("The element is not on the page.");
  return { height: box.height, width: box.width };
};

/** The Menu button exists below the desktop breakpoint, where the sidebar starts shut. */
const isNarrow = (page: Page) => menuButton(page).isVisible();

/** Signs in with a printed code and waits for the Sessions page. */
const signIn = async (page: Page) => {
  const { front } = stackOf();
  await page.goto(`${front.origin}/#code=${codeOf(await freshLink())}`);
  await expect(sessionsHeading(page)).toBeVisible();
};

/** On a narrow screen the sidebar stays shut until the Menu button opens it. */
const openSidebar = async (page: Page) => {
  if (await isNarrow(page)) {
    await menuButton(page).click();
    await expect(sidebarOf(page)).toBeVisible();
  }
};

/** A tap on the page beside the open sidebar shuts it. */
const closeSidebar = async (page: Page) => {
  if (await isNarrow(page)) {
    await page
      .locator('[data-scrim="sidebar"]')
      .click({ position: { x: 370, y: 400 } });
    await expect(sidebarOf(page)).toBeHidden();
  }
};

const chooseTheme = async (page: Page, name: "Dark" | "Light") => {
  await openSidebar(page);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.getByRole("menuitem", { name }).click();
  await expect(page.locator("html")).toHaveClass(
    name === "Dark" ? /dark/u : /light/u,
  );
  // The toggle's menu closes when the pointer leaves it, not on a choice.
  await page.mouse.move(700, 400);
  await expect(page.getByRole("menu")).toBeHidden();
  await closeSidebar(page);
};

const setInspector = async (page: Page, open: boolean) => {
  const expanded =
    (await inspectorToggle(page).getAttribute("aria-expanded")) === "true";
  if (expanded !== open) await inspectorToggle(page).click();
  await expect(inspectorToggle(page)).toHaveAttribute(
    "aria-expanded",
    String(open),
  );
};

const shot = async (page: Page, name: string) => {
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

/** One theme, whole: no violation and a screenshot with the inspector shut, then the same with it open. */
const captureTheme = async (
  page: Page,
  project: string,
  theme: "Dark" | "Light",
) => {
  const name = `${project}-${theme.toLowerCase()}`;
  await chooseTheme(page, theme);
  await expectNoViolations(page);
  await shot(page, `${name}-inspector-closed`);
  await setInspector(page, true);
  await expectNoViolations(page);
  await shot(page, `${name}-inspector-open`);
  await setInspector(page, false);
};

test.describe("the web app on a test Node", () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    run.stack = await startStack();
  });

  test.afterAll(async () => {
    await run.stack?.front.close();
    await run.stack?.node.stop();
  });

  test("signs in with the printed code, reads the Node, starts dark and signs out", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page);
    expect(new URL(page.url()).hash).toBe("");
    await expect(page.locator("html")).toHaveClass(/dark/u);
    await expect(
      page.getByRole("main").getByText(SEEDED.session),
    ).toBeVisible();
    await openSidebar(page);
    await expect(
      page.getByRole("status", { name: "Node status: Connected" }),
    ).toBeVisible();
    await expectNoViolations(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(signInAgain(page)).toBeVisible();
    expect(errors, "console errors").toEqual([]);
  });

  test("lists the projects, operations and nodes in the sidebar, with the Sessions of a Project", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page);
    await openSidebar(page);
    const sidebar = sidebarOf(page);
    await Promise.all(
      ["projects", "operations", "nodes"].map((group) =>
        expect(
          sidebar.getByRole("button", { exact: true, name: group }),
        ).toBeVisible(),
      ),
    );
    await expect(
      sidebar.getByRole("link", { exact: true, name: SLUG }),
    ).toHaveAttribute("aria-current", "true");
    await expect(
      sidebar.getByRole("link", { name: SEEDED.session }),
    ).toBeVisible();

    const fold = sidebar.getByRole("button", { name: `Sessions of ${SLUG}` });
    await fold.click();
    await expect(
      sidebar.getByRole("link", { name: SEEDED.session }),
    ).toBeHidden();
    await fold.click();
    await expect(
      sidebar.getByRole("link", { name: SEEDED.session }),
    ).toBeVisible();
    expect(errors, "console errors").toEqual([]);
  });

  test("keeps the operations, the agents row and New Session off, each saying why", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page);
    await openSidebar(page);
    const before = page.url();
    const rows = ["routines", "inbox", "skills", "Your agents"].map((name) =>
      sidebarOf(page).getByRole("button", { exact: true, name }),
    );
    await Promise.all(
      rows.map(async (row) => {
        await expect(row).toHaveAttribute("aria-disabled", "true");
        await expect(row).toHaveAccessibleDescription(LATER);
      }),
    );
    // Playwright waits for an enabled element; the press is the point here.
    await rows[0]?.click({ force: true });
    await page
      .getByRole("button", { name: "New Session" })
      .click({ force: true });
    await expect(
      page.getByRole("button", { name: "New Session" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(page.url()).toBe(before);
    expect(errors, "console errors").toEqual([]);
  });

  test("shows the top bar, the inspector toggle and the dashed Reply… composer", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page);
    const bar = page.getByRole("banner");
    const { height } = await sizeOf(bar);
    expect(height).toBe(40);
    await expect(
      bar.getByRole("navigation", { name: "Breadcrumb" }),
    ).toContainText("Sessions");
    await expect(
      bar.getByRole("button", { name: "Session actions" }),
    ).toBeVisible();

    await expect(inspectorPanel(page)).toBeHidden();
    await expect(inspectorToggle(page)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await setInspector(page, true);
    await expect(inspectorPanel(page)).toBeVisible();
    await expect(
      inspectorPanel(page).getByRole("heading", { name: "lifecycle" }),
    ).toBeVisible();
    await expectNoViolations(page);
    await setInspector(page, false);
    await expect(inspectorPanel(page)).toBeHidden();

    const reply = page.getByPlaceholder("Reply…");
    await expect(reply).toBeVisible();
    await expect(reply).toBeDisabled();
    expect(errors, "console errors").toEqual([]);
  });

  test("lays the shell out for the screen: a 240 px sidebar on desktop, a Menu button below", async ({
    page,
  }, testInfo) => {
    const errors = collectErrors(page);
    await signIn(page);
    if (testInfo.project.name === "mobile") {
      await expect(sidebarOf(page)).toBeHidden();
      await expect(menuButton(page)).toHaveAttribute("aria-expanded", "false");
      await menuButton(page).click();
      await expect(menuButton(page)).toHaveAttribute("aria-expanded", "true");
      await expect(sidebarOf(page)).toBeVisible();
      await shot(page, "mobile-dark-sidebar-open");
      await closeSidebar(page);
      await setInspector(page, true);
      await expect(inspectorPanel(page)).toBeVisible();
    } else {
      await expect(menuButton(page)).toBeHidden();
      await expect(sidebarOf(page)).toBeVisible();
      const { width } = await sizeOf(sidebarOf(page));
      expect(width).toBe(240);
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
    expect(errors, "console errors").toEqual([]);
  });

  test("switches theme with no accessibility violation in either, and captures the shell", async ({
    page,
  }, testInfo) => {
    const errors = collectErrors(page);
    const project = testInfo.project.name;
    await signIn(page);
    await captureTheme(page, project, "Dark");
    await captureTheme(page, project, "Light");
    expect(errors, "console errors").toEqual([]);
  });

  test("signs in with the pasted link", async ({ page }) => {
    const errors = collectErrors(page);
    const { front } = stackOf();
    await page.goto(front.origin);
    await expect(signInAgain(page)).toBeVisible();
    await page.getByLabel("Sign-in link or code").fill(await freshLink());
    await page.getByRole("button", { exact: true, name: "Sign in" }).click();
    await expect(sessionsHeading(page)).toBeVisible();
    await expect(
      page.getByRole("main").getByText(SEEDED.session),
    ).toBeVisible();
    expect(errors, "console errors").toEqual([]);
  });
});
