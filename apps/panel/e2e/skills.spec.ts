import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "./test-node/harness.js";
import { refuseMethod } from "./test-node/relay.js";
import {
  COMMITS,
  edit,
  remove,
  restore,
  SET_A,
  SET_B,
  setOf,
  SKILLS_SEEDED,
} from "./test-node/seed/seed-skills.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".artifacts",
  "app-skills",
);

const SHORT_DIGEST = "sha256:".length + 12;
const shortDigestOf = (digest: string) => digest.slice(0, SHORT_DIGEST);
const SET_A_DIGEST = shortDigestOf(setOf(SET_A, COMMITS.a).digest);
const SET_B_DIGEST = shortDigestOf(setOf(SET_B, COMMITS.b).digest);

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const rootOf = () => harnessOf().node.root;

const heading = (page: Page, name: string, level = 1) =>
  page.getByRole("heading", { level, name });

const openNavigation = async (page: Page) => {
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
};

const goTo = async (page: Page, link: string) => {
  await openNavigation(page);
  await page.getByRole("link", { exact: true, name: link }).click();
  await expect(heading(page, link)).toBeVisible();
};

/** Opens the Skills screen from the home screen. */
const open = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
  await goTo(page, "Skills");
};

/** Asks the screen to read one Workspace's skills. */
const read = async (page: Page, workspace: string) => {
  await page.getByLabel("Workspace key").fill(workspace);
  await page.getByRole("button", { name: "Read skills" }).click();
  await expect(heading(page, `Skills of ${workspace}`, 2)).toBeVisible();
};

const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

const screenshot = async (page: Page, name: string, project: string) => {
  await page.screenshot({
    fullPage: true,
    path: join(SHOTS, `${name}-${project}.png`),
  });
};

const skillCard = (page: Page, name: string) =>
  page.getByRole("listitem").filter({
    has: page.getByRole("heading", { exact: true, level: 3, name }),
  });

/** The value of one labelled fact in a part of the screen. */
const factOf = (scope: Locator, label: string) =>
  scope
    .locator("dl.meta > div")
    .filter({ has: scope.page().getByText(label, { exact: true }) })
    .locator("dd");

const status = (page: Page) => page.locator(".skills-status");

/** Makes the folders of the second set drift on the test Node: someone edits `lint` and deletes `deploy`. */
const drift = async (workspace: string) => {
  await restore(rootOf(), workspace, SET_B);
  await edit(rootOf(), workspace, "lint");
  await remove(rootOf(), workspace, "deploy");
};

