import { expect, type Page, test } from "@playwright/test";

import { connectionRecord } from "../../../src/testing/usage-fixtures.ts";
import { answer, operationOf, refuseRead } from "../../codex/faked.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  openIn,
  urlOf,
  watchPage,
} from "../layout/shell.ts";
import { openAsShell } from "../layout/shell-host.ts";

/**
 * Settings, CLIs and accounts: a missing CLI offers Install, the Node
 * previews the exact release, the person confirms, and the receipt shows
 * under the row; an installed Codex offers Sign in, and the row shows the
 * device code and the address the Node gave; the Accounts block adds a
 * gateway on the Node's loopback by the name of the Node variable that
 * holds its key, never the key (D-356), except on the Desktop's page of
 * its own Node, which takes the key in a masked field. The run's Node must
 * install nothing and reach no vendor, so the page sees Codex as missing or
 * installed and the shell answers the writes as a Node would; the Node's
 * own tests cover the install, the sign-in and the gateway themselves, and
 * the Desktop's Rust tests its native sheet, which this harness has none of.
 */

type Json = Record<string, unknown>;

const AT = "2026-12-06T03:00:00.000Z";
const VERSION = "0.172.0";
const DIGEST = `sha256:${"c".repeat(64)}`;
const PROOF = "p".repeat(43);
const CONNECTION_ID = `connection_${"e".repeat(32)}`;
const USER_CODE = "WEB0-12345";
const VERIFICATION_URL = "https://auth.example.com/device";
const GATEWAY_ID = `connection_${"f".repeat(32)}`;
const GATEWAY_URL = "http://127.0.0.1:8080";
const REMOTE_URL = "https://gateway.example.com";
const KEY_ENV = "MAIA_GATEWAY_API_KEY";
const GATEWAY_KEY = "fake-e2e-gateway-key-never-kept";

const MISSING_CODEX = {
  auth: "none",
  binary: { found: false },
  executableApproved: false,
  executor: "codex-cli",
};

const INSTALLED_CODEX = {
  auth: "none",
  binary: {
    found: true,
    onNodePath: true,
    path: "/home/user/.local/bin/codex",
    version: VERSION,
  },
  executableApproved: true,
  executor: "codex-cli",
};

/** Codex installed with the person's own ChatGPT login, as `connection.detect` reports it. */
const SIGNED_IN_CODEX = {
  ...INSTALLED_CODEX,
  accountKind: "chatgpt",
  auth: "vendor-login",
};

const fieldOf = (parameters: unknown, name: string) =>
  typeof parameters === "object" && parameters !== null
    ? String(Reflect.get(parameters, name))
    : "";

const receiptOf = (
  commandId: string,
  method: string,
  target: { readonly id: string; readonly type: string },
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId: `receipt_web_${method.replaceAll(".", "_")}`,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: AT,
});

const CODEX_TARGET = { id: "codex-cli", type: "executor" };
const ACCOUNT_TARGET = { id: CONNECTION_ID, type: "connection" };

