import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Effect } from "effect";

// Playwright calls are the inert browser boundary; Effect owns sequencing.
const browser = <TValue>(run: () => Promise<TValue>) => Effect.tryPromise(run);

test("@desktop automations has no demo data without Node context", ({ page }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* browser(() => page.goto("/"));
      yield* browser(() =>
        page.getByRole("button", { exact: true, name: "Inspector" }).click(),
      );
      yield* browser(() =>
        page.getByRole("button", { exact: true, name: "Automations" }).click(),
      );
      yield* browser(() =>
        expect(
          page.getByText(
            "Automations demo requires an active, accessible scope from Maia Node.",
          ),
        ).toBeVisible(),
      );
      yield* browser(() =>
        expect(
          page.getByRole("button", {
            exact: true,
            name: "Create demo automation",
          }),
        ).toHaveCount(0),
      );
      yield* browser(() =>
        expect(
          page.getByText("Simulated running", { exact: false }),
        ).toHaveCount(0),
      );
    }),
  ));

[320, 390].forEach((width) => {
  test(`@desktop coordinator drawer keyboard lifecycle at ${width}px`, ({
    page,
  }, testInfo) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* browser(() => page.setViewportSize({ height: 800, width }));
        yield* browser(() => page.goto("/"));
        const trigger = page.getByRole("button", {
          exact: true,
          name: "Projects",
        });
        yield* browser(() => trigger.focus());
        yield* browser(() => page.keyboard.press("Enter"));
        const dialog = page.getByRole("dialog", {
          exact: true,
          name: "Projects and workspaces",
        });
        yield* browser(() => expect(dialog).toBeVisible());
        yield* browser(() =>
          expect(
            page.getByRole("button", { exact: true, name: "Close projects" }),
          ).toBeFocused(),
        );
        yield* browser(() => page.keyboard.press("Shift+Tab"));
        yield* browser(() =>
          expect
            .poll(() =>
              dialog.evaluate((element) =>
                element.contains(document.activeElement),
              ),
            )
            .toBe(true),
        );
        const accessibility = yield* browser(() =>
          new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
        );
        expect(accessibility.violations).toEqual([]);
        yield* browser(() =>
          page.screenshot({ path: testInfo.outputPath("projects.png") }),
        );
        yield* browser(() =>
          page
            .getByRole("button", { exact: true, name: "Close projects" })
            .focus(),
        );
        yield* browser(() => page.keyboard.press("Escape"));
        yield* browser(() => expect(dialog).toHaveCount(0));
        yield* browser(() => expect(trigger).toBeFocused());
        yield* browser(() =>
          page.getByRole("button", { exact: true, name: "Inspector" }).click(),
        );
        yield* browser(() =>
          expect(
            page.getByRole("button", { exact: true, name: "Close inspector" }),
          ).toBeFocused(),
        );
        const overflow = yield* browser(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
        );
        expect(overflow).toBe(false);
        yield* browser(() =>
          page.screenshot({ path: testInfo.outputPath("inspector.png") }),
        );
        yield* browser(() =>
          page
            .getByRole("button", { exact: true, name: "Close inspector" })
            .click(),
        );
        yield* browser(() => expect(page.getByRole("dialog")).toHaveCount(0));
      }),
    ));
});

test("@desktop coordinator wide resize leaves drawers closed", ({ page }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* browser(() => page.setViewportSize({ height: 900, width: 1280 }));
      yield* browser(() => page.goto("/"));
      const chat = page.getByRole("region", {
        exact: true,
        name: "Coordinator chat",
      });
      yield* browser(() => expect(chat).toBeVisible());
      const bounds = yield* browser(() => chat.boundingBox());
      expect(bounds?.width).toBeGreaterThanOrEqual(480);
      yield* browser(() => page.setViewportSize({ height: 800, width: 320 }));
      yield* browser(() =>
        expect(
          page.getByRole("button", { exact: true, name: "Projects" }),
        ).toBeVisible(),
      );
      yield* browser(() => expect(page.getByRole("dialog")).toHaveCount(0));
      const overflow = yield* browser(() =>
        page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      );
      expect(overflow).toBe(false);
    }),
  ));
