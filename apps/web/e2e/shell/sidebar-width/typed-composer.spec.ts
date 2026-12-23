import { expect, type Locator, type Page, test } from "@playwright/test";

import { idOf } from "../../seed/seed.ts";
import { nodeClientOf, stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectNoHorizontalOverflow,
  expectQuiet,
  isMobile,
  openIn,
  projectUrl,
  seededOf,
  shotOf,
  stackOf,
  THEMES,
  watchPage,
} from "../layout/shell.ts";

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

/** Every control in the box, the attach label too, sits under the field and, on a touch phone, is a 44 px target. */
const expectControlsUnder = async (page: Page, field: BoundingBox) => {
  const touch = isMobile(page) && test.info().project.use.hasTouch === true;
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
      if (touch) {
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

/** The composer's box and its field, as the page holds them at this moment. */
const boxesOf = async (page: Page, field: Locator) => ({
  box: (await page.locator("[data-composer-box]").boundingBox()) ?? NONE,
  text: (await field.boundingBox()) ?? NONE,
});

/** The field as the page holds it, and the box's height over three painted frames. */
type FieldState = {
  readonly boxWidth: number;
  readonly caret: number;
  readonly compact: boolean;
  readonly fieldWidth: number;
  readonly focused: boolean;
  readonly heights: readonly number[];
  readonly radius: string;
  /** The field is the textarea the test first marked: no remount. */
  readonly same: boolean;
  readonly value: string;
};

/** Marks the field's textarea, so later reads tell whether the page kept that element. */
const markField = async (page: Page) => {
  await composer(page).evaluate((field) => {
    Reflect.set(window, "markedField", field);
  });
};

const fieldStateOf = (page: Page): Promise<FieldState> =>
  page.evaluate(async () => {
    const box = document.querySelector("[data-composer-box]");
    const field = box?.querySelector("textarea");
    if (
      !(box instanceof HTMLElement) ||
      !(field instanceof HTMLTextAreaElement)
    )
      throw new Error("No composer.");
    const painted = () =>
      new Promise<number>((resolve) => {
        requestAnimationFrame(() => {
          resolve(box.getBoundingClientRect().height);
        });
      });
    const heights = [await painted(), await painted(), await painted()];
    return {
      boxWidth: box.getBoundingClientRect().width,
      caret: field.selectionStart,
      compact: box.hasAttribute("data-compact"),
      fieldWidth: field.getBoundingClientRect().width,
      focused: document.activeElement === field,
      heights,
      radius: getComputedStyle(box).borderTopLeftRadius,
      same: Reflect.get(window, "markedField") === field,
      value: field.value,
    };
  });

/** The field keeps its element, focus, caret and text, and the box holds its shape: one row while `compact`, the field on its own full row otherwise. */
const expectField = async (
  page: Page,
  want: Pick<FieldState, "caret" | "compact" | "value">,
) => {
  const state = await fieldStateOf(page);
  expect(state.same, "same textarea").toBe(true);
  expect(state.focused, "focus kept").toBe(true);
  expect(state.value).toBe(want.value);
  expect(state.caret, "caret kept").toBe(want.caret);
  expect(state.compact).toBe(want.compact);
  expect(new Set(state.heights).size, "steady across frames").toBe(1);
  expect(state.radius, "Maia surface radius").toBe("6px");
  if (want.compact)
    expect(state.heights[0] ?? 99, "one-line box").toBeLessThanOrEqual(52);
  else expect(state.fieldWidth).toBeGreaterThanOrEqual(0.88 * state.boxWidth);
};

/** Presses `key` `times` times, one after another. */
const pressTimes = async (page: Page, key: string, times: number) => {
  await Array.from({ length: times }).reduce<Promise<void>>(async (before) => {
    await before;
    await page.keyboard.press(key);
  }, Promise.resolve());
};

const PHONES = [
  { height: 667, width: 375 },
  { height: 844, width: 390 },
] as const;

test(
  "a phone's one-line composer grows into a full row past 24 columns, keeping the same field, focus and caret",
  { tag: "@flow:session-send" },
  async ({ page }) => {
    test.skip(!isMobile(page), "The one-line box is a phone's.");
    const watched = watchPage(page);
    const warnings = watchWarnings(page);
    const url = await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`);
    await PHONES.reduce(async (before, size) => {
      await before;
      await page.setViewportSize(size);
      await openIn(page, url);
      const field = composer(page);
      await field.click();
      await markField(page);
      await expectField(page, { caret: 0, compact: true, value: "" });
      const placeholder = field.locator("..").locator('[aria-hidden="true"]');
      await expect(placeholder).toBeVisible();
      await expect(placeholder).toHaveCSS("text-overflow", "ellipsis");
      expect(
        await placeholder.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(true);
      await expectLayoutHolds(page);
      await shotOf(page, `typed-composer-empty-${String(size.width)}`, "light");

      // 24 columns, the last two typed in the middle, fit; the 25th does not.
      await page.keyboard.type("a".repeat(22));
      await pressTimes(page, "ArrowLeft", 5);
      await page.keyboard.type("b");
      await page.keyboard.type("c");
      const at24 = `${"a".repeat(17)}bc${"a".repeat(5)}`;
      await expectField(page, { caret: 19, compact: true, value: at24 });
      await page.keyboard.type("d");
      const at25 = `${"a".repeat(17)}bcd${"a".repeat(5)}`;
      await expectField(page, { caret: 20, compact: false, value: at25 });
      await page.keyboard.press("Backspace");
      await expectField(page, { caret: 19, compact: true, value: at24 });

      // A line break under 24 columns takes the full row too.
      await page.keyboard.press("Shift+Enter");
      await expectField(page, {
        caret: 20,
        compact: false,
        value: `${"a".repeat(17)}bc\n${"a".repeat(5)}`,
      });
      await page.keyboard.press("Backspace");
      await expectField(page, { caret: 19, compact: true, value: at24 });

      // Wide glyphs take two columns each: 12 fit, the 13th does not.
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Delete");
      await page.keyboard.type("漢".repeat(12));
      await expectField(page, {
        caret: 12,
        compact: true,
        value: "漢".repeat(12),
      });
      await page.keyboard.type("字");
      await expectField(page, {
        caret: 13,
        compact: false,
        value: `${"漢".repeat(12)}字`,
      });
      await shotOf(page, `typed-composer-wide-${String(size.width)}`, "light");
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Delete");
      await expectNoHorizontalOverflow(page);
    }, Promise.resolve());
    expectQuiet(watched);
    expect(warnings, "console warnings").toEqual([]);
  },
);

test(
  "a three-line draft keeps its text and full row across a resize, sends once and the Node holds it exactly",
  { tag: "@flow:session-send" },
  async ({ page }) => {
    const watched = watchPage(page);
    const own = page.viewportSize() ?? { height: 900, width: 1440 };
    await openIn(page, await projectUrl("web", "/s/new"));
    const field = composer(page);
    await field.click();
    await typeLines(page);
    const typed = LINES.join("\n");
    await [
      { height: 667, width: 375 },
      { height: 900, width: 1440 },
      own,
    ].reduce(async (before, size) => {
      await before;
      await page.setViewportSize(size);
      await expect(field).toHaveValue(typed);
      await expect
        .poll(
          async () => {
            const { box, text } = await boxesOf(page, field);
            return text.width - 0.88 * box.width;
          },
          { message: "the field takes the box's width after the resize" },
        )
        .toBeGreaterThanOrEqual(0);
      const { box, text } = await boxesOf(page, field);
      await expectControlsUnder(page, text);
      await expectSendFlushRight(page, box);
      await expectNoHorizontalOverflow(page);
    }, Promise.resolve());
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
    const sessionId = /\/s\/([^/?]+)$/u.exec(page.url())?.[1] ?? "";
    const stack = await stackOf();
    const { root } = stack.node;
    const client = await nodeClientOf(root);
    await expect
      .poll(
        async () => {
          const { messages } = await client.readSessionHistory(
            { limit: 50, offset: 0, target: { kind: "session", sessionId } },
            {
              messageId: `request_web_typed_${sessionId}_${String(Date.now())}`,
            },
          );
          return messages.filter(({ text }) => text === typed).length;
        },
        { timeout: 30_000 },
      )
      .toBe(1);
    await stopSession(root, sessionId);
    expectQuiet(watched);
  },
);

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
