import {
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from "@playwright/test";

import {
  answerTo,
  type Asked,
  askedOf,
  createdId,
  dialogOf,
  followRequests,
  headerPlus,
  sessionCount,
  unexpected,
} from "./dialog.ts";
import { fakeReads } from "./faked.ts";
import { PROJECTS } from "./fixture.ts";
import {
  chooseTheme,
  closeSidebar,
  collectErrors,
  crumbsOf,
  expectAccessibleInBothThemes,
  expectNoViolations,
  openSidebar,
  paneOf,
  setPane,
  shot,
  sidebarOf,
  signIn,
} from "./page.ts";
import { type Stack, startStack, stopStack } from "./stack.ts";

const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

/**
 * This Node runs no harness. A Session with no executor is one of the Node's
 * own agent, which needs a default provider pool the test Node has none of,
 * so the Node creates the Session and refuses its start.
 */
const NO_START = "500 session.start";
const NO_POOL = "Exactly one default Maia provider pool is required.";

/**
 * A Session the Node created has no native session until it starts, and this
 * Node starts none, so the Node refuses the centre's transcript read.
 */
const NO_HISTORY = "404 session.history.read";

/** The Node answered the awaited request with this status. */
const expectStatus = async (answer: Promise<Response>, status: number) => {
  const response = await answer;
  expect(response.status()).toBe(status);
};

const startButton = (dialog: Locator) =>
  dialog.getByRole("button", { name: "Start Session" });

const retryButton = (dialog: Locator) =>
  dialog.getByRole("button", { name: "Retry" });

/** The Session opened in the centre is the one the Node created: the address names it and Rename holds its title. */
const expectLandedIn = async (
  page: Page,
  { id, project, title }: { id: string; project: string; title: string },
) => {
  await expect(dialogOf(page)).toBeHidden();
  await expect(page).toHaveURL(
    new RegExp(`project=${project}&session=${id}$`, "u"),
  );
  await setPane(page, true);
  await paneOf(page).getByRole("tab", { name: "Details" }).click();
  await paneOf(page)
    .getByRole("button", { exact: true, name: "Rename" })
    .click();
  await expect(paneOf(page).getByLabel("Session title")).toHaveValue(title);
  await paneOf(page)
    .getByRole("button", { exact: true, name: "Cancel" })
    .click();
  await setPane(page, false);
};

/** The dialog after the Node refused the create: the step, the Node's words, the input as typed, and no Session. */
const expectCreateRefused = async (dialog: Locator) => {
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("Creating the Session failed.");
  await expect(alert).toContainText(
    "The codex executor is not registered on this node.",
  );
  await expect(alert).not.toContainText("The Session exists.");
  await expect(dialog.getByLabel("First message")).toHaveValue(
    "Draft the notes for the next release.",
  );
  await expect(dialog.getByLabel("Title")).toHaveValue(
    "Draft the release notes",
  );
  await expect(dialog.getByLabel("Harness")).toHaveValue("codex");
  await expect(dialog.getByLabel("First message")).toBeEnabled();
};

/**
 * Opens New Session from the header's "+" with the keyboard, presses Start
 * Session with nothing filled, then makes the Node refuse the create twice,
 * and closes the dialog: the screenshots `<name>-empty`, `-filled` and
 * `-error` come from it.
 */
const refuseThenClose = async (page: Page, name: string) => {
  await openSidebar(page);
  await headerPlus(page).focus();
  await page.keyboard.press("Enter");
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Project")).toHaveValue("");
  await expect(dialog.getByLabel("First message")).toHaveValue("");
  await expect(dialog.getByLabel("Harness")).toHaveValue("");
  await expectNoViolations(page);
  await shot(page, `${name}-empty`);
  // Start Session with nothing filled says what is missing and sends nothing.
  await startButton(dialog).click();
  await expect(dialog).toContainText(
    "Choose the Project to start the Session in.",
  );
  await expect(dialog).toContainText(
    "Write the first message for the Session.",
  );
  await dialog.getByLabel("Project").selectOption({ label: PROJECTS.web.name });
  await dialog
    .getByLabel("First message")
    .fill("Draft the notes for the next release.");
  await dialog.getByLabel("Title").fill("Draft the release notes");
  // The Node's inventory names Codex `codex`, and the Node has no executor by that id.
  await dialog.getByLabel("Harness").selectOption({ label: "Codex" });
  await expectNoViolations(page);
  await shot(page, `${name}-filled`);
  const refused = answerTo(page, "session.create");
  await startButton(dialog).click();
  await expectStatus(refused, 404);
  await expectCreateRefused(dialog);
  await expectNoViolations(page);
  await shot(page, `${name}-error`);
  const again = answerTo(page, "session.create");
  await retryButton(dialog).click();
  await expectStatus(again, 404);
  await expectCreateRefused(dialog);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(headerPlus(page)).toBeFocused();
  await closeSidebar(page);
};

/** The dialog after the Node created the Session and refused its start: it says so, links to it and holds the fields. */
const expectStartRefused = async (dialog: Locator) => {
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("Starting the Session failed.");
  await expect(alert).toContainText(NO_POOL);
  await expect(alert).toContainText("The Session exists.");
  await expect(alert).toContainText("the Node makes no second Session");
  await expect(
    alert.getByRole("link", { name: "Open the Session" }),
  ).toBeVisible();
  await expect(dialog.getByLabel("First message")).toBeDisabled();
};

/** Each operation the page sent for one Session went under one command ID, on the first try and on Retry. */
const expectOneCommandEach = (asked: readonly Asked[]) => {
  ["session.create", "session.start"].forEach((method) => {
    const ids = new Set(askedOf(asked, method).map((one) => one.commandId));
    expect([method, ids.size]).toEqual([method, 1]);
  });
};

test.describe("New Session on a Node that runs no harness", () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    run.stack = await startStack();
  });

  test.afterAll(async () => {
    await stopStack(run.stack);
  });

  // A poll can be in flight when a test ends; this waits for it and drops its error.
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("opens from the header from the keyboard, keeps the input on a refused create, retries the same command and gives focus back, dark and light", async ({
    page,
  }, testInfo) => {
    await fakeReads(page, stackOf().seeded);
    const errors = collectErrors(page);
    const asked = followRequests(page);
    const project = stackOf().seeded.projects.web;
    const before = await sessionCount(stackOf(), project);
    await signIn(page, stackOf());
    await refuseThenClose(page, `new-session-${testInfo.project.name}-dark`);
    await chooseTheme(page, "Light");
    await refuseThenClose(page, `new-session-${testInfo.project.name}-light`);
    // Two openings, each with a first try and a Retry under the same command ID.
    const creates = askedOf(asked, "session.create");
    expect(creates.map(({ status }) => status)).toEqual([404, 404, 404, 404]);
    expect(creates[1]?.commandId).toBe(creates[0]?.commandId);
    expect(creates[3]?.commandId).toBe(creates[2]?.commandId);
    expect(creates[2]?.commandId).not.toBe(creates[0]?.commandId);
    expect(askedOf(asked, "session.start")).toEqual([]);
    expect(await sessionCount(stackOf(), project)).toBe(before);
    expect(
      unexpected(errors, asked, ["404 session.create"]),
      "console errors",
    ).toEqual([]);
  });

  test("starts from a project row's + with that Project chosen: the Node creates the Session and refuses its start, Retry makes no second one, and the link opens it", async ({
    page,
  }, testInfo) => {
    await fakeReads(page, stackOf().seeded);
    const errors = collectErrors(page);
    const asked = followRequests(page);
    const documents = stackOf().seeded.projects.docs;
    const before = await sessionCount(stackOf(), documents);
    await signIn(page, stackOf());
    await openSidebar(page);
    const row = sidebarOf(page).getByRole("link", {
      exact: true,
      name: PROJECTS.docs.slug,
    });
    await row.hover();
    await sidebarOf(page)
      .getByRole("button", { name: `New Session in ${PROJECTS.docs.slug}` })
      .click();
    const dialog = dialogOf(page);
    await expect(dialog.getByLabel("Project")).toHaveValue(documents);
    await dialog.getByLabel("First message").fill("Plan the launch week.");
    await dialog.getByLabel("Title").fill("  Plan the launch  ");
    const created = answerTo(page, "session.create");
    const refused = answerTo(page, "session.start");
    await startButton(dialog).click();
    const id = await createdId(created);
    await expectStatus(refused, 500);
    await expectStartRefused(dialog);
    expect(await sessionCount(stackOf(), documents)).toBe(before + 1);
    await expectNoViolations(page);
    await shot(page, `new-session-${testInfo.project.name}-dark-exists`);
    const again = answerTo(page, "session.start");
    await retryButton(dialog).click();
    await expectStatus(again, 500);
    await expectStartRefused(dialog);
    expect(await sessionCount(stackOf(), documents)).toBe(before + 1);
    expectOneCommandEach(asked);
    expect(askedOf(asked, "turn.send")).toEqual([]);
    await dialog.getByRole("link", { name: "Open the Session" }).click();
    await expectLandedIn(page, {
      id,
      project: documents,
      title: "Plan the launch",
    });
    await expect(crumbsOf(page)).toContainText(PROJECTS.docs.name);
    await expectAccessibleInBothThemes(page);
    expect(
      unexpected(errors, asked, [NO_START, NO_HISTORY]),
      "console errors",
    ).toEqual([]);
  });

  test("hides the harness when the Node refuses its list, and lets the Node choose", async ({
    page,
  }) => {
    // The Node refuses `harness.installed.list` to the panel session today.
    await fakeReads(page, stackOf().seeded, { inventory: false });
    const errors = collectErrors(page);
    const asked = followRequests(page);
    await signIn(page, stackOf());
    await openSidebar(page);
    await headerPlus(page).click();
    const dialog = dialogOf(page);
    await dialog
      .getByLabel("Project")
      .selectOption({ label: PROJECTS.web.name });
    await dialog.getByLabel("First message").fill("Sort the backlog by age.");
    await dialog.getByLabel("Title").fill("Sort the backlog");
    await expect(dialog.getByLabel("Harness")).toHaveCount(0);
    const created = answerTo(page, "session.create");
    await startButton(dialog).click();
    const answer = await created;
    expect(answer.request().postData()).not.toContain('"executor"');
    const id = await createdId(created);
    await expectStartRefused(dialog);
    await dialog.getByRole("link", { name: "Open the Session" }).click();
    await expectLandedIn(page, {
      id,
      project: stackOf().seeded.projects.web,
      title: "Sort the backlog",
    });
    await expect(crumbsOf(page)).toContainText(PROJECTS.web.name);
    await expectAccessibleInBothThemes(page);
    expect(
      unexpected(errors, asked, [
        "403 harness.installed.list",
        NO_START,
        NO_HISTORY,
      ]),
      "console errors",
    ).toEqual([]);
  });
});
