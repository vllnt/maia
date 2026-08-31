import { writeFile } from "node:fs/promises";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

type BrowserSignals = {
  consoleErrors: string[];
  pageErrors: string[];
  requestFailures: string[];
};

const observeBrowser = (page: Page): BrowserSignals => {
  const signals: BrowserSignals = {
    consoleErrors: [],
    pageErrors: [],
    requestFailures: [],
  };
  page.on("console", (message) => {
    if (message.type() === "error") signals.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => signals.pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    signals.requestFailures.push(`${request.method()} ${request.url()}`);
  });
  return signals;
};

const expectCleanBrowser = (signals: BrowserSignals): void => {
  expect(signals.consoleErrors).toEqual([]);
  expect(signals.pageErrors).toEqual([]);
  expect(signals.requestFailures).toEqual([]);
};

const expectAccessible = async (page: Page): Promise<void> => {
  const accessibility = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(accessibility.violations).toEqual([]);
};

const compactChromeHeight = 32;

const readBackgroundLuminance = async (
  locator: ReturnType<Page["getByLabel"]>,
): Promise<number> =>
  locator.evaluate((element) => {
    const background = globalThis.getComputedStyle(element).backgroundColor;
    const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/u.exec(background);
    if (match === null)
      throw new Error(`Unparsed background color: ${background}`);
    const red = Number(match[1]);
    const green = Number(match[2]);
    const blue = Number(match[3]);
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  });

const expectCompactControl = async (
  locator: ReturnType<Page["getByRole"]>,
): Promise<void> => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height).toBeGreaterThan(0);
  expect(box?.height).toBeLessThanOrEqual(compactChromeHeight);
};

const runSequentially = async <TValue>(
  values: readonly TValue[],
  run: (value: TValue) => Promise<void>,
): Promise<void> =>
  values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await run(value);
  }, Promise.resolve());

const dispatchAppShortcut = async (
  page: Page,
  key: string,
  shiftKey = false,
): Promise<void> => {
  await page.evaluate(
    ({ shortcutKey, withShift }) => {
      globalThis.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: shortcutKey,
          metaKey: true,
          shiftKey: withShift,
        }),
      );
    },
    { shortcutKey: key, withShift: shiftKey },
  );
};

const readLargestContentfulPaint = async (page: Page): Promise<number> =>
  page.evaluate(async () => {
    if (
      !PerformanceObserver.supportedEntryTypes.includes(
        "largest-contentful-paint",
      )
    )
      throw new Error("LCP is unavailable.");
    return new Promise<number>((resolve, reject) => {
      const observer = new PerformanceObserver((entries) => {
        const entry = entries.getEntries().at(-1);
        if (entry === undefined) return;
        observer.disconnect();
        resolve(entry.startTime);
      });
      observer.observe({ buffered: true, type: "largest-contentful-paint" });
      globalThis.setTimeout(() => {
        const entry = observer.takeRecords().at(-1);
        observer.disconnect();
        if (entry === undefined)
          reject(new Error("No LCP entry was delivered."));
        else resolve(entry.startTime);
      }, 5000);
    });
  });