/** The Node's preview of the release, under the command id the page sent. */
const previewOf = (parameters: unknown): Json => ({
  actorId: "actor_local_user",
  commandId: fieldOf(parameters, "commandId"),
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

/** The Node's answer to the confirm: the install's receipt and the approval of the new binary. */
const installedOf = (parameters: unknown): Json => {
  const commandId = fieldOf(parameters, "commandId");
  expect(parameters).toEqual({
    commandId,
    executor: "codex-cli",
    inputDigest: DIGEST,
    proof: PROOF,
  });
  return {
    actorId: "actor_local_user",
    approval: receiptOf(commandId, "harness.approve", CODEX_TARGET),
    commandId,
    delivery: "new",
    executor: "codex-cli",
    inputDigest: DIGEST,
    installed: { binary: "/home/user/.local/bin/codex", version: VERSION },
    method: "harness.install.confirm",
    receipt: receiptOf(commandId, "harness.install.confirm", CODEX_TARGET),
  };
};

const accountOf = (name: string, revision: string) =>
  connectionRecord(CONNECTION_ID, name, {
    configRoot: { kind: "maia-managed", path: `/state/connections/${name}` },
    executor: "codex-cli",
    revision,
  });

/** The new Maia-managed account the create asked for, at revision 1. */
const createdOf = (parameters: unknown): Json => {
  expect(parameters).toMatchObject({
    configRootKind: "maia-managed",
    executor: "codex-cli",
  });
  const commandId = fieldOf(parameters, "commandId");
  return {
    commandId,
    connection: accountOf(fieldOf(parameters, "name"), "1"),
    delivery: "new",
    method: "connection.create",
    receipt: receiptOf(commandId, "connection.create", ACCOUNT_TARGET),
  };
};

/** The device-code sign-in the Node started in that account's folder. */
const signInOf =
  (name: () => string) =>
  (parameters: unknown): Json => {
    expect(parameters).toMatchObject({
      connectionId: CONNECTION_ID,
      expectedRevision: "1",
      flow: "device-code",
    });
    const commandId = fieldOf(parameters, "commandId");
    return {
      commandId,
      connection: accountOf(name(), "2"),
      delivery: "new",
      expectedRevision: "1",
      login: {
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        loginId: "login_web",
        userCode: USER_CODE,
        verificationUrl: VERIFICATION_URL,
      },
      method: "connection.login.start",
      receipt: {
        ...receiptOf(commandId, "connection.login.start", ACCOUNT_TARGET),
        aggregateRevision: "2",
        eventCursor: "2",
      },
    };
  };

/**
 * Shows the page this Codex in `connection.detect` and answers the writes
 * in `answers` as a Node would; every other request reaches the Node.
 * Returns the writes the page sent, and their parameters.
 */
const fakeNode = async (
  page: Page,
  codex: { readonly executor: string },
  answers: Readonly<Record<string, (parameters: unknown) => Json>>,
) => {
  const sent: { method: string; parameters: unknown }[] = [];
  await page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    const answerOf =
      operation === undefined ? undefined : answers[operation.method];
    if (operation !== undefined && answerOf !== undefined) {
      sent.push({ method: operation.method, parameters: operation.parameters });
      await answer(route, operation.messageId, answerOf(operation.parameters));
      return;
    }
    if (operation?.method !== "connection.detect") {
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
        { ...codex },
      ];
    await route.fulfill({ json, status: response.status() });
  });
  return sent;
};

/** The gateway the create asked for, its key by reference: the page named the variable and sent no key. */
const gatewayOf = (parameters: unknown): Json => {
  expect(parameters).toMatchObject({
    apiKeyEnv: KEY_ENV,
    baseUrl: GATEWAY_URL,
  });
  expect(parameters).not.toHaveProperty("apiKey");
  const commandId = fieldOf(parameters, "commandId");
  const name = fieldOf(parameters, "name");
  return {
    commandId,
    connection: connectionRecord(GATEWAY_ID, name, {
      configRoot: { kind: "maia-managed", path: `/state/connections/${name}` },
      executor: "gateway",
      gateway: { baseUrl: GATEWAY_URL, keyEnv: KEY_ENV },
    }),
    delivery: "new",
    keyCustody: "referenced",
    method: "connection.gateway.create",
    receipt: receiptOf(commandId, "connection.gateway.create", {
      id: GATEWAY_ID,
      type: "connection",
    }),
  };
};

/** The gateway the Desktop's create asked for: the key itself, which the Node stores, and no variable. */
const keyedGatewayOf = (parameters: unknown): Json => {
  expect(parameters).toMatchObject({
    apiKey: GATEWAY_KEY,
    baseUrl: GATEWAY_URL,
  });
  expect(parameters).not.toHaveProperty("apiKeyEnv");
  const commandId = fieldOf(parameters, "commandId");
  const name = fieldOf(parameters, "name");
  return {
    commandId,
    connection: connectionRecord(GATEWAY_ID, name, {
      configRoot: { kind: "maia-managed", path: `/state/connections/${name}` },
      executor: "gateway",
      gateway: { baseUrl: GATEWAY_URL },
    }),
    delivery: "new",
    keyCustody: "stored",
    method: "connection.gateway.create",
    receipt: receiptOf(commandId, "connection.gateway.create", {
      id: GATEWAY_ID,
      type: "connection",
    }),
  };
};

/** Whether the page's markup or storage holds `value`. */
const pageHolds = async (page: Page, value: string) => {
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
  const html = await page.content();
  return html.includes(value) || stored.includes(value);
};

