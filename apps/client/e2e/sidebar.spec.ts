import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  type CockpitFixture,
  installCockpitFixture,
  SMALL_FIXTURE,
} from "./cockpit-fixture";
import {
  installRenderCounter,
  renderCounts,
  resetRenderCounts,
} from "./render-counter";

const SCREENSHOTS = "../../.artifacts/cockpit-screenshots";

/** Eleven Sessions in one Project: three more than the tree lists. */
const DEEP_FIXTURE: CockpitFixture = {
  ...SMALL_FIXTURE,
  projectsPerWorkspace: 1,
  sessionsPerProject: 11,
  workspaces: 1,
};

/** One Workspace more than the tree lists, with one Session below each. */
const WIDE_FIXTURE: CockpitFixture = {
  ...SMALL_FIXTURE,
  projectsPerWorkspace: 1,
  sessionsPerProject: 1,
  workspaces: 101,
};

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

const REGION = "Workspaces, Projects and Sessions";

const tree = (page: Page) => page.getByRole("tree", { name: REGION });

/** The button that opens a row's page. */
const button = (page: Page, name: RegExp | string) =>
  tree(page).getByRole("button", { exact: true, name });

/** The row that holds that button; selection and expansion sit on the row. */
const row = (page: Page, name: RegExp | string) =>
  tree(page)
    .getByRole("treeitem")
    .filter({ has: page.getByRole("button", { exact: true, name }) });

const open = async (
  page: Page,
  path: string,
  fixture: CockpitFixture = SMALL_FIXTURE,
) => {
  await Effect.runPromise(installCockpitFixture(page, fixture));
  const errors = watchErrors(page);
  await page.goto(path);
  await expect(tree(page)).toBeVisible();
  return errors;
};

/** A triage key on the list page, once the row it selects shows. */
const triageKey = async (page: Page, key: string) => {
  const selected = page.locator('[aria-label$=", selected"]');
  const before = await selected
    .count()
    .then((count) =>
      count === 0 ? undefined : selected.getAttribute("aria-label"),
    );
  await page.keyboard.press(key);
  await expect.poll(() => selected.getAttribute("aria-label")).not.toBe(before);
};

// The small fixture holds three Workspaces of two Projects each, and three
// Sessions a Project: Workspace 0 holds Project 0 and Project 1, whose newest
// Session is session_0_2. Three Sessions need a person: session_0_0 failed,
// session_1_0 stalled and session_1_1 waits for approval. Project 3 holds
// one more failed Session, and Project 4 one more that waits.

