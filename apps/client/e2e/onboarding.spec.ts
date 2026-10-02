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

/** The center and the directory say the Node is empty; nothing reads as a failure. */
const expectHonestEmptyState = async (page: Page) => {
  await expect(
    page
      .getByRole("region", { name: "Coordinator chat" })
      .getByRole("heading", { exact: true, name: "Get started" }),
  ).toBeVisible();
  await expect(
    page.getByText(/This Node has no active Workspace context yet/u),
  ).toBeVisible();
  await expect(page.getByText(/Couldn.t load Workspace context/u)).toHaveCount(
    0,
  );
  await expect(page.getByText(/Workspace directory/u)).toHaveCount(0);
};

const expectAccounts = async (work: Locator) => {
  const accounts = section(work, "2. Accounts");
  await expect(accounts.getByText("Signed in")).toBeVisible();
  await expect(
    accounts.getByText(/Maia uses your signed-in Claude Code CLI as it is/u),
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
  const bring = section(work, "3. Bring existing sessions");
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
  await expect(
    bring.getByText("Running elsewhere; Maia leaves it alone"),
  ).toBeVisible();
  await bring.getByRole("button", { name: `Adopt ${ENDED}` }).click();
  await bring.getByRole("button", { name: `Adopt ${CODEX}` }).click();
  await bring.getByRole("button", { name: "Preview adopting 2" }).click();
  await expect(bring.getByText(/Previewed; confirm to adopt/u)).toHaveCount(2);
  expect(await callsOf(page, "session.adopt.confirm")).toEqual([]);
  // A declined sheet sends nothing and stops the batch.
  await Effect.runPromise(declineNextSheet(page));
  await bring.getByRole("button", { name: "Confirm 2 adoptions" }).click();
  await expect(bring.getByText(/Not confirmed, or the answer/u)).toBeVisible();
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
  await expect(page.getByText(/No Workspaces yet/u)).toBeVisible();
  const work = page.getByRole("region", { exact: true, name: "Work" });
  await expect(
    work.getByRole("button", { name: "Get started" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(section(work, "1. Node")).toBeVisible();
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
    section(work, "4. Create your first Session").getByRole("button", {
      name: "New Session",
    }),
  ).toBeDisabled();
  const allowed = new Set<string>([
    ...COCKPIT_OPERATIONS,
    "presentation.catalog.show",
    "presentation.workspace-directory.show",
    "workspace.context.show",
  ]);
  const recorded = await calls(page);
  expect(
    recorded
      .map((call) => call.method)
      .filter((method) => !allowed.has(method)),
  ).toEqual([]);
  const axe = await new AxeBuilder({ page })
    .include('[aria-label="Work"]')
    .analyze();
  expect(axe.violations).toEqual([]);
  expect(errors).toEqual([]);
});

test("@desktop Get started stays reachable and hands off to the New Session sheet", async ({
  page,
}) => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  const errors = watchErrors(page);
  await page.goto("/");
  const work = page.getByRole("region", { exact: true, name: "Work" });
  await expect(
    work.getByRole("button", { exact: true, name: "Overview" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("3");
  await expect(
    work.getByRole("button", { exact: true, name: "Get started" }),
  ).toHaveAttribute("aria-pressed", "true");
  await section(work, "4. Create your first Session")
    .getByRole("button", { name: "New Session" })
    .click();
  await expect(page.getByRole("dialog", { name: "New Session" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("@mobile the Work sheet opens on Get started for a fresh Node", async ({
  page,
}) => {
  const errors = await openEmptyNode(page);
  await expectHonestEmptyState(page);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-empty-center.png` });
  await page.getByRole("button", { exact: true, name: "Work" }).click();
  const sheet = page.getByRole("dialog", { name: "Work" });
  await expectAccounts(sheet);
  const bring = await expectPrivateScan(page, sheet);
  await registerRepository(page, bring);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-get-started.png` });
  expect(errors).toEqual([]);
});