const INSTALL = {
  ["harness.install.confirm"]: installedOf,
  ["harness.install.preview"]: previewOf,
};

const codexRow = (page: Page, action: string) =>
  page
    .getByRole("listitem")
    .filter({ hasText: "Codex CLI" })
    .filter({ has: page.getByRole("button", { exact: true, name: action }) });

const methodsOf = (sent: readonly { readonly method: string }[]) =>
  sent.map(({ method }) => method);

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
      const sent = await fakeNode(page, MISSING_CODEX, INSTALL);
      await openIn(page, await urlOf("/settings/clis"));
      const row = codexRow(page, "Install");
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
        `Installed: Codex CLI ${VERSION}, approved for Sessions. Receipt receipt_web_harness_install_confirm.`,
      );
      expect(methodsOf(sent)).toEqual([
        "harness.install.preview",
        "harness.install.confirm",
      ]);
      expectQuiet(watched);
    });

    test("Cancel installs nothing", async ({ page }) => {
      const sent = await fakeNode(page, MISSING_CODEX, INSTALL);
      await openIn(page, await urlOf("/settings/clis"));
      const row = codexRow(page, "Install");
      await expect(row).toBeVisible({ timeout: 20_000 });
      await row.getByRole("button", { exact: true, name: "Install" }).click();
      const review = page.getByRole("alertdialog");
      await review.getByRole("button", { exact: true, name: "Cancel" }).click();
      await expect(review).toHaveCount(0);
      expect(methodsOf(sent)).toEqual(["harness.install.preview"]);
    });

    test("an installed Codex signs a new account in with the device code the Node gives", async ({
      page,
    }) => {
      const watched = watchPage(page);
      let name = "";
      const sent = await fakeNode(page, INSTALLED_CODEX, {
        ["connection.create"]: (parameters) => {
          name = fieldOf(parameters, "name");
          return createdOf(parameters);
        },
        ["connection.login.start"]: signInOf(() => name),
      });
      await openIn(page, await urlOf("/settings/clis"));
      const row = codexRow(page, "Sign in");
      await expect(row).toBeVisible({ timeout: 20_000 });
      await row.getByRole("button", { exact: true, name: "Sign in" }).click();

      // The button leaves once the code shows: read the row by its name.
      const code = page
        .getByRole("listitem")
        .filter({ hasText: "Codex CLI" })
        .getByRole("status");
      await expect(code).toContainText(USER_CODE);
      await expect(code.getByRole("link")).toHaveAttribute(
        "href",
        VERIFICATION_URL,
      );
      await expect(code).toContainText(
        `Account ${name} takes the sign-in once you finish. Receipt receipt_web_connection_login_start.`,
      );
      expect(name).toMatch(/^codex-\d+$/u);
      expect(methodsOf(sent)).toEqual([
        "connection.create",
        "connection.login.start",
      ]);
      expectQuiet(watched);
    });

    test("a gateway account is added by naming its key's variable, never the key", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const sent = await fakeNode(page, INSTALLED_CODEX, {
        ["connection.gateway.create"]: gatewayOf,
      });
      await openIn(page, await urlOf("/settings/clis"));
      const add = page.getByRole("button", {
        exact: true,
        name: "Add a gateway",
      });
      await expect(add).toBeVisible({ timeout: 20_000 });
      await add.click();

      const dialog = page.getByRole("dialog", { name: "Add a gateway" });
      const name = dialog.getByLabel("Name", { exact: true });
      await expect(name).toHaveValue(/^gateway-\d+$/u);
      await expect(dialog.getByLabel("Key variable")).toHaveValue(KEY_ENV);
      await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      const url = dialog.getByLabel("Base URL");
      // A remote gateway stays with the terminal: the page refuses it, and
      // the stdin command takes it on the Node's machine.
      await url.fill(REMOTE_URL);
      const submit = dialog.getByRole("button", {
        exact: true,
        name: "Add gateway",
      });
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.",
      );
      await expect(dialog).toContainText(`--base-url ${REMOTE_URL}`);
      expect(sent).toEqual([]);

      await url.fill(GATEWAY_URL);
      const chosen = await name.inputValue();
      await expect(dialog).toContainText(
        `maia login gateway --name ${chosen} --base-url ${GATEWAY_URL} --api-key-stdin`,
      );
      await submit.click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("status").filter({ hasText: "Added gateway" }),
      ).toHaveText(
        `Added gateway ${chosen}. Receipt receipt_web_connection_gateway_create.`,
      );
      expect(methodsOf(sent)).toEqual(["connection.gateway.create"]);
      expect(sent[0]?.parameters).toMatchObject({ name: chosen });
      await expectNoHorizontalOverflow(page);
      expectQuiet(watched);
    });

    test("the Desktop's page of its own Node takes the gateway's key in a masked field", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const logged: string[] = [];
      page.on("console", (message) => logged.push(message.text()));
      const sent = await fakeNode(page, INSTALLED_CODEX, {
        ["connection.gateway.create"]: keyedGatewayOf,
      });
      await openAsShell(page, await urlOf("/settings/clis"), {
        secretEntry: true,
      });
      const add = page.getByRole("button", {
        exact: true,
        name: "Add a gateway",
      });
      await expect(add).toBeVisible({ timeout: 20_000 });
      await add.click();

      const dialog = page.getByRole("dialog", { name: "Add a gateway" });
      await expect(dialog.getByLabel("Key variable")).toHaveCount(0);
      const key = dialog.getByLabel("API key");
      await expect(key).toHaveAttribute("type", "password");
      await dialog.getByLabel("Base URL").fill(GATEWAY_URL);
      const submit = dialog.getByRole("button", {
        exact: true,
        name: "Add gateway",
      });
      // No key, no request.
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "Enter the gateway's API key.",
      );
      expect(sent).toEqual([]);

      await key.fill(GATEWAY_KEY);
      const chosen = await dialog
        .getByLabel("Name", { exact: true })
        .inputValue();
      await submit.click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("status").filter({ hasText: "Added gateway" }),
      ).toHaveText(
        `Added gateway ${chosen}. Receipt receipt_web_connection_gateway_create.`,
      );
      expect(methodsOf(sent)).toEqual(["connection.gateway.create"]);
      expect(sent[0]?.parameters).toMatchObject({ name: chosen });
      // The page keeps the key nowhere: not in its markup, storage or console.
      expect(await pageHolds(page, GATEWAY_KEY)).toBe(false);
      expect(logged.filter((line) => line.includes(GATEWAY_KEY))).toStrictEqual(
        [],
      );
      await expectNoHorizontalOverflow(page);
      expectQuiet(watched);
    });

    test("a refused key leaves the dialog open with its field emptied, and the refusal never repeats the key", async ({
      page,
    }) => {
      await refuseRead(page, "connection.gateway.create");
      await openAsShell(page, await urlOf("/settings/clis"), {
        secretEntry: true,
      });
      const add = page.getByRole("button", {
        exact: true,
        name: "Add a gateway",
      });
      await expect(add).toBeVisible({ timeout: 20_000 });
      await add.click();
      const dialog = page.getByRole("dialog", { name: "Add a gateway" });
      const key = dialog.getByLabel("API key");
      await dialog.getByLabel("Base URL").fill(GATEWAY_URL);
      await key.fill(GATEWAY_KEY);
      await dialog
        .getByRole("button", { exact: true, name: "Add gateway" })
        .click();
      // Read at once: submit empties the field before the Node answers.
      await expect(key).toHaveValue("");
      const refusal = dialog.getByRole("alert");
      await expect(refusal).toHaveText("The reader role may not do this.");
      await expect(dialog).toBeVisible();
      await expect(key).toHaveValue("");
      expect(await refusal.textContent()).not.toContain(GATEWAY_KEY);
      expect(await pageHolds(page, GATEWAY_KEY)).toBe(false);
    });

    test("an installed CLI shows the person's own login, read-only", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const sent = await fakeNode(page, SIGNED_IN_CODEX, {});
      await openIn(page, await urlOf("/settings/clis"));
      const row = page
        .getByRole("region", { name: "Coding CLIs" })
        .getByRole("listitem")
        .filter({ hasText: "Codex CLI" });
      await expect(row).toContainText(
        "Found at /home/user/.local/bin/codex. Your own Codex CLI login is signed in with ChatGPT.",
        { timeout: 20_000 },
      );
      await expect(row).toContainText("Maia reads it and never changes it.");
      await expectNoHorizontalOverflow(page);
      expect(sent).toEqual([]);
      expectQuiet(watched);
    });
  },
);
