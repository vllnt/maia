import { writeFile } from "node:fs/promises";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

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

const runSequentially = async <TValue>(
  values: readonly TValue[],
  run: (value: TValue) => Promise<void>,
): Promise<void> =>
  values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await run(value);
  }, Promise.resolve());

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

const stageTextMessage = async (page: Page, body: string): Promise<void> => {
  await page.getByRole("textbox", { name: "Message Pi" }).fill(body);
  await page.getByRole("button", { name: "Review message" }).click();
};

const expectFocusInside = async (dialog: Locator): Promise<void> => {
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
};

test("@desktop system appearance survives responsive resize", async ({
  page,
}) => {
  await page.goto("/");
  const surface = page.getByRole("heading", { exact: true, name: "Maia" });
  const background = () =>
    surface.evaluate((element) => getComputedStyle(element).color);
  const wideLight = await background();
  await page.setViewportSize({ height: 844, width: 390 });
  await expect.poll(background).toBe(wideLight);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(background).not.toBe(wideLight);
  const compactDark = await background();
  await page.setViewportSize({ height: 960, width: 1440 });
  await expect.poll(background).toBe(compactDark);
});

test("@desktop opens the text-first managed request surface", async ({
  page,
}, testInfo) => {
  const signals = observeBrowser(page);
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Maia" })).toBeVisible();
  await expect(page.getByText(/No microphone needed/u)).toBeVisible();
  await expect(
    page.getByText("Managed text unavailable on this platform"),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message Pi" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(page.getByText("Node unavailable")).toBeVisible();
  await expect(
    page.getByText(/Authoritative Workspace context is required/u),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message Pi" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start microphone" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start microphone" }).locator("svg"),
  ).toHaveAttribute("aria-hidden", "true");
  await expect(
    page.getByRole("button", { name: "Review message" }).locator("svg"),
  ).toHaveAttribute("aria-hidden", "true");
  await expect(
    page.getByRole("button", { name: "Mute spoken feedback" }),
  ).toBeVisible();
  await expect(
    page.getByText("Voice unavailable", { exact: true }),
  ).toBeVisible();

  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("desktop-text-first.png"),
  });
  await expectAccessible(page);
  expectCleanBrowser(signals);
});

test("@desktop text input requires exact confirmation and fails closed", async ({
  page,
}) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  const body = "Summarize the current task without changing files.";

  await stageTextMessage(page, body);
  const dialog = page.getByRole("dialog", { name: "Confirm Pi message" });
  await expect(dialog).toBeVisible();
  await expectFocusInside(dialog);
  await expect(dialog).toContainText(body);
  await expect(dialog).toContainText(
    "The authenticated Pi relay is not release-qualified.",
  );
  await expect(page.locator('[aria-label="Message Pi"]')).toHaveValue("");
  await expect(page.getByRole("textbox", { name: "Message Pi" })).toHaveCount(
    0,
  );
  const confirm = dialog.getByRole("button", {
    name: /Preparing…|Confirm send/u,
  });
  await expect(confirm).toBeDisabled();
  await page.keyboard.press("Tab");
  await expectFocusInside(dialog);
  await page.keyboard.press("Shift+Tab");
  await expectFocusInside(dialog);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[aria-label="Message Pi"]')).toBeFocused();
  expectCleanBrowser(signals);
});

test("@mobile preserves voice and no-microphone text operation", async ({
  page,
}) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Maia" })).toBeVisible();
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(
    page.getByText(/Authoritative Workspace context is required/u),
  ).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message Pi" });
  const dock = page.getByLabel("Voice controls");
  await expect(composer).toBeVisible();
  await expect(dock).toBeVisible();
  const [composerBox, dockBox, viewport] = await Promise.all([
    composer.boundingBox(),
    dock.boundingBox(),
    page.evaluate(() => ({
      innerWidth: globalThis.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    })),
  ]);
  expect(composerBox).not.toBeNull();
  expect(dockBox).not.toBeNull();
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.innerWidth);
  expect(
    Math.abs(
      (dockBox?.x ?? 0) + (dockBox?.width ?? 0) / 2 - viewport.innerWidth / 2,
    ),
  ).toBeLessThanOrEqual(1);
  expect(composerBox?.y ?? 0).toBeGreaterThan(
    (dockBox?.y ?? 0) + (dockBox?.height ?? 0),
  );
  await expect(
    page.getByRole("button", { name: "Start microphone" }),
  ).toBeDisabled();
  await expect(
    page.getByText("Voice unavailable", { exact: true }),
  ).toBeVisible();
  await stageTextMessage(page, "Draft a concise status update.");
  await expect(
    page.getByRole("dialog", { name: "Confirm Pi message" }),
  ).toBeVisible();
  await expectAccessible(page);
  expectCleanBrowser(signals);
});

