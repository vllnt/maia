import { expect, type Locator, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_MODEL_NAMES } from "../../codex/codex-driver.ts";
import { requestedOperation } from "../../codex/faked.ts";
import { replyTo } from "../../flows/fixture.ts";
import { stopSession } from "../../stack/node.ts";
import {
  composer,
  expectNoSeriousViolations,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  THEMES,
} from "../layout/shell.ts";
import { pickerOf, pickerPanelOf } from "../picker/picker.ts";

const press = async (page: Page, ...keys: string[]) => {
  await keys.reduce(
    (chain, key) => chain.then(() => page.keyboard.press(key)),
    Promise.resolve(),
  );
};

const jump = (page: Page, key: string) => press(page, "g", key);

const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1100;
const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

const tabTo = async (page: Page, target: Locator, key = "Tab") => {
  const step = async (left: number): Promise<void> => {
    if (
      left <= 0 ||
      (await target.evaluate((node) => node === document.activeElement))
    )
      return;
    await page.keyboard.press(key);
    return step(left - 1);
  };
  await step(20);
  await expect(target).toBeFocused();
};

const started: string[] = [];

test.beforeEach(({ page }) => {
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation?.method !== "session.start") return;
    const sessionId: unknown =
      typeof operation.parameters === "object" && operation.parameters !== null
        ? Reflect.get(operation.parameters, "sessionId")
        : undefined;
    if (typeof sessionId === "string") started.push(sessionId);
  });
});

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

