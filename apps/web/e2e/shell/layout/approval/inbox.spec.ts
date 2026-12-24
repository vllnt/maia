import { expect, type Page, type Route, test } from "@playwright/test";

import { answer, operationOf } from "../../../codex/faked.ts";

import { expectLayoutHolds } from "../layout.ts";
import { expectQuiet, inProject, openIn, watchPage } from "../shell.ts";
import {
  DIGEST,
  dropRoutesAfterEach,
  fieldOf,
  iso,
  itemsOf,
  type Json,
  MINUTE,
  OPERATIONS,
  receiptOf,
  resultOf,
  VIEWER,
} from "./shared.ts";

/**
 * A bot's proposal waits in the Inbox (`inbox.list`, `inbox.show`) on the
 * seeded Node, laid over the Node's answers, and the person denies it
 * (`inbox.respond`).
 */

const BOT = "principal_release_bot";
const BOT_NAME = "release-bot";
const ITEM = `inbox_${"b".repeat(32)}`;
const OPERATION = "project.rename";
const INPUT = { name: "Docs site", projectId: "project_docs" };

const itemOf = (settled: boolean): Json => ({
  botName: BOT_NAME,
  createdAt: iso(-5 * MINUTE),
  itemId: ITEM,
  kind: "confirmation",
  principalId: VIEWER,
  revision: settled ? "2" : "1",
  schemaVersion: "maia.inbox/v1",
  state: settled ? "settled" : "open",
  updatedAt: settled ? iso(0) : iso(-5 * MINUTE),
});

const confirmationOf = (denied: boolean): Json => ({
  createdAt: iso(-5 * MINUTE),
  expiresAt: iso(60 * MINUTE),
  input: INPUT,
  inputDigest: "c".repeat(64),
  itemId: ITEM,
  operation: OPERATION,
  principalId: BOT,
  principalName: BOT_NAME,
  requestDigest: DIGEST,
  status: denied ? "denied" : "pending",
  targets: [],
  ...(denied ? { resolution: { actorId: VIEWER, resolvedAt: iso(0) } } : {}),
});

/**
 * Adds the bot's proposal to the Node's open Inbox items until the person
 * answers it. The page keeps to the limit the request asked for, as the
 * Node's does: the seeded Node fills a page, and the SDK refuses a longer one.
 */
const listedInbox = async (route: Route, answered: boolean) => {
  const operation = operationOf(route);
  const result = await resultOf(route);
  if (result === undefined) return;
  const limit = fieldOf(operation?.parameters, "limit");
  const kept = typeof limit === "number" ? limit - 1 : undefined;
  await answer(route, operation?.messageId, {
    method: "inbox.list",
    ...result,
    items: answered
      ? itemsOf(result)
      : [itemOf(false), ...itemsOf(result).slice(0, kept)],
  });
};

/** Answers `inbox.show` and `inbox.respond` for the proposal's item as the Node would; false for any other request. */
const answerProposal = async (route: Route, responds: unknown[]) => {
  const operation = operationOf(route);
  if (fieldOf(operation?.parameters, "itemId") !== ITEM) return false;
  const id = operation?.messageId;
  if (operation?.method === "inbox.show") {
    await answer(route, id, {
      confirmation: confirmationOf(responds.length > 0),
      item: itemOf(responds.length > 0),
      method: "inbox.show",
    });
    return true;
  }
  if (operation?.method !== "inbox.respond") return false;
  const commandId = fieldOf(operation.parameters, "commandId");
  responds.push(operation.parameters);
  await answer(route, id, {
    commandId,
    confirmation: confirmationOf(true),
    delivery: "new",
    item: itemOf(true),
    method: "inbox.respond",
    receipt: receiptOf(commandId, "inbox.respond", {
      id: ITEM,
      type: "inbox_item",
    }),
  });
  return true;
};

/** Lays a bot's proposal over the Node's Inbox, and answers `inbox.respond` as the Node would. */
const fakeProposal = async (page: Page) => {
  const responds: unknown[] = [];
  await page.route(OPERATIONS, async (route) => {
    if (operationOf(route)?.method === "inbox.list") {
      await listedInbox(route, responds.length > 0);
      return;
    }
    if (await answerProposal(route, responds)) return;
    await route.fallback();
  });
  return responds;
};

dropRoutesAfterEach();

test.describe("a bot's proposal in the Inbox", { tag: "@flow:inbox" }, () => {
  test("a bot's proposal in the Inbox names the bot, shows the operation and its input, and Deny answers it", async ({
    page,
  }) => {
    const responds = await fakeProposal(page);
    const watched = watchPage(page);
    await openIn(page, await inProject("web", "/inbox"));
    await page
      .getByRole("region", { name: "Inbox" })
      .locator("[data-inbox-row]")
      .filter({ hasText: "wants you to confirm a change" })
      .filter({ hasText: BOT_NAME })
      .first()
      .click();

    const card = page.getByRole("region", { exact: true, name: "Approval" });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByLabel("Request")).toHaveText(OPERATION);
    await expect(card.getByLabel("Input")).toContainText('"name": "Docs site"');
    await expect(
      card.getByRole("button", { name: /^Always in this Session/u }),
    ).toHaveCount(0);
    await card.getByText("Why am I being asked this?").click();
    await expect(card).toContainText(`${BOT_NAME} asks to run an operation.`);
    await expectLayoutHolds(page);

    await card.getByRole("button", { name: /^Deny/u }).click();
    await expect(page.getByText("Denied.", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    expect(responds).toHaveLength(1);
    expect(responds[0]).toMatchObject({
      decision: "deny",
      itemId: ITEM,
      requestDigest: DIGEST,
    });
    expectQuiet(watched);
  });
});
