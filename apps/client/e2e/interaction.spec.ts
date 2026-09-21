import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installInteractionFixture,
  type InteractionFixtureMode,
} from "./interaction-fixture";

const browser = <TValue>(run: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });
const closeQuestions = (page: Page) =>
  Effect.gen(function* () {
    const close = page.getByRole("button", {
      exact: true,
      name: "Close questions",
    });
    if (yield* browser(() => close.isVisible())) {
      yield* browser(() => close.click());
      yield* browser(() =>
        expect(
          page.getByRole("dialog", { name: "Recorded questions" }),
        ).toHaveCount(0),
      );
    }
  });
const selectSession = (page: Page, sessionId = "session_notes") =>
  Effect.gen(function* () {
    yield* closeQuestions(page);
    yield* browser(() =>
      page
        .getByRole("button", { exact: true, name: "Browse Workspaces" })
        .click(),
    );
    yield* browser(() =>
      page
        .getByRole("button", {
          exact: true,
          name: "Personal · container_personal",
        })
        .click(),
    );
    yield* browser(() =>
      page
        .getByRole("button", { exact: true, name: "Notes · project_notes" })
        .click(),
    );
    yield* browser(() =>
      page.getByRole("button", { exact: true, name: sessionId }).click(),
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
  });
const setup = (page: Page, mode: InteractionFixtureMode = "normal") =>
  Effect.gen(function* () {
    yield* installInteractionFixture(page, mode);
    yield* browser(() => page.setViewportSize({ height: 1400, width: 1440 }));
    yield* browser(() => page.goto("/"));
    yield* selectSession(page);
  });
const calls = (page: Page) =>
  browser(() =>
    page.evaluate(
      () =>
        Reflect.get(window, "__INTERACTION_CALLS__") as {
          method: string;
          parameters: Record<string, unknown>;
        }[],
    ),
  );

test("@desktop @desktop-webkit typed answers are literal, keyboard accessible and record-only", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const errors: string[] = [];
      yield* Effect.sync(() => {
        page.on("pageerror", (error) => {
          errors.push(error.message);
        });
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
      });
      yield* setup(page);
      yield* browser(() =>
        expect(
          page.getByText(
            "Recorded only. This answer does not authorize any operation.",
          ),
        ).toHaveCount(2),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Select: Decisions only" })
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
          page.getByText("Recorded answer: Decisions only", { exact: true }),
        ).toBeVisible(),
      );
      const literal = "<script>window.injected = true</script>\nLiteral answer";
      const field = page.getByRole("textbox", {
        exact: true,
        name: "Answer: Synthetic text",
      });
      yield* browser(() => field.fill(literal));
      yield* browser(() => field.press("Tab"));
      const record = page.getByRole("button", {
        exact: true,
        name: "Record answer",
      });
      yield* browser(() => expect(record).toBeFocused());
      yield* browser(() => record.press("Enter"));
      yield* browser(() =>
        expect(
          page.getByText(`Recorded answer: ${literal}`, { exact: true }),
        ).toBeVisible(),
      );
      expect(
        yield* browser(() =>
          page.evaluate(() => Reflect.has(window, "injected")),
        ),
      ).toBe(false);
      const methods = (yield* calls(page)).map((call) => call.method);
      expect(
        methods.filter((method) => method === "interaction.respond"),
      ).toHaveLength(2);
      expect(
        methods.filter((method) =>
          /^(?:session\.(?:start|create)|turn\.(?:send|interrupt)|workspace\.select|interaction\.(?:create|cancel))$/u.test(
            method,
          ),
        ),
      ).toEqual([]);
      const axe = yield* browser(() =>
        new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
      );
      expect(axe.violations).toEqual([]);
      expect(errors).toEqual([]);
    }),
  ));
test("@desktop @desktop-webkit lost acknowledgement survives target and drawer remount with the same command", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* setup(page, "drop");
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
      yield* selectSession(page, "session_other");
      yield* browser(() =>
        expect(
          page.getByText("No questions on this page.", { exact: true }),
        ).toBeVisible(),
      );
      yield* browser(() =>
        expect(
          page.getByRole("button", {
            exact: true,
            name: "Retry original answer",
          }),
        ).toHaveCount(0),
      );
      yield* closeQuestions(page);
      yield* browser(() => page.setViewportSize({ height: 1000, width: 600 }));
      yield* browser(() =>
        expect(
          page.getByRole("button", { exact: true, name: "Projects" }),
        ).toBeVisible(),
      );
      yield* browser(() => page.setViewportSize({ height: 1400, width: 1440 }));
      yield* selectSession(page);
      const retry = page.getByRole("button", {
        exact: true,
        name: "Retry original answer",
      });
      yield* browser(() => expect(retry).toBeVisible());
      expect(
        (yield* calls(page)).filter(
          (call) => call.method === "interaction.respond",
        ),
      ).toHaveLength(1);
      yield* browser(() => retry.click());
      yield* browser(() =>
        expect(
          page.getByText("Recorded answer: Progress updates", { exact: true }),
        ).toBeVisible(),
      );
      const submitted = (yield* calls(page)).filter(
        (call) => call.method === "interaction.respond",
      );
      expect(submitted).toHaveLength(2);
      expect(submitted[0]?.parameters).toEqual(submitted[1]?.parameters);
      yield* browser(() => expect(retry).toHaveCount(0));
    }),
  ));
