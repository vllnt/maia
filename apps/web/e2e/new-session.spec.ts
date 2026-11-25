import { expect, type Page, test } from "@playwright/test";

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

const dialogOf = (page: Page) =>
  page.getByRole("dialog", { name: "New Session" });

const headerPlus = (page: Page) =>
  sidebarOf(page).getByRole("button", { exact: true, name: "New Session" });

/** The operation a request to the Node calls, read from its body. */
const methodOf = (body: null | string): string =>
  /"method":"([a-z.]+)"/u.exec(body ?? "")?.[1] ?? "";

/**
 * Follows the Node's refusals: each answer with an error status, by status
 * and operation. The browser logs each such answer as a console error.
 */
const followRefusals = (page: Page) => {
  const refusals: string[] = [];
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      response.url().endsWith("/panel/api/operations")
    )
      refusals.push(
        `${String(response.status())} ${methodOf(response.request().postData())}`,
      );
  });
  return refusals;
};

/**
 * The console errors other than the browser's line for each refusal the test
 * expects. Each refusal must be one of `expected`, and the browser logs one
 * line per refusal; nothing else may appear.
 */
const unexpected = (
  errors: readonly string[],
  refusals: readonly string[],
  expected: readonly string[],
) => {
  expect(refusals.filter((refusal) => !expected.includes(refusal))).toEqual([]);
  const logged =
    /^Failed to load resource: the server responded with a status of (\d{3}) .*\/panel\/api\/operations\)$/u;
  const rest = errors.filter((error) => !logged.test(error));
  expect(errors.length - rest.length).toBe(refusals.length);
  return rest;
};

/**
 * A Session the Node created has no native session until it starts, and the
 * test Node starts none, so the Node refuses the centre's transcript read.
 */
const NO_HISTORY = "404 session.history.read";

/** Waits for the Node's answer to `session.create` and returns its body. */
const createAnswer = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith("/panel/api/operations") &&
      (response.request().postData() ?? "").includes('"session.create"'),
  );

/** The id of the Session the Node created, from its answer. */
const createdId = async (page: Page, answer: Promise<unknown>) => {
  const response = (await answer) as Awaited<ReturnType<typeof createAnswer>>;
  const body = (await response.json()) as {
    readonly payload: { readonly result: { readonly session: { id: string } } };
  };
  expect(response.status()).toBe(200);
  return body.payload.result.session.id;
};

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

/**
 * Opens New Session from the header's "+" with the keyboard, presses Create
 * with no Project, then makes the Node refuse the create, and closes the
 * dialog: the screenshots `<name>-empty`, `-filled` and `-error` come from it.
 */
const refuseThenClose = async (page: Page, name: string) => {
  await openSidebar(page);
  await headerPlus(page).focus();
  await page.keyboard.press("Enter");
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Project")).toHaveValue("");
  await expect(dialog.getByLabel("Harness")).toHaveValue("");
  await expectNoViolations(page);
  await shot(page, `${name}-empty`);
  // Create Session with no Project says what is missing and sends nothing.
  await dialog.getByRole("button", { name: "Create Session" }).click();
  await expect(dialog).toContainText(
    "Choose the Project to create the Session in.",
  );
  await dialog.getByLabel("Project").selectOption({ label: PROJECTS.web.name });
  await dialog.getByLabel("Title").fill("Draft the release notes");
  // The test host has Codex alone; the Node has no executor by that id.
  await dialog.getByLabel("Harness").selectOption({ label: "Codex" });
  await expectNoViolations(page);
  await shot(page, `${name}-filled`);
  const answer = createAnswer(page);
  await dialog.getByRole("button", { name: "Create Session" }).click();
  const refused = await answer;
  expect(refused.status()).toBe(404);
  await expect(dialog.getByRole("alert")).toHaveText(
    "The codex executor is not registered on this node.",
  );
  await expect(dialog.getByLabel("Title")).toHaveValue(
    "Draft the release notes",
  );
  await expect(dialog.getByLabel("Harness")).toHaveValue("codex");
  await expectNoViolations(page);
  await shot(page, `${name}-error`);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(headerPlus(page)).toBeFocused();
  await closeSidebar(page);
};

test.describe("New Session on a test Node", () => {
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

  test("opens from the header from the keyboard, keeps the input on a refusal and gives focus back, dark and light", async ({
    page,
  }, testInfo) => {
    await fakeReads(page, stackOf().seeded);
    const errors = collectErrors(page);
    const refusals = followRefusals(page);
    await signIn(page, stackOf());
    await refuseThenClose(page, `new-session-${testInfo.project.name}-dark`);
    await chooseTheme(page, "Light");
    await refuseThenClose(page, `new-session-${testInfo.project.name}-light`);
    expect(
      unexpected(errors, refusals, ["404 session.create"]),
      "console errors",
    ).toEqual([]);
  });

  test("creates a Session from a project row's + with that Project chosen, and lands in it", async ({
    page,
  }, testInfo) => {
    await fakeReads(page, stackOf().seeded);
    const errors = collectErrors(page);
    const refusals = followRefusals(page);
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
    const documents = stackOf().seeded.projects.docs;
    await expect(dialog.getByLabel("Project")).toHaveValue(documents);
    await dialog.getByLabel("Title").fill("  Plan the launch  ");
    const answer = createAnswer(page);
    await dialog.getByRole("button", { name: "Create Session" }).click();
    const id = await createdId(page, answer);
    await expectLandedIn(page, {
      id,
      project: documents,
      title: "Plan the launch",
    });
    await expect(crumbsOf(page)).toContainText(PROJECTS.docs.name);
    await shot(page, `new-session-${testInfo.project.name}-dark-created`);
    await expectAccessibleInBothThemes(page);
    expect(
      unexpected(errors, refusals, [NO_HISTORY]),
      "console errors",
    ).toEqual([]);
  });

  test("hides the harness when the Node refuses its list, and lets the Node choose", async ({
    page,
  }) => {
    // The Node refuses `harness.installed.list` to the panel session today.
    await fakeReads(page, stackOf().seeded, { inventory: false });
    const errors = collectErrors(page);
    const refusals = followRefusals(page);
    await signIn(page, stackOf());
    await openSidebar(page);
    await headerPlus(page).click();
    const dialog = dialogOf(page);
    await dialog
      .getByLabel("Project")
      .selectOption({ label: PROJECTS.web.name });
    await dialog.getByLabel("Title").fill("Sort the backlog");
    await expect(dialog.getByLabel("Harness")).toHaveCount(0);
    const answer = createAnswer(page);
    await dialog.getByRole("button", { name: "Create Session" }).click();
    const id = await createdId(page, answer);
    await expectLandedIn(page, {
      id,
      project: stackOf().seeded.projects.web,
      title: "Sort the backlog",
    });
    await expect(crumbsOf(page)).toContainText(PROJECTS.web.name);
    await expectAccessibleInBothThemes(page);
    expect(
      unexpected(errors, refusals, ["403 harness.installed.list", NO_HISTORY]),
      "console errors",
    ).toEqual([]);
  });
});
