import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { documentationPages } from "../lib/content-catalog";
import { llmsText } from "../lib/llms-text";
import { publicPages } from "../lib/page-catalog";
import { referrerPolicy, securityHeaders } from "../lib/security-headers";
import { siteOrigin } from "../lib/site-config";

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
  "/docs": /Documentation/u,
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
  "/": "Coming soon",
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
    await expect(page.locator("h1")).toHaveCount(1);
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
      const repositoryLink = page
        .getByRole("link", {
          name: /GitHub\. Star count unavailable while the repository is private\./u,
        })
        .first();
      const repositoryLinkBox = await repositoryLink.boundingBox();
      expect(repositoryLinkBox?.height).toBeGreaterThanOrEqual(44);
      expect(repositoryLinkBox?.width).toBeGreaterThanOrEqual(44);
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

test("home presents a navigable and honest pre-release overview", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { exact: true, name: "Maia OS" }),
  ).toBeVisible();
  await expect(page.getByText("Coming soon").first()).toBeVisible();
  await expect(
    page.getByText("One local node for durable AI work."),
  ).toBeVisible();
  await expect(page.getByText("maia-node")).toBeVisible();
  await expect(page.getByText("@maiaos/sdk", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "One operational chain" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Repository private. Production release pending.",
    }),
  ).toBeVisible();
  await expect(page.getByText("Product surfaces")).toBeVisible();
  await expect(page.getByText("Planned", { exact: true })).toBeVisible();
  const primaryAction = page.getByRole("link", { name: "Read the docs" });
  await expect(primaryAction).toBeVisible();
  await expect(primaryAction).not.toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await expect(primaryAction).not.toHaveCSS("padding-left", "0px");
  await expect(
    page
      .getByRole("link", {
        name: /GitHub\. Star count unavailable while the repository is private\./u,
      })
      .first(),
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

publicPages.forEach((route) => {
  test(`${route.href} publishes canonical and social metadata`, async ({
    page,
  }) => {
    await page.goto(route.href);
    const canonical =
      route.href === "/" ? siteOrigin : `${siteOrigin}${route.href}`;
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      canonical,
    );
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      "content",
      canonical,
    );
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
      "content",
      "summary_large_image",
    );
  });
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
  publicPages.forEach((page) => {
    expect(sitemapBody).toContain(new URL(page.href, siteOrigin).toString());
  });
  expect(sitemapBody).not.toContain("<lastmod>");

  const llms = await request.get("/llms.txt");
  expect(llms.ok()).toBeTruthy();
  expect(llms.headers()["content-type"] ?? "").toMatch(/text\/plain/u);
  expect(await llms.text()).toBe(llmsText);
  documentationPages.forEach((page) => {
    expect(llmsText).toContain(new URL(page.href, siteOrigin).toString());
  });

  const socialImage = await request.get("/opengraph-image");
  expect(socialImage.ok()).toBeTruthy();
  expect(socialImage.headers()["content-type"] ?? "").toMatch(/image\/png/u);

  const icon = await request.get("/icon.svg");
  expect(icon.ok()).toBeTruthy();
  expect(icon.headers()["content-type"] ?? "").toMatch(/image\/svg\+xml/u);
});

test("documentation publishes article and breadcrumb structured data", async ({
  page,
}) => {
  await page.goto("/docs/concepts");
  const scripts = await page
    .locator('script[type="application/ld+json"]')
    .allTextContents();
  const structuredData = scripts.map((body) => JSON.parse(body) as unknown);
  const serialized = JSON.stringify(structuredData);
  expect(serialized).toContain('"@type":"WebSite"');
  expect(serialized).toContain('"@type":"TechArticle"');
  expect(serialized).toContain('"@type":"BreadcrumbList"');
  expect(serialized).not.toContain("SoftwareApplication");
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
