import { expect, type Page, test } from "@playwright/test";

import { answer, operationOf } from "../faked.ts";

import { expectQuiet, openIn, urlOf, watchPage } from "./shell.ts";

/**
 * Settings, CLIs and accounts: a missing CLI offers Install, the Node
 * previews the exact release, the person confirms, and the receipt shows
 * under the row. The run's Node must install nothing, so the page sees
 * Codex as missing and the shell answers the preview and the confirm as a
 * Node would; the Node's own tests cover the install itself.
 */

const AT = "2026-12-06T03:00:00.000Z";
const VERSION = "0.172.0";
const DIGEST = `sha256:${"c".repeat(64)}`;
const PROOF = "p".repeat(43);

const MISSING_CODEX = {
  auth: "none",
  binary: { found: false },
  executableApproved: false,
  executor: "codex-cli",
};

/** The Node's preview of the release, under the command id the page sent. */
const previewOf = (commandId: string) => ({
  actorId: "actor_local_user",
  commandId,
  executor: "codex-cli",
  expiresAt: "2099-01-01T00:00:00.000Z",
  inputDigest: DIGEST,
  issuedAt: AT,
  method: "harness.install.preview",
  plan: {
    command: `<installer> @openai/codex@${VERSION}`,
    package: "@openai/codex",
    prefix: "/home/user/.local",
    publishedAt: "2026-11-24T10:00:00.000Z",
    version: VERSION,
  },
  proof: PROOF,
  state: "ready",
});

const receiptOf = (commandId: string, method: string, receiptId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "codex-cli", type: "executor" },
  updatedAt: AT,
});

/** The Node's answer to the confirm: the install's receipt and the approval of the new binary. */
const confirmedOf = (commandId: string) => ({
  actorId: "actor_local_user",
  approval: receiptOf(commandId, "harness.approve", "receipt_web_approval"),
  commandId,
  delivery: "new",
  executor: "codex-cli",
  inputDigest: DIGEST,
  installed: { binary: "/home/user/.local/bin/codex", version: VERSION },
  method: "harness.install.confirm",
  receipt: receiptOf(
    commandId,
    "harness.install.confirm",
    "receipt_web_install",
  ),
});

const commandIdOf = (parameters: unknown) =>
  typeof parameters === "object" && parameters !== null
    ? String(Reflect.get(parameters, "commandId"))
    : "";

/** Shows Codex as missing and answers its install as a Node would; every other request reaches the Node. */
const fakeCodexInstall = async (page: Page) => {
  const sent: string[] = [];
  await page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    if (operation === undefined) {
      await route.fallback();
      return;
    }
    if (operation.method === "harness.install.preview") {
      sent.push(operation.method);
      await answer(
        route,
        operation.messageId,
        previewOf(commandIdOf(operation.parameters)),
      );
      return;
    }
    if (operation.method === "harness.install.confirm") {
      sent.push(operation.method);
      const commandId = commandIdOf(operation.parameters);
      expect(operation.parameters).toEqual({
        commandId,
        executor: "codex-cli",
        inputDigest: DIGEST,
        proof: PROOF,
      });
      await answer(route, operation.messageId, confirmedOf(commandId));
      return;
    }
    if (operation.method !== "connection.detect") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const json = (await response.json()) as {
      payload: { ok: boolean; result?: { executors: { executor: string }[] } };
    };
    const result = json.payload.result;
    if (json.payload.ok && result !== undefined)
      result.executors = [
        ...result.executors.filter(({ executor }) => executor !== "codex-cli"),
        MISSING_CODEX,
      ];
    await route.fulfill({ json, status: response.status() });
  });
  return sent;
};

const codexRow = (page: Page) =>
  page
    .getByRole("listitem")
    .filter({ hasText: "Codex CLI" })
    .filter({
      has: page.getByRole("button", { exact: true, name: "Install" }),
    });

test.describe(
  "Set a coding CLI up from Settings",
  { tag: "@flow:cli-setup" },
  () => {
    // A read the page still has in flight when a test ends needs no answer.
    test.afterEach(async ({ page }) => {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });

    test("a missing CLI installs through the Node's preview, one confirm and a receipt", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const sent = await fakeCodexInstall(page);
      await openIn(page, await urlOf("/settings/clis"));
      const row = codexRow(page);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await row.getByRole("button", { exact: true, name: "Install" }).click();

      const review = page.getByRole("alertdialog", {
        name: `Install Codex CLI ${VERSION}?`,
      });
      await expect(review).toContainText("released 2026-11-24");
      await expect(review).toContainText("/home/user/.local");
      await review
        .getByRole("button", { exact: true, name: "Install" })
        .click();

      await expect(row.getByRole("status")).toHaveText(
        `Installed: Codex CLI ${VERSION}, approved for Sessions. Receipt receipt_web_install.`,
      );
      expect(sent).toEqual([
        "harness.install.preview",
        "harness.install.confirm",
      ]);
      expectQuiet(watched);
    });

    test("Cancel installs nothing", async ({ page }) => {
      const sent = await fakeCodexInstall(page);
      await openIn(page, await urlOf("/settings/clis"));
      const row = codexRow(page);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await row.getByRole("button", { exact: true, name: "Install" }).click();
      const review = page.getByRole("alertdialog");
      await review.getByRole("button", { exact: true, name: "Cancel" }).click();
      await expect(review).toHaveCount(0);
      expect(sent).toEqual(["harness.install.preview"]);
    });
  },
);