test("@desktop terminal-first window keeps permanent chrome to one compact strip", async ({
  page,
}, testInfo) => {
  const signals = observeBrowser(page);
  await page.goto("/");

  await expect(page.getByLabel("Main workbench")).toBeVisible();
  await expect(page.getByText("UI prototype")).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByLabel("Workspace inspector")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(
    page.getByRole("tab", { exact: true, name: "Terminal 1" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Maia workspace ID")).toHaveCount(0);
  await expect(page.getByLabel("Terminal 1 terminal workspace")).toContainText(
    "Attach the latest terminal or create one on the running Maia node.",
  );
  await expect(page.getByLabel("Terminal 1 terminal workspace")).toContainText(
    "Live terminal transport is unavailable in this browser preview.",
  );
  await expect(
    page.getByText("synthetic fixture", { exact: false }),
  ).toHaveCount(0);

  const strip = page.getByLabel("Workspace tab strip");
  const terminal = page.getByLabel("Terminal 1 terminal workspace");
  const stripBox = await strip.boundingBox();
  const terminalBox = await terminal.boundingBox();
  const viewport = page.viewportSize();
  expect(stripBox).not.toBeNull();
  expect(terminalBox).not.toBeNull();
  expect(stripBox?.height).toBeGreaterThan(0);
  expect(stripBox?.height).toBeLessThanOrEqual(compactChromeHeight);
  expect(await readBackgroundLuminance(strip)).toBeLessThan(0.2);
  expect((terminalBox?.height ?? 0) / (viewport?.height ?? 1)).toBeGreaterThan(
    0.88,
  );
  await expectCompactControl(
    page.getByRole("button", { name: "Attach latest" }),
  );
  await expectCompactControl(
    page.getByRole("button", { name: "Create terminal" }),
  );
  await expectCompactControl(page.getByRole("button", { name: "Advanced" }));

  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("desktop-terminal-first.png"),
  });

  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByLabel("Maia workspace ID")).toBeVisible();
  await expectAccessible(page);
  expectCleanBrowser(signals);
});

test("@desktop terminal shortcuts create, navigate, split, close, and toggle overlays", async ({
  page,
}) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  await expect(page.getByLabel("Main workbench")).toBeVisible();

  await dispatchAppShortcut(page, "t");
  await expect(
    page.getByRole("tab", { exact: true, name: "Terminal 2" }),
  ).toHaveAttribute("aria-selected", "true");
  await dispatchAppShortcut(page, "[", true);
  await expect(
    page.getByRole("tab", { exact: true, name: "Terminal 1" }),
  ).toHaveAttribute("aria-selected", "true");
  await dispatchAppShortcut(page, "]", true);
  await expect(
    page.getByRole("tab", { exact: true, name: "Terminal 2" }),
  ).toHaveAttribute("aria-selected", "true");

  await dispatchAppShortcut(page, "\\");
  await expect(page.getByLabel("Workspace pane-2")).toBeVisible();
  await dispatchAppShortcut(page, "j");
  await dispatchAppShortcut(page, "t");
  await expect(
    page
      .getByLabel("Tabs in pane-1")
      .getByRole("tab", { exact: true, name: "Terminal 4" }),
  ).toBeVisible();
  await dispatchAppShortcut(page, "w");

  await dispatchAppShortcut(page, "b");
  await expect(page.getByLabel("Keyboard shortcuts overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Keyboard shortcuts overlay")).toHaveCount(0);
  await dispatchAppShortcut(page, "i");
  await expect(page.getByLabel("Terminal inspector overlay")).toContainText(
    "Transport presence does not verify",
  );
  await expect(
    page
      .getByLabel("Terminal inspector overlay")
      .getByText("synthetic fixture", {
        exact: false,
      }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await dispatchAppShortcut(page, "k");
  await expect(
    page.getByRole("dialog", { name: "Command launcher" }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "Search commands" }).press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Command launcher" }),
  ).toHaveCount(0);

  await dispatchAppShortcut(page, "j");
  await dispatchAppShortcut(page, "w");
  await expect(page.getByLabel("Workspace pane-2")).toHaveCount(0);
  expectCleanBrowser(signals);
});

test("@mobile keeps cross-device navigation and a fail-closed terminal surface", async ({
  page,
}) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Work" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await page.getByRole("tab", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Review" })).toBeVisible();
  await page.getByRole("tab", { name: "Terminal" }).click();
  await expect(page.getByText("Terminal not attached")).toBeVisible();
  await expect(
    page.getByText("browser preview", { exact: false }),
  ).toBeVisible();
  await expectAccessible(page);
  expectCleanBrowser(signals);
});

