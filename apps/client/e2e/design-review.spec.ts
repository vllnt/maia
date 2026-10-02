import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import { installCockpitFixture, SMALL_FIXTURE } from "./cockpit-fixture";

/**
 * Captures the cockpit at the Pencil reference sizes and, when the owner's
 * rendered references are present, a side-by-side comparison. The
 * references live outside the repository; without them the journey still
 * runs and skips the comparison.
 */
const OUTPUT = resolve(
  process.env.MAIA_DESIGN_SCREENSHOTS ?? "../../.artifacts/design-screenshots",
);
const REFERENCES = resolve("../../../../resume/design/png");

const desktop = { height: 960, width: 1600 } as const;
const mobile = { height: 844, width: 390 } as const;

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

const reference = (name: string) => {
  try {
    return readFileSync(`${REFERENCES}/${name}.png`).toString("base64");
  } catch {
    return;
  }
};

/** Our capture beside the reference, at the same scale, in one image. */
const compare = async (page: Page, name: string, capture: Buffer) => {
  const expected = reference(name);
  if (expected === undefined) return;
  const size = page.viewportSize() ?? desktop;
  const comparison = await page.context().newPage();
  await comparison.setViewportSize({
    height: size.height + 40,
    width: size.width * 2 + 24,
  });
  await comparison.setContent(
    `<body style="margin:0;display:flex;gap:24px;font:12px sans-serif;background:#ddd">
      <figure style="margin:0"><figcaption>Pencil reference</figcaption><img src="data:image/png;base64,${expected}" width="${String(size.width)}"></figure>
      <figure style="margin:0"><figcaption>Maia client</figcaption><img src="data:image/png;base64,${capture.toString("base64")}" width="${String(size.width)}"></figure>
    </body>`,
  );
  await comparison.screenshot({
    fullPage: true,
    path: `${OUTPUT}/${name}-comparison.png`,
  });
  await comparison.close();
};

const capture = async (page: Page, name: string) => {
  const image = await page.screenshot({ path: `${OUTPUT}/${name}.png` });
  await compare(page, name, image);
};

const open = async (page: Page, colorScheme: "dark" | "light") => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  await page.emulateMedia({ colorScheme });
  const errors = watchErrors(page);
  await page.goto("/");
  return errors;
};

const schemes = ["light", "dark"] as const;

schemes.forEach((colorScheme) => {
  const suffix = colorScheme === "light" ? "" : "-dark";

  test(`@desktop the maximized cockpit matches the Tasks and running-task designs (${colorScheme})`, async ({
    page,
  }) => {
    await page.setViewportSize(desktop);
    const errors = await open(page, colorScheme);
    const work = page.getByRole("region", { exact: true, name: "Work" });
    await expect(
      work.getByRole("group", { exact: true, name: "Needs attention" }),
    ).toBeVisible();
    await page.keyboard.press("ControlOrMeta+\\");
    await expect(
      work.getByRole("group", { name: "Sessions: 18" }),
    ).toBeVisible();
    await capture(page, `tasks-desktop${suffix}`);
    const axe = await new AxeBuilder({ page })
      .include('[aria-label="Work"]')
      .analyze();
    expect(axe.violations).toEqual([]);
    await work
      .getByRole("button", { name: /^Stalled: Project 1, session_1_0$/u })
      .click();
    const detail = page.getByRole("region", { name: "Session session_1_0" });
    await expect(detail.getByText("Seed reply 2")).toBeVisible();
    await capture(page, `running-task-desktop${suffix}`);
    const detailAxe = await new AxeBuilder({ page })
      .include('[aria-label="Work"]')
      .analyze();
    expect(detailAxe.violations).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`@mobile the Work sheet matches the Tasks and running-task designs (${colorScheme})`, async ({
    page,
  }) => {
    await page.setViewportSize(mobile);
    const errors = await open(page, colorScheme);
    await page.getByRole("button", { exact: true, name: "Work" }).click();
    const sheet = page.getByRole("dialog", { name: "Work" });
    await expect(
      sheet.getByRole("group", { exact: true, name: "Needs attention" }),
    ).toBeVisible();
    await capture(page, `tasks-mobile${suffix}`);
    const axe = await new AxeBuilder({ page })
      .include('[aria-label="Work"]')
      .analyze();
    expect(axe.violations).toEqual([]);
    await sheet
      .getByRole("button", { name: /^Stalled: Project 1, session_1_0$/u })
      .click();
    await expect(sheet.getByText("Seed reply 2")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    );
    expect(overflow).toBe(false);
    await capture(page, `running-task-mobile${suffix}`);
    expect(errors).toEqual([]);
  });
});
