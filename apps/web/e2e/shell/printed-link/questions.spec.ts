import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../codex/faked.ts";
import { nodeClientOf, stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  inProject,
  openIn,
  projectUrl,
  stackOf,
} from "../layout/shell.ts";

/**
 * A worker that asks two questions at once, on the seeded Node: the stand-in
 * Codex (`codex-driver.ts`) asks them for a turn that starts with
 * `Ask twice:`, each question with two options and their descriptions, and
 * replies with each question's answers ("Answered: <first> | <second>").
 * The chat and the Inbox show the same request, and one answer from either
 * place settles it (`approval.respond` once). A Session asks a person from
 * its own worktree alone, so each test creates one on the Node, then sends
 * the turn from the page.
 */

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

/** The `approval.respond` calls the page made, in order. */
const responds: unknown[] = [];

test.beforeEach(({ page }) => {
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation?.method === "approval.respond")
      responds.push(operation.parameters);
  });
});

test.afterEach(async () => {
  responds.splice(0);
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/**
 * Creates and starts a worktree Session on the stand-in Codex in the Docs
 * Project, titled `title`, opens it and sends `words` from the composer.
 * Returns the page's address of it.
 */
const askFromChat = async (page: Page, title: string, words: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${title.replaceAll(" ", "_")}`;
  const { session } = await client.createSession(
    {
      commandId: `command_web_questions_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_questions_create_${key}` },
  );
  started.push(session.id);
  await client.startSession(
    {
      commandId: `command_web_questions_start_${key}`,
      expectedRevision: session.revision,
      sessionId: session.id,
    },
    { messageId: `request_web_questions_start_${key}` },
  );
  const stateOf = async (attempt: number) => {
    const shown = await client.showSession(
      { sessionId: session.id },
      { messageId: `request_web_questions_show_${key}_${String(attempt)}` },
    );
    return shown.session.state;
  };
  let attempt = 0;
  await expect
    .poll(() => stateOf((attempt += 1)), { timeout: 30_000 })
    .toBe("running");
  const url = await projectUrl("docs", `/s/${session.id}`);
  await openIn(page, url);
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  return url;
};

/** The card that asks both questions, in `place`. */
const questionsIn = (place: ReturnType<Page["getByRole"]>) =>
  place.getByRole("form", { name: "Questions" });

const STORE = /Which store should the release use\?/u;
const CHECKS = /Which checks must pass first\?/u;

const lastReply = (page: Page) =>
  conversation(page).getByRole("article", { name: "Reply" }).last();

test.describe("A worker's questions", { tag: "@flow:session-answer" }, () => {
  test("the chat asks both questions with their descriptions, and one answer continues the turn", async ({
    page,
  }) => {
    await askFromChat(page, "Plan the release", "Ask twice: plan the release");
    const card = questionsIn(conversation(page));
    await expect(card).toBeVisible({ timeout: 30_000 });
    const store = card.getByRole("group", { name: STORE });
    const checks = card.getByRole("group", { name: CHECKS });
    await expect(store).toContainText("One file beside the app.");
    await expect(checks).toContainText("Unit and end-to-end suites.");
    const send = card.getByRole("button", { name: "Send answers" });
    await store.getByText("SQLite").click();
    await expect(send).toBeDisabled();
    await checks
      .getByRole("textbox", { name: "Your own answer" })
      .fill("Run the smoke suite");
    await expectLayoutHolds(page);
    await send.click();
    await expect(lastReply(page)).toContainText(
      "Answered: SQLite | Run the smoke suite",
      { timeout: 60_000 },
    );
    await expect(card).toHaveCount(0);
    expect(responds).toHaveLength(1);
    expect(responds[0]).toMatchObject({
      answers: [["SQLite"], ["Run the smoke suite"]],
      decision: "answer",
    });
  });

  test("the Inbox shows the same request, and its answer settles the chat's card", async ({
    page,
  }) => {
    const session = await askFromChat(
      page,
      "Ship the docs",
      "Ask twice: ship the docs",
    );
    await expect(questionsIn(conversation(page))).toBeVisible({
      timeout: 30_000,
    });
    await openIn(page, await inProject("docs", "/inbox"));
    await page
      .getByRole("region", { name: "Inbox" })
      .locator("[data-inbox-row]")
      .filter({ hasText: "Ship the docs" })
      .first()
      .click();
    const card = questionsIn(page.getByRole("main"));
    await card
      .getByRole("group", { name: STORE })
      .getByText("Postgres")
      .click();
    await card
      .getByRole("group", { name: CHECKS })
      .getByText("Tests", { exact: true })
      .click();
    await card.getByRole("button", { name: "Send answers" }).click();
    await expect(card).toHaveCount(0, { timeout: 30_000 });
    await openIn(page, session);
    await expect(lastReply(page)).toContainText("Answered: Postgres | Tests", {
      timeout: 60_000,
    });
    await expect(questionsIn(conversation(page))).toHaveCount(0);
    expect(responds).toHaveLength(1);
  });
});
