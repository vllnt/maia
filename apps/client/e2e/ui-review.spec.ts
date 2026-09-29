import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test, type TestInfo } from "@playwright/test";
import { Effect } from "effect";

import { installInteractionFixture } from "./interaction-fixture";

const browser = <T>(run: () => Promise<T>) => Effect.tryPromise(run);
const closeDrawer = (page: Page, label: string) =>
  Effect.gen(function* () {
    // RN Web activates Escape handling in the fade modal's onShow callback.
    yield* browser(() => expect(page.getByRole("dialog")).toBeVisible());
    yield* browser(() =>
      page.getByRole("button", { exact: true, name: label }).focus(),
    );
    yield* browser(() => page.keyboard.press("Escape"));
    yield* browser(() => expect(page.getByRole("dialog")).toHaveCount(0));
  });

// Inert exported-renderer evidence; never activate microphone or providers.
const capture = (page: Page, info: TestInfo, name: string) =>
  Effect.gen(function* () {
    yield* browser(() =>
      page.screenshot({
        fullPage: true,
        path: info.outputPath(`${name}.png`),
      }),
    );
    const audit = yield* browser(() =>
      new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
    );
    // Save diagnostics before asserting. Passing automated checks still needs
    // screenshot critique; it does not establish visual acceptance.
    yield* browser(() =>
      info.attach(`${name}-accessibility`, {
        body: JSON.stringify(audit.violations, undefined, 2),
        contentType: "application/json",
      }),
    );
    const overflow = yield* browser(() =>
      page.evaluate(() => ({
        viewport: innerWidth,
        width: document.documentElement.scrollWidth,
      })),
    );
    yield* browser(() =>
      info.attach(`${name}-geometry`, {
        body: JSON.stringify(overflow),
        contentType: "application/json",
      }),
    );
    expect(audit.violations, `${name}: accessibility`).toEqual([]);
    expect(overflow.width, `${name}: document overflow`).toBeLessThanOrEqual(
      overflow.viewport,
    );
  });

