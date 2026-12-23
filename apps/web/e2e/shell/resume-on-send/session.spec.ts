import { expect, type Page, test } from "@playwright/test";

import {
  LONG_TURNS,
  PROJECTS,
  replyTo,
  type SessionKey,
} from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  openIn,
  openQuestion,
  ownWords,
  projectUrl,
  seededOf,
  watchPage,
} from "../layout/shell.ts";

/** Every Node operation the page sends goes to this one address. */
const OPERATIONS = "**/panel/api/operations";

/** The operation a request to `OPERATIONS` names (its envelope's `payload.method`). */
const methodOf = (body: null | string): unknown => {
  const envelope: unknown = JSON.parse(body ?? "null");
  const payload: unknown =
    typeof envelope === "object" && envelope !== null
      ? Reflect.get(envelope, "payload")
      : undefined;
  return typeof payload === "object" && payload !== null
    ? Reflect.get(payload, "method")
    : undefined;
};

/**
 * A Session's own page on the seeded Node: the transcript the stand-in
 * Codex wrote, a Session that asks a person, one that failed, a record with
 * no turn, and a turn the person sends from the page.
 */
const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const openSession = async (
  page: Page,
  project: "docs" | "web",
  key: SessionKey,
) => {
  await openIn(
    page,
    await projectUrl(project, `/s/${idOf(await seededOf(), key)}`),
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};

test.describe("a Session's page on the seeded Node", () => {
  test(
    "shows every turn of the long transcript and the replies",
    { tag: "@flow:session-transcript" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openSession(page, "web", "main");
      await expect(
        page.getByRole("heading", { level: 1, name: "Web app thread" }),
      ).toBeVisible();
      await expect(
        conversation(page).getByRole("article", { name: "You" }),
      ).toHaveCount(LONG_TURNS.length);
      const [first] = LONG_TURNS;
      await expect(
        conversation(page).getByText(replyTo(first ?? "")),
      ).toBeVisible();
      await expectLayoutHolds(page);
      expectQuiet(watched);
    },
  );

  test(
    "shows the command each turn ran",
    { tag: "@flow:session-transcript" },
    async ({ page }) => {
      await openSession(page, "web", "review");
      // Every plain turn of the stand-in runs `git status` before it replies; the finished
      // tool call is one "Ran git status" line whose output stays folded until a click opens it.
      const step = conversation(page)
        .locator("[data-step-row]")
        .filter({ hasText: "git status" })
        .first();
      await expect(step).toContainText("Ran");
      await step.click();
      const detail = conversation(page).locator("[data-step-detail]").first();
      await expect(detail).toBeVisible();
      await expect(detail).toContainText("git status");
    },
  );

  test(
    "the back link returns to the Project",
    { tag: "@flow:session-transcript" },
    async ({ page }) => {
      await openSession(page, "web", "main");
      await page
        .getByRole("link", {
          name: new RegExp(`^Back to .*${PROJECTS.web.name}`, "u"),
        })
        .click();
      await expect(page).toHaveURL(await projectUrl("web"));
    },
  );

  test(
    "a Session that asks a person shows the question and its answers",
    { tag: "@flow:session-question" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openQuestion();
      await openSession(page, "docs", "question");
      // The question opens as an answer card in place (`Question`), not a status line.
      const card = page.getByRole("form", { name: "Question" });
      await expect(card).toContainText("Waiting for your answer");
      await expect(card).toContainText("Ship the docs today?");
      // The stand-in offers Yes and No; a person picks one of them.
      await expect(card.getByRole("radio", { name: "Yes" })).toBeVisible();
      await expect(card.getByRole("radio", { name: "No" })).toBeVisible();
      await expectLayoutHolds(page);
      expectQuiet(watched);
    },
  );

  test(
    "an answer the Node never got brings the question back with why, and the next send answers it",
    { tag: "@flow:session-answer" },
    async ({ page }) => {
      await openQuestion();
      await openSession(page, "docs", "question");
      const card = page.getByRole("form", { name: "Question" });
      await expect(card).toContainText("Ship the docs today?");
      // The network drops the answer on its way: the page cannot know whether it landed.
      await page.route(OPERATIONS, (route) =>
        methodOf(route.request().postData()) === "approval.respond"
          ? route.abort("connectionrefused")
          : route.fallback(),
      );
      // A person picks an answer by its row: the radio itself stays out of sight.
      await card.getByText("Yes", { exact: true }).click();
      await card.getByRole("button", { name: "Send answer" }).click();
      await expect(
        page.getByRole("alert").filter({
          hasText: "The Node did not answer, so the change may have been made.",
        }),
      ).toBeVisible();
      await expect(card).toBeVisible();
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await card.getByText("Yes", { exact: true }).click();
      await card.getByRole("button", { name: "Send answer" }).click();
      await expect(card).toHaveCount(0);
    },
  );

  test(
    "an answer picked before the transcript shows stays picked once it shows",
    { tag: "@flow:session-answer" },
    async ({ page }) => {
      await openQuestion();
      // The transcript's reads wait until the person has picked an answer.
      const held = Promise.withResolvers<boolean>();
      await page.route(OPERATIONS, async (route) => {
        if (methodOf(route.request().postData()) === "session.history.read")
          await held.promise;
        await route.fallback();
      });
      await openSession(page, "docs", "question");
      const card = page.getByRole("form", { name: "Question" });
      await expect(card).toContainText("Ship the docs today?");
      await expect(conversation(page)).toHaveCount(0);
      await card.getByText("Yes", { exact: true }).click();
      await expect(card.getByRole("radio", { name: "Yes" })).toBeChecked();
      held.resolve(true);
      await expect(conversation(page)).toBeVisible();
      await expect(card.getByRole("radio", { name: "Yes" })).toBeChecked();
      await expect(
        card.getByRole("button", { name: "Send answer" }),
      ).toBeEnabled();
    },
  );

  test(
    "a failed Session says it failed and why",
    { tag: "@flow:session-failed" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openSession(page, "web", "broken");
      const alert = page.getByRole("alert").filter({ hasText: "Failed" });
      await expect(alert).toBeVisible();
      // The Node's own words for the failed turn (`turn.show`), not the bucket's.
      await expect(alert).toContainText("ended the turn as failed.");
      await expect(alert).not.toContainText("Stopped on an error");
      await expectLayoutHolds(page);
      expectQuiet(watched);
    },
  );

  test(
    "a Session with no turn says it has no messages",
    { tag: "@flow:session-transcript" },
    async ({ page }) => {
      await openSession(page, "web", "shipped");
      await expect(
        page.getByText("This Session has no messages yet."),
      ).toBeVisible();
    },
  );

  test(
    "the composer sends a turn and the reply joins the transcript",
    { tag: "@flow:session-send" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openSession(page, "web", "work");
      const words = ownWords("Ship it after the review");
      const message = composer(page);
      await message.fill(words);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(message).toHaveValue("");
      await expect(
        conversation(page).getByRole("article", { name: "You" }).last(),
      ).toContainText(words);
      await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
        timeout: 60_000,
      });
      expectQuiet(watched);
    },
  );
});