test("@desktop @desktop-webkit the sidebar lists the Workspaces, Projects and Sessions of the Node", async ({
  page,
}) => {
  const errors = await open(page, "/");
  await expect(
    page.getByRole("complementary", {
      name: "Workspaces, Projects and Sessions",
    }),
  ).toBeVisible();
  await expect(tree(page).getByRole("treeitem")).toHaveCount(3);
  await expect(row(page, /^Workspace \d$/u)).toHaveText([
    /Workspace 0/u,
    /Workspace 1/u,
    /Workspace 2/u,
  ]);
  await expect(row(page, "Workspace 0")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(
    tree(page).getByRole("treeitem", { selected: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Expand Workspace 0" }).click();
  await expect(row(page, "Workspace 0")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(row(page, /^Project \d$/u)).toHaveText([
    /Project 0/u,
    /Project 1/u,
  ]);
  await page.getByRole("button", { name: "Expand Project 0" }).click();
  await expect(row(page, /^(Codex|Claude Code) …/u)).toHaveText([
    /…_0_2/u,
    /…_0_1/u,
    /…_0_0/u,
  ]);
  await expect(row(page, /…_0_0$/u)).toContainText("Failed");
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-sidebar.png` });
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a click on a Session opens it, selects its row and opens the rows above", async ({
  page,
}) => {
  const errors = await open(page, "/");
  await page.getByRole("button", { name: "Expand Workspace 0" }).click();
  await page.getByRole("button", { name: "Expand Project 0" }).click();
  await button(page, /…_0_1$/u).click();
  await expect(page).toHaveURL(/\/s\/session_0_1$/u);
  await expect(
    page.getByRole("region", { name: "Session session_0_1" }),
  ).toBeVisible();
  await expect(row(page, /…_0_1$/u)).toHaveAttribute("aria-selected", "true");
  await expect(row(page, "Project 0")).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Workspace 0")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(row(page, "Workspace 1")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(
    tree(page).getByRole("treeitem", { selected: true }),
  ).toHaveCount(1);
  await button(page, "Project 1").click();
  await expect(page).toHaveURL(/\/p\/project_1$/u);
  await expect(row(page, "Project 1")).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit the tree stays mounted while a person opens pages", async ({
  page,
}) => {
  const errors = await open(page, "/");
  await page.getByRole("button", { name: "Expand Workspace 0" }).click();
  await page.getByRole("button", { name: "Expand Project 0" }).click();
  await page.getByRole("button", { name: "Expand Project 1" }).click();
  // A mark on the tree's element: a remount would bring a new element.
  await tree(page).evaluate((element) => {
    element.dataset.mounted = "once";
  });
  await button(page, /…_0_1$/u).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/session_0_1$/u);
  await expect(row(page, /…_0_1$/u)).toHaveAttribute("aria-selected", "true");
  // Project 1 is open because the person opened it, not because the page is
  // inside it.
  await expect(row(page, "Project 1")).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Project 0")).toHaveAttribute("aria-expanded", "true");
  await expect(button(page, /…_0_1$/u)).toBeFocused();
  await expect(tree(page)).toHaveAttribute("data-mounted", "once");
  await button(page, /…_1_2$/u).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/session_1_2$/u);
  await expect(row(page, /…_1_2$/u)).toHaveAttribute("aria-selected", "true");
  await expect(row(page, /…_0_1$/u)).toHaveAttribute("aria-selected", "false");
  await expect(row(page, "Project 0")).toHaveAttribute("aria-expanded", "true");
  await expect(button(page, /…_1_2$/u)).toBeFocused();
  await expect(tree(page)).toHaveAttribute("data-mounted", "once");
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a triage key moves the selection and draws no row of the tree", async ({
  page,
}) => {
  await installRenderCounter(page);
  const errors = await open(page, "/sessions");
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await triageKey(page, "j");
  // The counter sees the tree's rows, so the zero below is not a miss.
  const seen = await renderCounts(page);
  expect(seen.sidebarRows).toBeGreaterThan(0);
  await resetRenderCounts(page);
  await triageKey(page, "j");
  await triageKey(page, "j");
  await triageKey(page, "k");
  const counts = await renderCounts(page);
  expect(counts.sidebarRows).toBe(0);
  expect(counts.sidebarTrees).toBe(0);
  // Opening a row still draws the tree.
  await page.getByRole("button", { name: "Expand Workspace 0" }).click();
  const opened = await renderCounts(page);
  expect(opened.sidebarRows).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a link to a Session opens its place in the tree", async ({
  page,
}) => {
  const errors = await open(page, "/s/session_3_0");
  await expect(row(page, /…_3_0$/u)).toHaveAttribute("aria-selected", "true");
  await expect(row(page, "Project 3")).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Workspace 1")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(row(page, "Workspace 0")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(row(page, "Project 2")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit the arrow keys move through the tree and Enter opens a Session", async ({
  page,
}) => {
  const errors = await open(page, "/");
  await button(page, "Workspace 0").focus();
  await page.keyboard.press("ArrowDown");
  await expect(button(page, "Workspace 1")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(button(page, "Workspace 0")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(page, "Workspace 0")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.keyboard.press("ArrowRight");
  await expect(button(page, "Project 0")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(page, "Project 0")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowRight");
  await expect(button(page, /…_0_2$/u)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(button(page, "Project 0")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, "Project 0")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(button(page, /…_0_2$/u)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/session_0_2$/u);
  await expect(row(page, /…_0_2$/u)).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a collapsed row says how many Sessions below it need attention", async ({
  page,
}) => {
  const errors = await open(page, "/");
  await expect(
    row(page, "Workspace 0").getByRole("img", { name: "3 need attention" }),
  ).toBeVisible();
  await expect(
    row(page, "Workspace 1").getByRole("img", { name: "1 needs attention" }),
  ).toBeVisible();
  await expect(
    row(page, "Workspace 2").getByRole("img", { name: "1 needs attention" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Expand Workspace 0" }).click();
  await expect(
    row(page, "Project 0").getByRole("img", { name: "1 needs attention" }),
  ).toBeVisible();
  await expect(
    row(page, "Project 1").getByRole("img", { name: "2 need attention" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Expand Project 1" }).click();
  await expect(row(page, /…_1_0$/u)).toContainText("Stalled");
  await expect(row(page, /…_1_1$/u)).toContainText("Needs approval");
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a Project lists its newest eight Sessions and counts the rest", async ({
  page,
}) => {
  const errors = await open(page, "/", DEEP_FIXTURE);
  await page.getByRole("button", { name: "Expand Workspace 0" }).click();
  // The failed Session is the oldest, so it falls under the cap, and the
  // collapsed Project still counts it.
  await expect(
    row(page, "Project 0").getByRole("img", { name: "1 needs attention" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Expand Project 0" }).click();
  await expect(row(page, /^(Codex|Claude Code) …/u)).toHaveText([
    /…0_10$/u,
    /…_0_9$/u,
    /…_0_8$/u,
    /…_0_7$/u,
    /…_0_6$/u,
    /…_0_5$/u,
    /…_0_4$/u,
    /…_0_3$/u,
  ]);
  await expect(row(page, "3 more Sessions")).toHaveCount(1);
  await expect(tree(page).getByRole("treeitem")).toHaveCount(11);
  await button(page, "3 more Sessions").click();
  await expect(page).toHaveURL(/\/p\/project_0$/u);
  await expect(row(page, "Project 0")).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a Session past the cap keeps its row while its page is open", async ({
  page,
}) => {
  const errors = await open(page, "/s/session_0_1", DEEP_FIXTURE);
  await expect(row(page, /…_0_1$/u)).toHaveAttribute("aria-selected", "true");
  await expect(row(page, /^(Codex|Claude Code) …/u)).toHaveCount(9);
  await expect(row(page, "2 more Sessions")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit past 100 Workspaces the tree says so and keeps the open one", async ({
  page,
}) => {
  const errors = await open(page, "/", WIDE_FIXTURE);
  await expect(tree(page).getByRole("treeitem")).toHaveCount(100);
  await expect(
    page
      .getByRole("complementary")
      .getByText(
        "Showing the first 100 of 101 Workspaces. Search to open the rest.",
      ),
  ).toBeVisible();
  // Workspace 99 sorts last by name, so the list leaves it out.
  await expect(row(page, "Workspace 99")).toHaveCount(0);
  await page.goto("/s/session_99_0");
  await expect(row(page, "Workspace 99")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(row(page, /…99_0$/u)).toHaveAttribute("aria-selected", "true");
  await expect(
    page
      .getByRole("complementary")
      .getByText(
        "Showing the first 100 of 101 Workspaces and the open one. Search to open the rest.",
      ),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a phone-width window has no sidebar", async ({
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  const errors = watchErrors(page);
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  await page.goto("/");
  await expect(
    page.getByRole("navigation", { exact: true, name: "Pages" }),
  ).toBeVisible();
  await expect(tree(page)).toHaveCount(0);
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await page.setViewportSize({ height: 960, width: 1440 });
  await expect(tree(page)).toBeVisible();
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(tree(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** The Node holds every read back (`never`) or refuses it (`refuse`). */
const nodeAnswers = (page: Page, answer: "never" | "refuse") =>
  page.addInitScript((mode) => {
    const bridge = Reflect.get(globalThis, "__TAURI_INTERNALS__") as {
      invoke: (command: string, parameters: unknown) => Promise<unknown>;
    };
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = (command, parameters) => {
      if (command !== "node_request") return invoke(command, parameters);
      return mode === "never"
        ? new Promise<never>(() => {
            // A read that never settles.
          })
        : Promise.reject(new Error("Synthetic unavailable"));
    };
  }, answer);

test("@desktop @desktop-webkit the sidebar says it is loading, not empty, before the Node answers", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  await nodeAnswers(page, "never");
  await page.goto("/");
  await expect(
    page.getByText("Loading your work…", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("complementary", { name: REGION })
      .getByText("Loading Workspaces…", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("No Workspaces yet.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit the sidebar does not call the Node empty when it cannot be reached", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  await nodeAnswers(page, "refuse");
  await page.goto("/");
  await expect(
    page.getByText("Can’t reach Maia.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("No Workspaces yet.")).toHaveCount(0);
  await expect(page.getByText("Loading Workspaces…")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop @desktop-webkit a browser without the Desktop host has no sidebar", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByText("Open Maia in the Desktop app to see your work."),
  ).toBeVisible();
  await expect(page.getByRole("complementary")).toHaveCount(0);
});