(["light", "dark"] as const).forEach((colorScheme) => {
  [
    { height: 960, width: 1440 },
    { height: 768, width: 1024 },
    { height: 844, width: 390 },
    { height: 800, width: 320 },
  ].forEach((viewport) => {
    test(`@desktop @desktop-webkit UI review ${colorScheme} ${viewport.width}`, ({
      page,
    }, info) =>
      Effect.runPromise(
        Effect.gen(function* () {
          yield* browser(() => page.emulateMedia({ colorScheme }));
          yield* browser(() => page.setViewportSize(viewport));
          yield* browser(() => page.goto("/"));
          yield* browser(() =>
            expect(
              page.getByRole("heading", {
                exact: true,
                name: "Maia",
              }),
            ).toBeVisible(),
          );
          yield* capture(page, info, "shell-unavailable");
          const projects = page.getByRole("button", {
            exact: true,
            name: "Projects",
          });
          if (yield* browser(() => projects.isVisible())) {
            yield* browser(() => projects.click());
            yield* browser(() =>
              expect(
                page.getByRole("dialog", { name: "Projects and workspaces" }),
              ).toBeVisible(),
            );
            yield* capture(page, info, "projects-unavailable");
            yield* closeDrawer(page, "Close projects");
            yield* browser(() =>
              page
                .getByRole("button", { exact: true, name: "Inspector" })
                .click(),
            );
            yield* browser(() =>
              expect(
                page.getByRole("dialog", {
                  name: "Project and Workspace inspector",
                }),
              ).toBeVisible(),
            );
            yield* capture(page, info, "inspector-project");
            yield* closeDrawer(page, "Close inspector");
          } else {
            yield* browser(() =>
              page
                .getByRole("button", { exact: true, name: "Inspector" })
                .click(),
            );
            yield* capture(page, info, "inspector-project");
            yield* browser(() =>
              page
                .getByRole("button", { exact: true, name: "Inspector" })
                .click(),
            );
          }
          yield* browser(() =>
            page.getByRole("button", { exact: true, name: "Advanced" }).click(),
          );
          yield* capture(page, info, "advanced");
          yield* browser(() =>
            page
              .getByRole("textbox", { name: "Message Pi" })
              .fill("Synthetic review only. No operation is authorized."),
          );
          yield* browser(() =>
            page.getByRole("button", { name: "Review message" }).click(),
          );
          yield* browser(() =>
            expect(
              page
                .getByRole("dialog", { name: "Confirm Pi message" })
                .getByRole("button", { exact: true, name: "Confirm send" }),
            ).toBeDisabled(),
          );
          yield* browser(() =>
            expect(
              page
                .getByRole("dialog", { name: "Confirm Pi message" })
                .getByRole("alert"),
            ).toHaveText("Workspace authority is unavailable."),
          );
          yield* capture(page, info, "pi-confirmation-review-only");
        }),
      ));
  });
  [1440, 390, 320].forEach((width) => {
    test(`@desktop @desktop-webkit UI review synthetic questions ${colorScheme} ${width}`, ({
      page,
    }, info) =>
      Effect.runPromise(
        Effect.gen(function* () {
          yield* installInteractionFixture(page, "drop");
          yield* browser(() => page.emulateMedia({ colorScheme }));
          yield* browser(() =>
            page.setViewportSize({
              height: width === 1440 ? 1400 : 844,
              width,
            }),
          );
          yield* browser(() => page.goto("/"));
          if (width < 1200) {
            yield* browser(() =>
              page
                .getByRole("button", { exact: true, name: "Projects" })
                .click(),
            );
            yield* browser(() =>
              expect(
                page.getByRole("dialog", { name: "Projects and workspaces" }),
              ).toBeVisible(),
            );
          }
          yield* Effect.forEach(
            [
              "Browse Workspaces",
              "Personal · container_personal",
              "Notes · project_notes",
              "session_notes",
            ],
            (name) =>
              Effect.gen(function* () {
                yield* browser(() =>
                  page.getByRole("button", { exact: true, name }).click(),
                );
                yield* capture(page, info, `portfolio-${name.split(" ")[0]}`);
              }),
          );
          yield* browser(() =>
            page
              .getByRole("button", { exact: true, name: "Recorded questions" })
              .click(),
          );
          yield* browser(() =>
            expect(
              page.getByRole("dialog", { name: "Recorded questions" }),
            ).toBeVisible(),
          );
          yield* browser(() =>
            expect(
              page.getByRole("button", {
                exact: true,
                name: "Select: Progress updates",
              }),
            ).toBeVisible(),
          );
          yield* capture(page, info, "question-dialog");
          yield* browser(() =>
            page
              .getByRole("button", {
                exact: true,
                name: "Select: Progress updates",
              })
              .click(),
          );
          yield* browser(() =>
            page
              .getByRole("button", { exact: true, name: "Record answer" })
              .first()
              .click(),
          );
          yield* browser(() =>
            expect(
              page.getByRole("button", {
                exact: true,
                name: "Retry original answer",
              }),
            ).toBeVisible(),
          );
          yield* capture(page, info, "unverified-answer");
          const retry = page.getByRole("button", {
            exact: true,
            name: "Retry original answer",
          });
          yield* browser(() => retry.scrollIntoViewIfNeeded());
          yield* browser(() => expect(retry).toBeInViewport());
          yield* capture(page, info, "unverified-recovery");
          yield* browser(() => page.keyboard.press("Escape"));
          yield* browser(() =>
            expect(
              page.getByRole("dialog", { name: "Recorded questions" }),
            ).toHaveCount(0),
          );
          yield* browser(() =>
            expect(
              page.getByRole("button", {
                exact: true,
                name: "Recorded questions",
              }),
            ).toBeFocused(),
          );
          if (width < 1200) {
            yield* browser(() =>
              expect(
                page.getByRole("dialog", { name: "Projects and workspaces" }),
              ).toBeVisible(),
            );
          }
          yield* capture(page, info, "questions-dismissed");
          yield* browser(() =>
            page
              .getByRole("button", { exact: true, name: "Recorded questions" })
              .click(),
          );
          yield* browser(() =>
            expect(
              page.getByRole("dialog", { name: "Recorded questions" }),
            ).toBeVisible(),
          );
          yield* browser(() => expect(retry).toBeVisible());
          yield* capture(page, info, "questions-reopened");
          yield* browser(() => page.keyboard.press("Escape"));
          yield* browser(() =>
            expect(
              page.getByRole("button", {
                exact: true,
                name: "Recorded questions",
              }),
            ).toBeFocused(),
          );
        }),
      ));
  });
});