test.describe(
  "zero-mouse shell",
  {
    tag: [
      "@flow:frame",
      "@flow:session-picker",
      "@flow:session-panes",
      "@flow:dock",
    ],
  },
  () => {
    THEMES.forEach((theme) => {
      test(`moves between regions and restores focus after layers (${theme})`, async ({
        page,
      }) => {
        await openIn(page, await projectUrl("web"), { theme });
        const rail = page.locator("#preview-rail");
        const bar = page.locator("#preview-topbar");
        const centre = page.locator("#preview-centre");
        const panel = page.locator("#preview-panel");
        const project = rail
          .locator('[data-rail-project] [aria-level="1"]')
          .first();
        const input = composer(page);
        await expect(input).toBeVisible();

        if (!phone(page)) await press(page, "Escape", "[");
        await expect(rail.locator(":focus")).toHaveCount(0);
        await jump(page, "p");
        await expect(project).toBeFocused();
        if (phone(page)) {
          await expectNoSeriousViolations(page);
          await press(page, "Escape");
          await expect(rail).toBeHidden();
        }

        if (!narrow(page)) await press(page, "ControlOrMeta+Backslash");
        await expect(
          panel.getByRole("tablist", { name: "Right panel tabs" }),
        ).toBeHidden();
        await jump(page, "s");
        const selected = panel
          .getByRole("tablist", { name: "Right panel tabs" })
          .getByRole("tab", { selected: true });
        await expect(selected).toBeFocused();
        const previous = await selected.getAttribute("id");
        await press(page, "ArrowRight");
        await expect(selected).toBeFocused();
        await expect(selected).not.toHaveAttribute("id", previous ?? "");
        if (narrow(page)) {
          await expectNoSeriousViolations(page);
          await press(page, "Escape");
          await expect(panel).toBeHidden();
          await jump(page, "c");
          await press(page, "Escape");
          await jump(page, "ArrowRight");
        }
        await jump(page, "ArrowLeft");
        await expect(centre.locator(":focus")).toHaveCount(1);
        await jump(page, "ArrowLeft");
        await expect((phone(page) ? bar : rail).locator(":focus")).toHaveCount(
          1,
        );

        const historyLength = await page.evaluate(() => window.history.length);
        await jump(page, ",");
        await expect(page).toHaveURL(/\/settings(?:\/|$)/u);
        const skipToSettings = centre.getByRole("link", {
          name: "Skip to the section",
        });
        await expect(skipToSettings).toBeAttached();
        if (!narrow(page)) {
          await expect
            .poll(() => page.evaluate(() => window.history.length))
            .toBe(historyLength + 1);
        }
        await jump(page, "c");
        await expect(skipToSettings).toBeFocused();
        await press(page, "Escape");
        await expect(page).not.toHaveURL(/\/settings(?:\/|$)/u);
        if (narrow(page)) {
          await expect(panel).toBeVisible();
          await press(page, "Escape");
          await expect(panel).toBeHidden();
        }
        await expect(input).toBeVisible();
        await jump(page, "c");
        await expect(input).toBeFocused();

        await press(page, "ControlOrMeta+Shift+K", "ControlOrMeta+Shift+J");
        const launcher = page.getByRole("dialog", { name: "Launcher" });
        await expect(launcher).toBeHidden();
        await expect(input).toBeFocused();
        await expect(page.locator("#preview-bottom")).toBeHidden();
        await press(page, "ControlOrMeta+k");
        await expect(launcher.getByRole("combobox")).toBeFocused();
        await expectNoSeriousViolations(page);
        await press(page, "ControlOrMeta+k");
        await expect(launcher).toBeHidden();
        await expect(input).toBeFocused();
        await press(page, "ControlOrMeta+k");
        await expect(launcher.getByRole("combobox")).toBeFocused();
        await press(page, "Escape");
        await expect(launcher).toBeHidden();
        await expect(input).toBeFocused();
        const shortcuts = page.getByRole("dialog", {
          name: "Keyboard shortcuts",
        });
        await press(page, "ControlOrMeta+/");
        await expect(shortcuts.getByRole("combobox")).toBeFocused();
        await expectNoSeriousViolations(page);
        await press(page, "Escape");
        await expect(shortcuts).toBeHidden();
        await expect(input).toBeFocused();
        await expect(input).toHaveCSS("outline-style", "solid");
        await expect(input).toHaveCSS("outline-width", "2px");
      });

      test(`picks, sends, copies and closes dock tabs (${theme})`, async ({
        page,
      }) => {
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"]);
        await openIn(page, await projectUrl("web", "/s/new"), { theme });
        const input = composer(page);
        const chip = pickerOf(page);
        await expect(chip).toBeVisible();
        if (await input.evaluate((node) => node === document.activeElement))
          await press(page, "Escape");
        await jump(page, "c");
        await expect(input).toBeFocused();
        const picker = pickerPanelOf(page);
        const search = picker.getByRole("combobox", { name: "Search models" });

        await press(page, "Alt+KeyM");
        await expect(search).toBeFocused();
        await page.keyboard.type("small");
        await press(page, "Escape");
        await expect(search).toHaveValue("");
        await expect(search).toBeFocused();
        await expectNoSeriousViolations(page);
        const access = picker.getByRole("button", { name: /^Access ·/u });
        await tabTo(page, access);
        await press(page, "Enter");
        const accessPopup = page.getByRole("dialog", {
          exact: true,
          name: "Access",
        });
        await expect(accessPopup.locator(":focus")).toHaveCount(1);
        await press(page, "ControlOrMeta+k");
        await expect(accessPopup).toBeVisible();
        await expect(
          page.getByRole("dialog", { name: "Launcher" }),
        ).toBeHidden();
        await expectNoSeriousViolations(page);
        await press(page, "Escape");
        await expect(accessPopup).toBeHidden();
        await expect(access).toBeFocused();
        await expect(picker).toBeVisible();
        await press(page, "Escape");
        await expect(picker).toBeHidden();
        await expect(input).toBeFocused();

        await tabTo(page, chip);
        await press(page, "Enter");
        await tabTo(page, search);
        await page.keyboard.type("small");
        await press(page, "Tab");
        await expect(
          picker.getByRole("listbox", { name: "Model" }),
        ).toBeFocused();
        await press(page, "ControlOrMeta+k", "g", "s");
        await expect(
          page.getByRole("dialog", { name: "Launcher" }),
        ).toBeHidden();
        await expect(picker).toBeVisible();
        await press(page, "1");
        const effort = picker.getByRole("radiogroup", { name: "Effort" });
        await expect(
          effort.getByRole("radio", { name: /^Low/u }),
        ).toBeFocused();
        await press(page, "ArrowRight");
        await expect(
          effort.getByRole("radio", { name: "Medium" }),
        ).toBeFocused();
        await press(page, "Enter");
        await expect(picker).toBeHidden();
        await expect(chip).toBeFocused();
        await expect(chip).toHaveAccessibleName(
          new RegExp(`${CODEX_DRIVER_MODEL_NAMES[1]} · Medium`, "u"),
        );

        const words = ownWords(`Keyboard only ${theme}`);
        await jump(page, "c");
        await expect(input).toBeFocused();
        await page.keyboard.type(words);
        await press(page, "Enter");
        const log = page.getByRole("log", { name: "Conversation" });
        const response = log
          .getByRole("article")
          .filter({ hasText: replyTo(words) });
        await expect(response).toBeVisible({ timeout: 60_000 });
        if (await input.evaluate((node) => node === document.activeElement))
          await press(page, "Escape");
        await jump(page, "c");
        await expect(input).toBeFocused();
        await press(page, "Escape", "i");
        await expect(input).toBeFocused();
        await press(page, "Escape", "ArrowUp");
        const toolbar = log
          .getByRole("toolbar", { name: "Message actions" })
          .last();
        await expect(toolbar.locator(":focus")).toHaveCount(1);
        await press(page, "End", "Home");
        await expect(
          toolbar.getByRole("button", { name: "Copy message" }),
        ).toBeFocused();
        await press(page, "Enter");
        await expect(
          toolbar.getByRole("button", { name: "Copied" }),
        ).toBeFocused();
        expect(
          await page.evaluate(() => navigator.clipboard.readText()),
        ).toContain(replyTo(words));

        await press(page, "Control+Backquote");
        const bottom = page.locator("#preview-bottom");
        await expect(bottom.locator(":focus")).toHaveCount(1);
        await tabTo(
          page,
          bottom.getByRole("tab", { name: "Terminal" }),
          "Shift+Tab",
        );
        await press(page, "ArrowRight");
        await expect(
          bottom.getByRole("tab", { name: "Logs", selected: true }),
        ).toBeFocused();
        await press(page, "Delete");
        await expect(bottom.getByRole("tab", { name: "Logs" })).toHaveCount(0);
        await expect(
          bottom.getByRole("tab", { name: "Terminal", selected: true }),
        ).toBeFocused();
        if (phone(page)) {
          await expectNoSeriousViolations(page);
          await press(page, "Escape");
          await expect(bottom).toBeHidden();
          await expect(page.locator("#preview-topbar")).toBeFocused();
          await press(page, "ControlOrMeta+j");
          await expect(
            bottom.getByRole("tab", { name: "Terminal" }),
          ).toBeFocused();
        }
        await press(page, "Delete");
        await expect(bottom).toBeHidden();
        await expect(page.locator("#preview-topbar")).toBeFocused();
        await jump(page, "c");
        await expect(input).toBeFocused();
        await expectNoSeriousViolations(page);
      });
    });
  },
);
