import { expect, type Locator, type Page, test } from "@playwright/test";

import { operationOf } from "../../../codex/faked.ts";
import { layNodeStatus } from "../../../codex/faked/lay.ts";
import { idOf } from "../../../seed/seed.ts";
import { expectLayoutHolds } from "../../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  openRail,
  projectUrl,
  seededOf,
  shotOf,
  showPanel,
  sidebar,
  THEMES,
  urlOf,
  watchPage,
} from "../../layout/shell.ts";

import { AT, tabPanel } from "./tab-steps.ts";

/**
 * The Session tab's resource meters and context breakdown, with the host's
 * readings laid over `node.status`: they expand, share their readings and
 * visibility with the sidebar's machine health, and hold the layout in both
 * themes.
 */

const meters = (parent: Locator) =>
  parent.getByRole("region", { name: "Resource meters" });
const expectFigures = async (parent: Locator) => {
  await Promise.all(
    (
      [
        ["CPU", "5%"],
        ["Memory", "24.7 GiB / 62.4 GiB"],
        ["Disk", "839 GiB / 1.50 TiB"],
      ] as const
    ).map(async ([label, value]) => {
      await expect(
        meters(parent).getByRole("meter", { name: label }),
      ).toHaveAttribute("aria-valuetext", value);
      await expect(
        meters(parent).getByText(value, { exact: true }),
      ).toBeVisible();
    }),
  );
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "the Session tab's resource meters",
  { tag: "@flow:session-tab" },
  () => {
    THEMES.map((theme) => {
      test(`context breakdown meter expands, shares visibility and holds layout in ${theme}`, async ({
        page,
      }, { project }) => {
        test.skip(
          !["desktop", "mobile"].includes(project.name),
          "Desktop and phone widths cover the dock and sheet.",
        );
        const mobile = project.name === "mobile";
        if (!mobile) await page.setViewportSize({ height: 900, width: 1440 });
        const watched = watchPage(page);
        await layNodeStatus(page, {
          hostHealth: {
            cpuUsedPercent: 12,
            diskFreeGib: 700,
            diskTotalGib: 1500,
            loadPerCpu: 0.25,
            memoryAvailableGib: 40,
            memoryTotalGib: 64,
            observedAt: AT,
            pressure: { level: "ok", resources: [] },
          },
          hostName: "Build machine",
        });
        let sawOptIn = false;
        await page.route("**/panel/api/operations", async (route) => {
          const operation = operationOf(route);
          if (operation?.method !== "session.show") {
            await route.fallback();
            return;
          }
          const parameters = operation.parameters;
          if (
            typeof parameters === "object" &&
            parameters !== null &&
            Reflect.get(parameters, "includeContextBreakdown") === true
          )
            sawOptIn = true;
          const upstream = await route.fetch();
          const body = (await upstream.json()) as {
            payload?: { ok?: boolean; result?: Record<string, unknown> };
          };
          if (body.payload?.ok === true && body.payload.result !== undefined) {
            body.payload.result.contextBreakdown = {
              basis: "reported",
              segments: [
                {
                  basis: "estimated",
                  kind: "system",
                  percent: 6,
                  tokens: 60_000,
                },
                {
                  basis: "estimated",
                  kind: "tools",
                  percent: 11,
                  tokens: 110_000,
                },
                {
                  basis: "estimated",
                  kind: "messages",
                  percent: 18,
                  tokens: 180_000,
                },
                {
                  basis: "estimated",
                  kind: "tool_outputs",
                  percent: 6,
                  tokens: 60_000,
                },
                {
                  basis: "estimated",
                  kind: "other",
                  percent: 9,
                  tokens: 90_000,
                },
              ],
              totalTokens: 500_000,
              windowTokens: 1_000_000,
            };
          }
          await route.fulfill({ json: body, status: upstream.status() });
        });

        const sessionId = idOf(await seededOf(), "work");
        await openIn(page, await projectUrl("web", `/s/${sessionId}`), {
          theme,
        });
        await showPanel(page);
        const inspector = tabPanel(page);
        const nodeSection = inspector.getByRole("region", { name: "Node" });
        const detailsSection = inspector.getByRole("region", {
          name: "Details",
        });
        await expect(nodeSection.getByText("Build machine")).toBeVisible();
        await expect(meters(nodeSection)).toBeVisible();
        await expect(page.getByText(/resources$/iu)).toHaveCount(0);
        const ctx = detailsSection.getByRole("region", {
          name: "Session context",
        });
        await expect(ctx).toBeVisible();
        expect(sawOptIn).toBe(true);
        await expect(ctx.getByText("Last reported context")).toBeVisible();
        await expect(ctx.getByText("Est.", { exact: true })).toBeVisible();
        await expect(ctx.getByText("500k / 1m (50%)")).toBeVisible();
        const bar = ctx.getByRole("meter", { name: "Session context" });
        await expect(bar).toHaveAttribute("aria-valuenow", "50");
        await expect(bar.locator("span > span")).toHaveCount(5);
        await expect(ctx.getByText("System 6%")).toBeVisible();
        await expect(ctx.getByText("Unattributed 9%")).toBeVisible();

        const toggle = ctx.getByRole("button", {
          name: /Last reported context/u,
        });
        await toggle.scrollIntoViewIfNeeded();
        if (mobile) {
          const box = await toggle.boundingBox();
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        }
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(ctx.getByText("180k · 18% win · 36% used")).toBeVisible();
        const openUsage = ctx.getByRole("button", { name: "Open Usage" });
        await expect(openUsage).toBeVisible();
        await openUsage.scrollIntoViewIfNeeded();
        await expectLayoutHolds(page);
        if (process.env.WEB_SHOTS_DIR) {
          await page.screenshot({
            path: `${process.env.WEB_SHOTS_DIR}/${project.name}-${theme}.png`,
          });
        }

        // Hiding meters hides Context + CPU/RAM/Disk together; re-enabling restores both.
        await meters(inspector)
          .getByRole("button", { name: "Hide resource meters" })
          .click();
        await expect(ctx).toHaveCount(0);
        await expect(meters(inspector)).toHaveCount(0);
        await page.evaluate(() => {
          window.localStorage.setItem("maia.shell.meters.visible", "on");
          window.dispatchEvent(
            new StorageEvent("storage", {
              key: "maia.shell.meters.visible",
              newValue: "on",
            }),
          );
        });
        await expect(ctx).toBeVisible();
        await expect(meters(inspector)).toBeVisible();
        expectQuiet(watched);
      });
      test(`resource meters share readings and visibility in ${theme}`, async ({
        context,
        page,
      }, { project }) => {
        test.skip(
          !["desktop", "mobile"].includes(project.name),
          "The rail and phone sheet cover both layouts.",
        );
        const mobile = project.name === "mobile";
        const capture = async (target: Page, state: string) => {
          if (process.env.WEB_SHOTS_DIR)
            await shotOf(target, `resource-meters-${state}`, theme);
        };
        const watched = watchPage(page);
        // Share one sign-in across both tabs so opening Settings never rotates the first tab's cookie.
        await context.addInitScript(() => {
          if (window.location.origin !== "null")
            window.localStorage.setItem("maia.panel.remember", "true");
        });
        await layNodeStatus(page, {
          hostHealth: {
            cpuUsedPercent: 5,
            diskFreeGib: 697,
            diskTotalGib: 1536,
            loadPerCpu: 0.12,
            memoryAvailableGib: 37.7,
            memoryTotalGib: 62.4,
            observedAt: AT,
            pressure: { level: "warn", resources: ["memory"] },
          },
          hostName: "Build machine",
        });
        const sessionId = idOf(await seededOf(), "work");
        await openIn(page, await projectUrl("web", `/s/${sessionId}`), {
          theme,
        });
        const rail = sidebar(page).getByRole("region", {
          name: "Machine health",
        });
        const inspector = tabPanel(page);
        await openRail(page);
        await expectFigures(rail);
        if (mobile) {
          await capture(page, "sidebar");
          await page.keyboard.press("Escape");
        }
        await showPanel(page);
        await expectFigures(inspector);
        const hide = meters(inspector).getByRole("button", {
          name: "Hide resource meters",
        });
        await hide.scrollIntoViewIfNeeded();
        if (mobile) {
          const box = await hide.boundingBox();
          expect(
            Math.min(box?.width ?? 0, box?.height ?? 0),
          ).toBeGreaterThanOrEqual(44);
        }
        await expectLayoutHolds(page);
        await capture(page, "inspector");
        await hide.click();
        await expect(meters(inspector)).toHaveCount(0);
        if (mobile) await page.keyboard.press("Escape");
        await openRail(page);
        await expect(rail.getByText("Under pressure")).toBeVisible();
        await expect(meters(rail)).toHaveCount(0);
        await capture(page, "hidden");
        await page.reload();
        await openRail(page);
        await expect(rail.getByText("Under pressure")).toBeVisible();
        await expect(meters(rail)).toHaveCount(0);

        const settings = await context.newPage();
        let unavailable = 0;
        await settings.route("**/panel/api/operations", (route) => {
          unavailable += 1;
          return route.fulfill({
            json: { error: { code: "unavailable" } },
            status: 503,
          });
        });
        await openIn(settings, await urlOf("/settings/appearance"), {
          signedIn: false,
          theme,
        });
        await expect.poll(() => unavailable).toBeGreaterThan(0);
        const toggle = settings.getByRole("checkbox", {
          name: "Show CPU, memory and disk meters",
        });
        await expect(toggle).toBeEnabled();
        await expect(toggle).not.toBeChecked();
        await toggle.focus();
        await toggle.press("Space");
        await expect(toggle).toBeChecked();
        await capture(settings, "appearance");
        await expectFigures(rail);
        await rail
          .getByRole("button", { name: "Hide resource meters" })
          .click();
        await expect(toggle).not.toBeChecked();
        await settings.close();
        expectQuiet(watched);
      });
    });
  },
);
