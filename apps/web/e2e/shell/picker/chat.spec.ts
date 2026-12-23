import { expect, type Page, test } from "@playwright/test";

import { refuseRead, requestedOperation } from "../../codex/faked.ts";
import { replyTo, type SessionKey } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  openIn,
  ownWords,
  projectUrl,
  seededOf,
} from "../layout/shell.ts";

/**
 * The chat on the seeded Node when the Node says no: a send it refuses
 * keeps its words and offers Retry under the same command, a transcript it
 * cannot read says so with Retry, and the tools a turn ran show as tool
 * calls. The stand-in Codex wrote each transcript, with the `git status`
 * every plain turn runs.
 */
const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const openSession = async (page: Page, key: SessionKey) => {
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), key)}`),
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};

/** The command ids of the page's `turn.send` requests, in the order it sent them. */
const sentTurns = (page: Page) => {
  const ids: string[] = [];
  page.on("request", (request) => {
    const body = request.postData() ?? "";
    if (!body.includes('"method":"turn.send"')) return;
    const match = /"commandId":"(?<id>[^"]+)"/u.exec(body);
    if (match?.groups?.id !== undefined) ids.push(match.groups.id);
  });
  return ids;
};

/** The count of `session.history.read` requests the page sent, refused or answered. */
const historyReads = (page: Page) => {
  const reads = { count: 0 };
  page.on("request", (request) => {
    if (requestedOperation(request)?.method === "session.history.read")
      reads.count += 1;
  });
  return reads;
};

test.describe("the chat when the Node refuses", () => {
  test(
    "a refused send keeps its words, and Retry sends it under the same command",
    { tag: "@flow:session-send" },
    async ({ page }) => {
      const sent = sentTurns(page);
      await refuseRead(page, "turn.send");
      await openSession(page, "work");
      const words = ownWords("Retry me");
      const message = composer(page);
      await message.fill(words);
      await page.getByRole("button", { name: "Send message" }).click();
      const bubble = conversation(page)
        .getByRole("article", { name: "You" })
        .filter({ hasText: words });
      await expect(bubble).toContainText("Not sent");
      // Nothing reached the Node, so the composer keeps the words.
      await expect(message).toHaveValue(words);
      await page.unroute("**/panel/api/operations");
      await bubble.getByRole("button", { name: "Retry" }).click();
      await expect(bubble).not.toContainText("Not sent");
      await expect(message).toHaveValue("");
      await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
        timeout: 60_000,
      });
      expect(new Set(sent).size, "one command across the retry").toBe(1);
      await expectLayoutHolds(page);
    },
  );

  test(
    "a transcript the Node cannot read says so and offers Retry",
    { tag: "@flow:loading-and-errors" },
    async ({ page }) => {
      const reads = historyReads(page);
      await refuseRead(page, "session.history.read");
      await openSession(page, "main");
      const alert = page
        .getByRole("alert")
        .filter({ hasText: "Couldn't load the transcript" });
      await expect(alert).toBeVisible();
      // A failed read is not an empty Session.
      await expect(page.getByText("hand it a task")).toHaveCount(0);
      // A denied read settles: nothing reads the transcript again on its own (D-398).
      expect(reads.count, "the one refused read").toBe(1);
      await page.unroute("**/panel/api/operations");
      expect(reads.count, "no read before Retry").toBe(1);
      await alert.getByRole("button", { name: "Retry" }).click();
      await expect(alert).toBeHidden();
      await expect(
        conversation(page).getByRole("article", { name: "You" }).first(),
      ).toBeVisible();
      expect(reads.count, "one read for the one Retry").toBe(2);
    },
  );
});

test.describe(
  "the chat's transcript",
  { tag: "@flow:session-transcript" },
  () => {
    test("shows the tool a turn ran as a tool call beside the reply", async ({
      page,
    }) => {
      await openSession(page, "review");
      // A finished tool call is one line, a verb and its target, with its output folded; opening it shows the output.
      const step = conversation(page)
        .locator("[data-step-row]")
        .filter({ hasText: "git status" })
        .first();
      await expect(step).toContainText("Ran");
      await step.click();
      const detail = conversation(page).locator("[data-step-detail]").first();
      await expect(detail).toBeVisible();
      await expect(detail).toContainText("git status");
      // The tool call is the agent's, never a message of the person's.
      await expect(
        conversation(page)
          .getByRole("article", { name: "You" })
          .filter({ hasText: "git status" }),
      ).toHaveCount(0);
      await expectLayoutHolds(page);
    });
  },
);