test.describe("the Skills screen on a test Node", () => {
  test.beforeAll(async () => {
    run.harness = await startHarness();
  });

  test.afterAll(async () => {
    await run.harness?.stop();
  });

  test.beforeEach(async ({ page }) => {
    run.errors = await watchPage(page, harnessOf());
  });

  test.afterEach(() => {
    expect(run.errors, "console errors").toEqual([]);
  });

  test("browses a pinned set with one skill in sync, one edited and one missing", async ({
    page,
  }, testInfo) => {
    await drift(SKILLS_SEEDED.browse);
    await open(page);
    await read(page, SKILLS_SEEDED.browse);
    const set = page.locator("section.skills-set");
    await expect(factOf(set, "Set")).toHaveText(SET_B_DIGEST);
    await expect(factOf(set, "Source commit")).toHaveText(
      COMMITS.b.slice(0, 12),
    );
    await expect(factOf(set, "Revision")).toHaveText("1");
    await expect(
      page.getByText("Differs from the pin: 2 of 3 skills."),
    ).toBeVisible();
    const review = skillCard(page, "review");
    await expect(review.getByText("In sync.")).toBeVisible();
    await expect(review).toHaveAttribute("data-state", "in_sync");
    const lint = skillCard(page, "lint");
    await expect(lint.getByText("Edited here.")).toBeVisible();
    await expect(lint).toHaveAttribute("data-state", "edited");
    await expect(factOf(lint, "On this Node")).not.toHaveText("None");
    await expect(lint.getByText("2 pinned files")).toBeVisible();
    const deploy = skillCard(page, "deploy");
    await expect(deploy.getByText("Missing here.")).toBeVisible();
    await expect(deploy).toHaveAttribute("data-state", "missing");
    await expect(factOf(deploy, "On this Node")).toHaveText("None");
    await expect(
      page.getByText("This Workspace has no earlier set to restore."),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "browse", testInfo.project.name);
  });

  test("lists every drifted skill in the rollback preview, then restores the earlier set after the person confirms", async ({
    page,
  }, testInfo) => {
    await drift(SKILLS_SEEDED.rollback);
    await open(page);
    await read(page, SKILLS_SEEDED.rollback);
    await expect(
      factOf(page.locator("section.skills-set"), "Revision"),
    ).toHaveText("2");
    await page.getByRole("button", { name: "Preview rollback" }).click();
    await expect(heading(page, "Rollback preview", 3)).toBeVisible();
    await expect(
      page.getByText("Local edits block this rollback (2 skills)"),
    ).toBeVisible();
    const conflicts = page.getByRole("list", { name: "Local edits" });
    await expect(conflicts.getByRole("listitem")).toHaveCount(2);
    await expect(
      conflicts.getByRole("listitem").filter({ hasText: "lint" }),
    ).toContainText("Edited here.");
    await expect(
      conflicts.getByRole("listitem").filter({ hasText: "deploy" }),
    ).toContainText("Missing here.");
    await expect(
      page.getByRole("button", { name: "Confirm rollback" }),
    ).toHaveCount(0);
    await expect(page.getByText("No skill changes")).toHaveCount(0);
    await expectNoViolations(page);
    await screenshot(page, "rollback-blocked", testInfo.project.name);

    await restore(rootOf(), SKILLS_SEEDED.rollback, SET_B);
    await page.getByRole("button", { name: "Preview again" }).click();
    await expect(page.getByText("Local edits block")).toHaveCount(0);
    await expect(
      page.getByRole("list", { name: "Changes" }).getByRole("listitem"),
    ).toHaveText(["Update deploy", "Update lint"]);
    await expectNoViolations(page);
    await screenshot(page, "rollback-preview", testInfo.project.name);

    await page.getByRole("button", { name: "Confirm rollback" }).click();
    await expect(status(page)).toHaveText(
      new RegExp(
        `^Restored ${SET_A_DIGEST} as revision 3\\. Receipt \\S+\\.$`,
        "u",
      ),
    );
    const set = page.locator("section.skills-set");
    await expect(factOf(set, "Set")).toHaveText(SET_A_DIGEST);
    await expect(factOf(set, "Source commit")).toHaveText(
      COMMITS.a.slice(0, 12),
    );
    await expect(factOf(set, "Revision")).toHaveText("3");
    await expect(page.getByText("Every skill matches the pin.")).toBeVisible();
    await Promise.all(
      ["review", "lint", "deploy"].map((name) =>
        expect(skillCard(page, name)).toHaveAttribute("data-state", "in_sync"),
      ),
    );
    await expectNoViolations(page);
    await screenshot(page, "rollback-done", testInfo.project.name);
  });

  test("shows a refused confirmation, keeps the local edit, and previews it as blocking", async ({
    page,
  }, testInfo) => {
    await restore(rootOf(), SKILLS_SEEDED.refused, SET_B);
    await open(page);
    await read(page, SKILLS_SEEDED.refused);
    await page.getByRole("button", { name: "Preview rollback" }).click();
    await expect(
      page.getByRole("button", { name: "Confirm rollback" }),
    ).toBeVisible();
    await expect(page.getByText("Local edits block")).toHaveCount(0);

    // A person edits a skill after the preview: the Node must refuse, and keep the edit.
    await edit(rootOf(), SKILLS_SEEDED.refused, "lint");
    await page.getByRole("button", { name: "Confirm rollback" }).click();
    await expect(status(page)).toHaveText(
      "A local skill edit appeared since the preview. The Node kept it and restored nothing. Preview again.",
    );
    await expect(status(page)).toHaveAttribute("data-status", "failed");
    await expectNoViolations(page);
    await screenshot(page, "rollback-refused", testInfo.project.name);

    await page.getByRole("button", { name: "Read skills" }).click();
    await expect(
      skillCard(page, "lint").getByText("Edited here."),
    ).toBeVisible();
    await expect(factOf(page.locator("section.skills-set"), "Set")).toHaveText(
      SET_B_DIGEST,
    );
    await page.getByRole("button", { name: "Preview rollback" }).click();
    await expect(
      page.getByText("Local edits block this rollback (1 skill)"),
    ).toBeVisible();
  });

  test("shows the sync and the attach as unavailable, each naming its request", async ({
    page,
  }, testInfo) => {
    await open(page);
    const steps = page.locator("section.skills-steps");
    await expect(heading(page, "Not available in this panel", 2)).toBeVisible();
    const sync = steps.getByRole("listitem").filter({
      has: page.getByRole("heading", { level: 3, name: "Sync a new set" }),
    });
    await expect(sync).toContainText(
      "skills.sync.preview with an apply change",
    );
    await expect(sync).toContainText("CLI projection of skills sync");
    const attach = steps.getByRole("listitem").filter({
      has: page.getByRole("heading", {
        level: 3,
        name: "Attach a skill to an Agent",
      }),
    });
    await expect(attach).toContainText("Not on this Node yet.");
    await expect(attach).toContainText(
      "a skills list on the Agent spec (SKL-1e)",
    );
    await expect(steps.getByRole("button")).toHaveCount(0);
    await expectNoViolations(page);
    await screenshot(page, "unavailable", testInfo.project.name);
  });

  test("shows the empty state for a Workspace with nothing pinned, and says why a key is refused", async ({
    page,
  }) => {
    await open(page);
    await page.getByLabel("Workspace key").fill("Not A Key");
    await page.getByRole("button", { name: "Read skills" }).click();
    await expect(page.getByText("A Workspace key is lowercase")).toBeVisible();
    await expect(page.getByLabel("Workspace key")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await read(page, SKILLS_SEEDED.empty);
    await expect(
      page.getByText("No skills set is pinned for this Workspace yet."),
    ).toBeVisible();
    await expect(page.getByRole("list", { name: "Skills" })).toHaveCount(0);
    await expect(
      page.getByText("This Workspace has no earlier set to restore."),
    ).toBeVisible();
    await expectNoViolations(page);
  });

  test("names the requests a Node without skills sync must serve", async ({
    page,
  }) => {
    await refuseMethod(page, "skills.sync.show", "unsupported_method");
    await open(page);
    await page.getByLabel("Workspace key").fill(SKILLS_SEEDED.browse);
    await page.getByRole("button", { name: "Read skills" }).click();
    await expect(
      page.getByText("Not on this Node yet", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "The Node must serve skills.sync.show, skills.sync.preview and skills.sync.confirm.",
      ),
    ).toBeVisible();
    await expectNoViolations(page);
  });
});