test("@desktop compact tab controls retain keyboard semantics and hard bounds", async ({
  page,
}) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  const create = page.getByRole("button", { name: "New terminal in pane-1" });
  await create.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Terminal 2" })).toBeVisible();
  await runSequentially(
    Array.from({ length: 14 }, (_, index) => index + 3),
    async () => create.click(),
  );
  await expect(create).toBeDisabled();
  await expect(page.getByRole("tab")).toHaveCount(16);
  await page.getByRole("tab", { name: "Terminal 16" }).focus();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("tab", { name: "Terminal 16" })).toHaveCount(0);
  await expect(create).toBeEnabled();
  await expectAccessible(page);
  expectCleanBrowser(signals);
});

test("@desktop terminal keyboard interactions retain raw headless timing samples", async ({
  page,
}, testInfo) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  const samples: number[] = [];
  await runSequentially(
    Array.from({ length: 20 }, (_, index) => index),
    async (index) => {
      const terminalLabel = `Terminal ${String(index + 2)}`;
      const startedAt = await page.evaluate(() => performance.now());
      await dispatchAppShortcut(page, "t");
      await expect(
        page.getByRole("tab", { exact: true, name: terminalLabel }),
      ).toBeVisible();
      await dispatchAppShortcut(page, "w");
      await expect(
        page.getByRole("tab", { exact: true, name: terminalLabel }),
      ).toHaveCount(0);
      samples.push((await page.evaluate(() => performance.now())) - startedAt);
    },
  );
  const ordered = [...samples].sort((left, right) => left - right);
  const metrics = {
    diagnosticOnly: true,
    maximumMs: ordered.at(-1),
    p99Ms: ordered[Math.ceil(ordered.length * 0.99) - 1],
    samples,
  };
  await writeFile(
    testInfo.outputPath("terminal-interaction-metrics.json"),
    JSON.stringify(metrics, undefined, 2),
  );
  expect(metrics.maximumMs).toBeLessThan(2500);
  expectCleanBrowser(signals);
});

test("@desktop exported client stays within initial browser budgets", async ({
  page,
}, testInfo) => {
  const signals = observeBrowser(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.getByLabel("Main workbench")).toBeVisible();
  const largestContentfulPaintMs = await readLargestContentfulPaint(page);
  const metrics = await page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    const memory = (
      performance as Performance & { memory?: { usedJSHeapSize: number } }
    ).memory;
    if (navigation === undefined || memory === undefined)
      throw new Error("Required Chromium metrics are unavailable.");
    const resources = performance.getEntriesByType(
      "resource",
    ) as PerformanceResourceTiming[];
    return {
      domInteractiveMs: navigation.domInteractive,
      requestCount: resources.length + 1,
      transferredBytes:
        navigation.transferSize +
        resources.reduce((total, resource) => total + resource.transferSize, 0),
      usedJSHeapBytes: memory.usedJSHeapSize,
    };
  });
  const browserMetrics = { ...metrics, largestContentfulPaintMs };
  await writeFile(
    testInfo.outputPath("browser-metrics.json"),
    JSON.stringify(browserMetrics, undefined, 2),
  );
  expect(browserMetrics.domInteractiveMs).toBeLessThanOrEqual(2500);
  expect(browserMetrics.largestContentfulPaintMs).toBeLessThanOrEqual(2500);
  expect(browserMetrics.requestCount).toBeLessThanOrEqual(10);
  expect(browserMetrics.transferredBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
  expect(browserMetrics.usedJSHeapBytes).toBeLessThanOrEqual(100 * 1024 * 1024);
  expectCleanBrowser(signals);
});

test("@desktop LCP calibration detects delayed exported JavaScript", async ({
  page,
}) => {
  await page.route("**/_expo/static/js/web/entry-*.js", async (route) => {
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 2700);
    });
    await route.continue();
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.getByLabel("Main workbench")).toBeVisible();
  expect(await readLargestContentfulPaint(page)).toBeGreaterThan(2500);
});
