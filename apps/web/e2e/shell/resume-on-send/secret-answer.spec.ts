import {
  INBOX_SCHEMA_VERSION,
  MAX_INBOX_PAGE_SIZE,
  NODE_API_PANEL_OPERATION_PATH,
} from "@maiaos/protocol";
import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../../seed/seed.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  projectUrl,
  seededOf,
  watchPage,
} from "../layout/shell.ts";
import { openAsShell, secretRequestsOf, sentOf } from "../layout/shell-host.ts";

/**
 * A Session's request for a secret (SECRET-REQUEST): the Inbox and the
 * Session show it. The Desktop app takes the value in a masked field and
 * shows the Node's receipt; a browser names the CLI command and offers no
 * field (D-356). The run's Node holds no Session that asks, so the page's
 * `inbox.list` answers carry one open request from the seeded "Review the
 * pull request". A test host's Node has no secret store, so the shell
 * answers the set as a Node with one does; the live check covers a real
 * Node.
 */

/** A name and a plainly fake value unique to this Playwright project and run. */
const runSecret = () => {
  const word = `${test.info().project.name}_${String(Date.now())}`;
  return {
    name: `E2E_${word.replaceAll("-", "_")}`,
    value: `fake-e2e-value-${word}`,
  };
};

const ITEM_ID = `inbox_${"e".repeat(32)}`;

/**
 * Adds one open request for `name` from `sessionId` to every `inbox.list`
 * answer the page reads, until the shell sends a confirmation: then the
 * card leaves, as the Node settles it once the name holds a value.
 */
const withSecretRequest = async (
  page: Page,
  sessionId: string,
  name: string,
) => {
  const at = new Date().toISOString();
  const card = {
    createdAt: at,
    itemId: ITEM_ID,
    kind: "secret_request",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: INBOX_SCHEMA_VERSION,
    secretName: name,
    sessionId,
    state: "open",
    updatedAt: at,
  };
  await page.route(`**${NODE_API_PANEL_OPERATION_PATH}`, async (route) => {
    const sent: unknown = route.request().postDataJSON();
    const method: unknown =
      typeof sent === "object" && sent !== null
        ? Reflect.get(Reflect.get(sent, "payload") as object, "method")
        : undefined;
    const settled = secretRequestsOf(page).some(
      ({ method }) => method === "secret.set.confirm",
    );
    if (method !== "inbox.list" || settled) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const json = (await response.json()) as {
      payload: { ok: boolean; result?: { items: unknown[] } };
    };
    // A page holds 50 items at most (`MAX_INBOX_PAGE_SIZE`): the card takes the last one's place.
    if (json.payload.ok && json.payload.result !== undefined)
      json.payload.result.items = [
        card,
        ...json.payload.result.items.slice(0, MAX_INBOX_PAGE_SIZE - 1),
      ];
    // The original length no longer holds: send the new body with its own.
    await route.fulfill({ json, status: response.status() });
  });
};

const secretRow = (page: Page, name: string) =>
  page.getByRole("button", {
    name: new RegExp(`asks for the secret ${name}`, "u"),
  });

/** Opens the request's detail: a narrow Inbox shows the list alone. */
const openRequest = async (page: Page, name: string) => {
  const form = page.getByRole("form", { name: `Set the secret ${name}` });
  const hint = page.getByText(`maia secret set ${name} --origin`);
  await expect(secretRow(page, name).first()).toBeVisible({ timeout: 20_000 });
  if (!(await form.or(hint).first().isVisible()))
    await secretRow(page, name).first().click();
};

/** Whether the page's markup or storage holds `value` anywhere. */
const pageHolds = async (page: Page, value: string) => {
  const html = await page.content();
  const stored = await page.evaluate(() =>
    [localStorage, sessionStorage]
      .flatMap((storage) =>
        Array.from({ length: storage.length }, (_, index) => {
          const key = storage.key(index) ?? "";
          return `${key}=${storage.getItem(key) ?? ""}`;
        }),
      )
      .join("\n"),
  );
  return html.includes(value) || stored.includes(value);
};

// An `inbox.list` read still in flight when the test ends: its handler finds its response disposed.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "a Session's request for a secret",
  { tag: "@flow:secret-answer" },
  () => {
    test("the Desktop app sets it in a masked field and shows the Node's receipt", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const logged: string[] = [];
      page.on("console", (message) => logged.push(message.text()));
      const { name, value } = runSecret();
      await withSecretRequest(page, idOf(await seededOf(), "review"), name);
      await openAsShell(page, await inProject("web", "/inbox"), {
        secretEntry: true,
      });
      await openRequest(page, name);
      const form = page.getByRole("form", { name: `Set the secret ${name}` });
      const field = form.getByLabel(`Value of ${name}`);
      await expect(field).toHaveAttribute("type", "password");
      await field.fill(value);
      await form
        .getByRole("textbox", { name: /https origin/u })
        .fill("https://api.example.com");
      await form.getByRole("button", { name: "Set the secret" }).click();

      const receipt = page.getByText(
        new RegExp(
          `^${name} set\\. Receipt receipt_shell_e2e \\(new\\)\\.$`,
          "u",
        ),
      );
      await expect(receipt).toBeVisible({ timeout: 20_000 });
      // The Node settled the request: its card leaves, the receipt stays.
      await expect(secretRow(page, name)).toHaveCount(0, { timeout: 20_000 });
      await expect(receipt).toBeVisible();
      // The value went to this machine's Node alone, through the two steps.
      const sent = await sentOf(page);
      expect(
        sent.filter(({ method }) => method.startsWith("secret.set.")),
      ).toStrictEqual([
        { method: "secret.set.preview", target: "local" },
        { method: "secret.set.confirm", target: "local" },
      ]);
      // The value went in the confirmation alone, under the preview's command.
      const [preview, confirm] = secretRequestsOf(page);
      expect(preview).toMatchObject({ name, valueLength: 0 });
      expect(confirm).toMatchObject({
        commandId: preview?.commandId,
        expectedRevision: "0",
        name,
        origin: "https://api.example.com",
        valueLength: value.length,
      });
      // The page keeps the value nowhere: not in its markup, storage or console.
      expect(await pageHolds(page, value)).toBe(false);
      expect(logged.filter((line) => line.includes(value))).toStrictEqual([]);
      expectQuiet(watched);
    });

    test("the Session shows what it asks for and opens the same answer", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { name } = runSecret();
      const sessionId = idOf(await seededOf(), "review");
      await withSecretRequest(page, sessionId, name);
      await openAsShell(page, await projectUrl("web", `/s/${sessionId}`), {
        secretEntry: true,
      });
      const asks = page.getByRole("region", {
        name: "Secrets this Session asks for",
      });
      await expect(asks).toBeVisible({ timeout: 20_000 });
      await asks.getByText(`Asks for the secret ${name}`).click();
      await expect(
        asks.getByRole("form", { name: `Set the secret ${name}` }),
      ).toBeVisible();
      await expect(asks.getByLabel(`Value of ${name}`)).toHaveAttribute(
        "type",
        "password",
      );
      expectQuiet(watched);
    });

    test("a browser names the CLI command and offers no field", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { name } = runSecret();
      await withSecretRequest(page, idOf(await seededOf(), "review"), name);
      await openIn(page, await inProject("web", "/inbox"));
      await openRequest(page, name);
      await expect(
        page.getByText(`maia secret set ${name} --origin <https origin>`),
      ).toBeVisible();
      await expect(
        page.getByText(/Answer this in the Maia app or with/u),
      ).toBeVisible();
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
      expectQuiet(watched);
    });
  },
);