test("@desktop @desktop-webkit pending interaction controls remain accessible in dark appearance", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* browser(() => page.emulateMedia({ colorScheme: "dark" }));
      yield* setup(page);
      yield* browser(() =>
        expect(
          page.getByRole("textbox", {
            exact: true,
            name: "Answer: Synthetic text",
          }),
        ).toBeVisible(),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Select: Decisions only" })
          .click(),
      );
      const axe = yield* browser(() =>
        new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
      );
      expect(axe.violations).toEqual([]);
    }),
  ));

test("@desktop @desktop-webkit native deny after preparation releases the failed command for explicit resubmission", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* setup(page, "deny-respond");
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Select: Decisions only" })
          .click(),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Record answer" })
          .first()
          .click(),
      );
      yield* browser(() =>
        expect(page.getByText(/Interaction denied/u)).toBeVisible(),
      );
      yield* browser(() =>
        expect(
          page.getByRole("button", {
            exact: true,
            name: "Retry original answer",
          }),
        ).toHaveCount(0),
      );
      yield* browser(() =>
        page.evaluate(() => {
          Reflect.set(globalThis, "__INTERACTION_MODE__", "normal");
        }),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Refresh questions" })
          .click(),
      );
      const record = page
        .getByRole("button", { exact: true, name: "Record answer" })
        .first();
      yield* browser(() => expect(record).toBeEnabled());
      yield* browser(() => record.click());
      yield* browser(() =>
        expect(
          page.getByText("Recorded answer: Decisions only", { exact: true }),
        ).toBeVisible(),
      );
      const submitted = (yield* calls(page)).filter(
        (call) => call.method === "interaction.respond",
      );
      expect(submitted).toHaveLength(2);
      expect(submitted[0]?.parameters.commandId).not.toEqual(
        submitted[1]?.parameters.commandId,
      );
    }),
  ));
(
  [
    ["stale-respond", "stale", "cancelled"],
    ["expired-respond", "expired", "expired"],
  ] as const
).forEach(([mode, error, status]) => {
  test(`@desktop @desktop-webkit ${error} after preparation has no doomed retry loop`, ({
    page,
  }) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* setup(page, mode);
        yield* browser(() =>
          page
            .getByRole("button", {
              exact: true,
              name: "Select: Decisions only",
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
            page.getByText(new RegExp(`Interaction ${error}`, "u")),
          ).toBeVisible(),
        );
        yield* browser(() =>
          expect(
            page.getByRole("button", {
              exact: true,
              name: "Retry original answer",
            }),
          ).toHaveCount(0),
        );
        yield* browser(() =>
          page
            .getByRole("button", { exact: true, name: "Refresh questions" })
            .click(),
        );
        yield* browser(() =>
          expect(
            page.getByText(new RegExp(`Last Node state: ${status}`, "u")),
          ).toBeVisible(),
        );
        yield* browser(() =>
          expect(
            page.getByRole("button", {
              exact: true,
              name: "Select: Decisions only",
            }),
          ).toHaveCount(0),
        );
        expect(
          (yield* calls(page)).filter(
            (call) => call.method === "interaction.respond",
          ),
        ).toHaveLength(1);
      }),
    ));
});

test("@desktop @desktop-webkit question dialog preserves local drafts and never submits on close or reopen", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* setup(page);
      const field = page.getByRole("textbox", {
        exact: true,
        name: "Answer: Synthetic text",
      });
      yield* browser(() => field.fill("Retained local draft, not an answer."));
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Close questions" })
          .focus(),
      );
      yield* browser(() => page.keyboard.press("Escape"));
      yield* browser(() =>
        expect(
          page.getByRole("dialog", { name: "Recorded questions" }),
        ).toHaveCount(0),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Recorded questions" })
          .click(),
      );
      yield* browser(() =>
        expect(field).toHaveValue("Retained local draft, not an answer."),
      );
      expect(
        (yield* calls(page)).filter(
          (call) => call.method === "interaction.respond",
        ),
      ).toHaveLength(0);
    }),
  ));

test("@desktop @desktop-webkit denied questions do not fall back to synthetic or cached answer controls", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* setup(page, "denied");
      yield* browser(() =>
        expect(page.getByText(/Interaction denied/u)).toBeVisible(),
      );
      yield* browser(() =>
        expect(
          page.getByRole("button", { exact: true, name: "Record answer" }),
        ).toHaveCount(0),
      );
      expect(
        (yield* calls(page)).some(
          (call) => call.method === "interaction.respond",
        ),
      ).toBe(false);
    }),
  ));
