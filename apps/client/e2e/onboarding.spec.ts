import AxeBuilder from "@axe-core/playwright";
import { COCKPIT_OPERATIONS } from "@maiaos/client-core/cockpit";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installCockpitFixture,
  recordedCalls,
  SMALL_FIXTURE,
} from "./cockpit-fixture";
import {
  declineNextSheet,
  installOnboardingFixture,
  sheets,
} from "./onboarding-fixture";

const SCREENSHOTS = "../../.artifacts/onboarding-screenshots";
const ENDED = "claude-code:0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const CODEX = "codex-cli:1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";

/** Console errors and uncaught exceptions fail every journey. */
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

const calls = (page: Page) => Effect.runPromise(recordedCalls(page));
const held = (page: Page) => Effect.runPromise(sheets(page));

const callsOf = async (page: Page, method: string) => {
  const recorded = await calls(page);
  return recorded.filter((call) => call.method === method);
};

const openEmptyNode = async (page: Page) => {
  await Effect.runPromise(installOnboardingFixture(page));
  const errors = watchErrors(page);
  await page.goto("/");
  return errors;
};

const section = (scope: Locator, name: string) =>
  scope.getByRole("region", { name });

/** Home on an empty Node is Get started; nothing reads as a failure. */
const expectHonestEmptyState = async (page: Page) => {
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Get started" }),
  ).toBeVisible();
  await expect(page.getByText(/Couldn.t/u)).toHaveCount(0);
  await expect(page.getByText(/unavailable/iu)).toHaveCount(0);
};

const expectAccounts = async (work: Locator) => {
  const accounts = section(work, "Accounts");
  await expect(accounts.getByText("Signed in")).toBeVisible();
  await expect(
    accounts.getByText("Uses your signed-in Claude Code."),
  ).toBeVisible();
  await expect(accounts.getByText("No account")).toBeVisible();
  await expect(
    accounts.getByText(
      "maia connection create --name codex --executor codex-cli --root system-default",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    accounts.getByText("maia login codex", { exact: true }),
  ).toBeVisible();
};

/** Metadata by default; titles after the explicit toggle and not before. */
const expectPrivateScan = async (page: Page, work: Locator) => {
  const bring = section(work, "Import Sessions");
  await expect(
    bring.getByText("3 sessions · 1 live · 1 ended · 1 unknown · 0 orphaned"),
  ).toBeVisible();
  await expect(bring.getByText(/Fix the build/u)).toHaveCount(0);
  const [first] = await callsOf(page, "discovery.sessions.list");
  expect(first?.parameters.includeContentFields).toBeUndefined();
  await bring.getByRole("button", { name: "Show titles" }).click();
  await expect(bring.getByText(/Fix the build/u)).toBeVisible();
  const scans = await callsOf(page, "discovery.sessions.list");
  expect(scans.at(-1)?.parameters.includeContentFields).toBe(true);
  return bring;
};

const registerRepository = async (page: Page, bring: Locator) => {
  await bring.getByRole("button", { name: "Register app" }).click();
  await bring
    .getByRole("button", { exact: true, name: "Register 1 as Projects" })
    .click();
  await expect(
    bring.getByText(
      "app: registered as project_app (receipt receipt_project_app)",
    ),
  ).toBeVisible();
  const registered = await callsOf(page, "project.register");
  expect(
    registered.map((call) => [call.parameters.name, call.parameters.rootPath]),
  ).toEqual([["app", "/work/app"]]);
};

const adoptWithSheets = async (page: Page, bring: Locator) => {
  await expect(bring.getByText("Running elsewhere")).toBeVisible();
  await bring.getByRole("button", { name: `Adopt ${ENDED}` }).click();
  await bring.getByRole("button", { name: `Adopt ${CODEX}` }).click();
  await bring.getByRole("button", { name: "Preview adopting 2" }).click();
  await expect(bring.getByText(/Ready; confirm to import/u)).toHaveCount(2);
  expect(await callsOf(page, "session.adopt.confirm")).toEqual([]);
  // A declined sheet sends nothing and stops the batch.
  await Effect.runPromise(declineNextSheet(page));
  await bring.getByRole("button", { name: "Confirm 2 adoptions" }).click();
  await expect(bring.getByText(/Not sure it went through/u)).toBeVisible();
  expect(await held(page)).toEqual(["session.adopt.confirm"]);
  expect(await callsOf(page, "session.adopt.confirm")).toEqual([]);
  await bring.getByRole("button", { name: "Confirm 2 adoptions" }).click();
  await expect(
    bring.getByText(/Session session_adopted \(stopped/u),
  ).toBeVisible();
  await expect(
    bring.getByText(/Adoption needs a system-default codex-cli Connection/u),
  ).toBeVisible();
  await expect(
    bring
      .getByRole("group", { name: `Adoption ${CODEX}` })
      .getByText(
        "maia connection create --name codex --executor codex-cli --root system-default",
        { exact: true },
      ),
  ).toBeVisible();
  expect(await held(page)).toEqual([
    "session.adopt.confirm",
    "session.adopt.confirm",
    "session.adopt.confirm",
  ]);
};

test("@desktop a fresh Node shows Get started and onboards: accounts, private scan, register, adopt", async ({
  page,
}) => {
  const errors = await openEmptyNode(page);
  await expectHonestEmptyState(page);
  const work = page.getByRole("region", { name: "Get started" });
  await expect(section(work, "This computer")).toBeVisible();
  await expectAccounts(work);
  const bring = await expectPrivateScan(page, work);
  await page.screenshot({
    fullPage: true,
    path: `${SCREENSHOTS}/desktop-get-started.png`,
  });
  await registerRepository(page, bring);
  await adoptWithSheets(page, bring);
  await page.screenshot({
    fullPage: true,
    path: `${SCREENSHOTS}/desktop-adoption-results.png`,
  });
  await expect(
    section(work, "First Session").getByRole("button", {
      name: "New Session",
    }),
  ).toBeDisabled();
  const allowed = new Set<string>(COCKPIT_OPERATIONS);
  const recorded = await calls(page);
  expect(
    recorded
      .map((call) => call.method)
      .filter((method) => !allowed.has(method)),
  ).toEqual([]);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  expect(errors).toEqual([]);
});

test("@desktop Get started stays reachable and hands off to the New Session sheet", async ({
  page,
}) => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Home" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Launcher" })
    .getByRole("textbox")
    .fill(">get started");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/start$/u);
  const work = page.getByRole("region", { name: "Get started" });
  await section(work, "First Session")
    .getByRole("button", { name: "New Session" })
    .click();
  await expect(page.getByRole("dialog", { name: "New Session" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("@mobile Home opens on Get started for a fresh Node", async ({ page }) => {
  const errors = await openEmptyNode(page);
  await expectHonestEmptyState(page);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-empty-center.png` });
  const sheet = page.getByRole("region", { name: "Get started" });
  await expectAccounts(sheet);
  const bring = await expectPrivateScan(page, sheet);
  await registerRepository(page, bring);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-get-started.png` });
  expect(errors).toEqual([]);
});
