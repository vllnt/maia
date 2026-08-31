import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { documentationPages } from "../lib/content-catalog";
import { llmsText } from "../lib/llms-text";
import { referrerPolicy, securityHeaders } from "../lib/security-headers";

const routes = [
  "/",
  "/docs",
  "/docs/cli",
  "/docs/concepts",
  "/docs/getting-started",
  "/docs/node",
  "/docs/protocol",
  "/docs/sdk",
  "/docs/surfaces",
] as const;

const titles: Record<(typeof routes)[number], RegExp> = {
  "/": /Maia OS/u,
  "/docs": /Docs/u,
  "/docs/cli": /CLI/u,
  "/docs/concepts": /Concepts/u,
  "/docs/getting-started": /Getting started/u,
  "/docs/node": /Node/u,
  "/docs/protocol": /Protocol/u,
  "/docs/sdk": /SDK/u,
  "/docs/surfaces": /Product Surfaces/u,
};

const headerMap = new Map(
  securityHeaders.map((header) => [header.key, header.value]),
);

const expectNoAxeViolations = async (page: Page) => {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(results.violations).toEqual([]);
};

const expectNoStaticAlerts = async (page: Page) => {
  const alerts = page.getByRole("alert");
  const alertCount = await alerts.count();
  await Promise.all(
    Array.from({ length: alertCount }, (_unused, index) =>
      expect(alerts.nth(index)).toHaveText(""),
    ),
  );
};

const staticNotices: Partial<Record<(typeof routes)[number], string>> = {
  "/": "Architecture-phase software",
  "/docs/cli": "Not a command grammar",
  "/docs/concepts": "This page is a public summary",
  "/docs/getting-started": "Not a product onboarding flow",
  "/docs/node": "source-implemented local-process foundation",
  "/docs/protocol": "Bootstrap identifier",
  "/docs/sdk": "Not a second grammar",
  "/docs/surfaces": "No surface is enabled",
};

routes.forEach((route) => {
  test(`renders ${route} without axe violations`, async ({ page }) => {
    const response = await page.goto(route);
    expect(response?.ok()).toBeTruthy();
    await expect(page.locator("h1")).toContainText(titles[route]);
    await expect(page.locator("main#main")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Skip to content" }),
    ).toHaveCount(1);
    const notice = staticNotices[route];
    if (notice !== undefined) {
      await expect(page.getByRole("complementary")).toContainText(notice);
    }
    await expectNoStaticAlerts(page);
    await expectNoAxeViolations(page);
  });
});

test.describe("mobile viewport", () => {
  test.use({
    hasTouch: true,
    viewport: { height: 844, width: 390 },
  });

  (["/", "/docs", "/docs/getting-started"] as const).forEach((route) => {
    test(`mobile ${route} has no axe violations`, async ({ page }) => {
      const response = await page.goto(route);
      expect(response?.ok()).toBeTruthy();
      await expect(page.locator("h1")).toContainText(titles[route]);
      await expectNoAxeViolations(page);
    });
  });
});

test.describe("dark scheme", () => {
  test.use({ colorScheme: "dark" });

  (["/", "/docs"] as const).forEach((route) => {
    test(`dark ${route} has no axe violations`, async ({ page }) => {
      const response = await page.goto(route);
      expect(response?.ok()).toBeTruthy();
      await expect(page.locator("h1")).toContainText(titles[route]);
      await expectNoAxeViolations(page);
    });
  });
});

test("home states the foundation chain and complete callable set", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Maia OS" })).toBeVisible();
  await expect(page.getByText("maia-node")).toBeVisible();
  await expect(page.getByText("@maiaos/sdk", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Callable source foundation" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Blocked source candidates" }),
  ).toBeVisible();
  await expect(page.getByText("maia session events")).toBeVisible();
  await expect(page.getByText("maia receipt show")).toBeVisible();
  await expect(page.getByText("maia receipt list")).toBeVisible();
  await expect(
    page.getByText("planned", { exact: true }).first(),
  ).toBeVisible();
});

test("docs index links every public section", async ({ page }) => {
  await page.goto("/docs");
  await expect(
    page.getByRole("link", { name: "Concepts" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Getting started" }).first(),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Node" }).first()).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Protocol" }).first(),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "SDK" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "CLI" }).first()).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Product Surfaces" }).first(),
  ).toBeVisible();
});

test("unknown routes render the 404 page", async ({ page }) => {
  const response = await page.goto("/missing-public-route");
  expect(response?.status()).toBe(404);
  await expect(page.locator("h1")).toContainText("Page not found");
  await expect(
    page.getByRole("link", { name: "Open the docs index" }),
  ).toBeVisible();
  await expectNoAxeViolations(page);
});

test("robots, sitemap, and llms routes match the catalog", async ({
  request,
}) => {
  const robots = await request.get("/robots.txt");
  expect(robots.ok()).toBeTruthy();
  expect(await robots.text()).toContain(
    "Sitemap: https://maia-os.vllnt.com/sitemap.xml",
  );

  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.ok()).toBeTruthy();
  const sitemapBody = await sitemap.text();
  expect(sitemapBody).toContain("https://maia-os.vllnt.com/");
  expect(sitemapBody).toContain("https://maia-os.vllnt.com/docs");
  documentationPages.forEach((page) => {
    expect(sitemapBody).toContain(`https://maia-os.vllnt.com${page.href}`);
  });

  const llms = await request.get("/llms.txt");
  expect(llms.ok()).toBeTruthy();
  expect(llms.headers()["content-type"] ?? "").toMatch(/text\/plain/u);
  expect(await llms.text()).toBe(llmsText);
});

test("runtime security headers match the declared policy", async ({
  request,
}) => {
  const response = await request.get("/");
  expect(response.ok()).toBeTruthy();
  const headers = response.headers();
  expect(headers["referrer-policy"]).toBe(referrerPolicy);
  expect(headers["strict-transport-security"]).toBe(
    headerMap.get("Strict-Transport-Security"),
  );
  expect(headers["strict-transport-security"] ?? "").not.toContain("preload");
  expect(headers["content-security-policy"]).toBe(
    headerMap.get("Content-Security-Policy"),
  );
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
});