test("@mobile landscape keeps the hands-free dock visible", async ({
  page,
}) => {
  await page.setViewportSize({ height: 390, width: 844 });
  const signals = observeBrowser(page);
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  const heading = page.getByRole("heading", { name: "Maia" });
  const composer = page.getByRole("textbox", { name: "Message Pi" });
  const dock = page.getByLabel("Voice controls");
  await expect(heading).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(dock).toBeVisible();
  const metrics = await page.evaluate(() => {
    const voiceDock = document.querySelector('[aria-label="Voice controls"]');
    if (!(voiceDock instanceof HTMLElement))
      throw new Error("Voice controls are unavailable.");
    const bounds = voiceDock.getBoundingClientRect();
    return {
      bottom: bounds.bottom,
      innerHeight: globalThis.innerHeight,
      innerWidth: globalThis.innerWidth,
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
  expect(metrics.bottom).toBeLessThanOrEqual(metrics.innerHeight);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);

  await stageTextMessage(page, "x".repeat(4096));
  const dialog = page.getByRole("dialog", { name: "Confirm Pi message" });
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(dialog).toBeVisible();
  await expect(cancel).toBeVisible();
  const [confirmationTitleBounds, cancelBounds] = await Promise.all([
    dialog.getByRole("heading", { name: "Send to Pi?" }).boundingBox(),
    cancel.boundingBox(),
  ]);
  expect(confirmationTitleBounds).not.toBeNull();
  expect(cancelBounds).not.toBeNull();
  expect(confirmationTitleBounds?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect(
    (cancelBounds?.y ?? 0) + (cancelBounds?.height ?? metrics.innerHeight + 1),
  ).toBeLessThanOrEqual(metrics.innerHeight);
  const exactMessage = dialog.getByLabel("Exact Pi message");
  const bodyScroll = await exactMessage.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(bodyScroll.scrollHeight).toBeGreaterThan(bodyScroll.clientHeight);
  await expectAccessible(page);
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  expectCleanBrowser(signals);
});

test("@desktop text admission remains bounded before confirmation", async ({
  page,
}) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  const input = page.getByRole("textbox", { name: "Message Pi" });
  const body = "Review this exact message. ".repeat(200).slice(0, 4096);
  await input.fill(`${body}ignored`);
  await expect(input).toHaveValue(body);
  await page.getByRole("button", { name: "Review message" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm Pi message" });
  await expect(dialog).toBeVisible();
  const message = dialog.getByLabel("Exact Pi message");
  expect(await message.textContent()).toBe(body);
  const scroll = await message.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return {
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
    };
  });
  expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
  expect(scroll.scrollTop).toBeGreaterThan(0);
  expect(scroll.scrollTop + scroll.clientHeight).toBeGreaterThanOrEqual(
    scroll.scrollHeight - 1,
  );
  expectCleanBrowser(signals);
});

test("@desktop text confirmation retains raw headless timing samples", async ({
  page,
}, testInfo) => {
  const signals = observeBrowser(page);
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  const samples: number[] = [];
  await runSequentially(
    Array.from({ length: 20 }, (_, index) => index),
    async (index) => {
      const startedAt = await page.evaluate(() => performance.now());
      await stageTextMessage(page, `Message ${String(index + 1)}`);
      const dialog = page.getByRole("dialog", { name: "Confirm Pi message" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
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
    testInfo.outputPath("voice-confirmation-metrics.json"),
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
  await expect(page.getByRole("heading", { name: "Maia" })).toBeVisible();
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
  await expect(page.getByRole("heading", { name: "Maia" })).toBeVisible();
  expect(await readLargestContentfulPaint(page)).toBeGreaterThan(2500);
});
