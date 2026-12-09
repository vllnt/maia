import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../seed.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  isMobile,
  openIn,
  projectUrl,
  seededOf,
  shotOf,
  THEMES,
  watchPage,
} from "./shell.ts";

/**
 * The composer as a person types into it: the field takes the box's whole
 * width on its own row at every width, the controls sit on the row under
 * it, and on a phone each control is a 44 px target. Three lines of 80 and
 * more characters go in by the keyboard, Shift+Enter between them.
 */
const LINES = [
  "Check the release notes for the composer change and list every screen it touches.",
  "Then run the unit suites of the web app and the export, and note each one that fails.",
  "Last, write a short summary for the pull request, in plain words, with the failing names.",
];

/** The console warnings of the page, which `watchPage` leaves out. */
const watchWarnings = (page: Page) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  return warnings;
};

/** Where an element sits on the page, as `boundingBox` reads it. */
type BoundingBox = {
  readonly height: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
};

const NONE: BoundingBox = { height: 0, width: 0, x: 0, y: 0 };

/** Types the lines by the keyboard, one after another, Shift+Enter between them. */
const typeLines = async (page: Page) => {
  await LINES.reduce(async (before, line, index) => {
    await before;
    if (index > 0) await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(line);
  }, Promise.resolve());
};

/** Every control in the box, the attach label too, sits under the field and, on a phone, is a 44 px target. */
const expectControlsUnder = async (page: Page, field: BoundingBox) => {
  const boxes = await page
    .locator('[data-composer-box] :is(button, label:has(input[type="file"]))')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { height, width, y } = button.getBoundingClientRect();
        return { height, width, y };
      }),
    );
  expect(boxes.length).toBeGreaterThan(0);
  boxes
    .filter(({ height }) => height > 0)
    .map((control) => {
      expect(control.y).toBeGreaterThanOrEqual(field.y + field.height - 1);
      if (isMobile(page)) {
        expect(control.height, "touch target height").toBeGreaterThanOrEqual(
          44,
        );
        expect(control.width, "touch target width").toBeGreaterThanOrEqual(44);
      }
      return control;
    });
};

/** Send sits flush with the box's right edge, inside its padding, at every width. */
const expectSendFlushRight = async (page: Page, box: BoundingBox) => {
  const send =
    (await page
      .locator("[data-composer-box]")
      .getByRole("button", { name: "Send message" })
      .boundingBox()) ?? NONE;
  expect(send.width).toBeGreaterThan(0);
  expect(box.x + box.width - (send.x + send.width)).toBeLessThanOrEqual(24);
};

THEMES.map((theme) => {
  test(
    `a typed message keeps the full width above the controls, in the ${theme} theme`,
    { tag: "@flow:session-send" },
    async ({ page }) => {
      const watched = watchPage(page);
      const warnings = watchWarnings(page);
      await openIn(
        page,
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
        { theme },
      );
      const field = composer(page);
      await field.click();
      await typeLines(page);
      const typed = await field.inputValue();
      expect(typed).toBe(LINES.join("\n"));
      expect(typed.length).toBeGreaterThanOrEqual(240);

      const box =
        (await page.locator("[data-composer-box]").boundingBox()) ?? NONE;
      const text = (await field.boundingBox()) ?? NONE;
      expect(box.width).toBeGreaterThan(0);
      expect(text.width).toBeGreaterThanOrEqual(0.88 * box.width);
      await expectControlsUnder(page, text);
      await expectSendFlushRight(page, box);
      await shotOf(page, "typed-composer", theme);
      await expectLayoutHolds(page);
      expectQuiet(watched);
      expect(warnings, "console warnings").toEqual([]);
    },
  );
});
