import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "./test-node/harness.js";
import { refuseMethod } from "./test-node/relay.js";

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

/** The name the test Node gives itself: its profile. */
const nameOfNode = async () => {
  const { profile } = await harnessOf().node.client.status({
    messageId: "panel_e2e_node_name",
  });
  return profile;
};

/** A portable routine file that names `host`, with the prompt file it points at. */
const routineFiles = (id: string, host: string) => [
  {
    buffer: Buffer.from(
      JSON.stringify({
        enabled: false,
        engine: {
          cli: "codex",
          effort: "high",
          ["key_file"]: "unused",
          model: "any-model",
        },
        goal: "Sweep the inbox and file what needs an answer.",
        host,
        id,
        ["prompt_file"]: `${id}.md`,
        schedule: { times: ["07:30"], timezone: "UTC" },
        schema: "vllnt.routine/v1",
      }),
    ),
    mimeType: "application/json",
    name: `${id}.json`,
  },
  {
    buffer: Buffer.from("List the threads that wait on a reply.\n"),
    mimeType: "text/markdown",
    name: `${id}.md`,
  },
];

const openImport = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
  await page.getByRole("link", { exact: true, name: "Import" }).click();
  await expect(heading(page, "Import routines")).toBeVisible();
};

const refusedHost = (host: string) =>
  `Runs on host ${host}; import it on that Node or set host to any.`;

test.describe("the host of a routine file on a test Node", () => {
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

  test("is checked against the name the Node gives itself", async ({
    page,
  }) => {
    const profile = await nameOfNode();
    await openImport(page);
    await expect(page.getByRole("banner")).toContainText(profile);
    await page
      .getByLabel("Routine files")
      .setInputFiles([
        ...routineFiles("named-here", profile),
        ...routineFiles("named-elsewhere", "another-node"),
      ]);
    const plan = page.getByRole("list", { name: "Import plan" });
    await expect(plan.getByText(refusedHost("another-node"))).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Import named-here" }),
    ).toBeVisible();
    await expect(plan.getByText(refusedHost(profile))).toHaveCount(0);
  });

  test("refuses a file that names a host, with words, while the Node has not named itself", async ({
    page,
  }) => {
    const profile = await nameOfNode();
    await refuseMethod(page, "node.status", "authorization_failed");
    await openImport(page);
    await expect(page.getByRole("banner")).toContainText("This Node");
    await page
      .getByLabel("Routine files")
      .setInputFiles([
        ...routineFiles("named-here", profile),
        ...routineFiles("named-any", "any"),
      ]);
    const plan = page.getByRole("list", { name: "Import plan" });
    await expect(plan.getByText(refusedHost(profile))).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Import named-here" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Import named-any" }),
    ).toBeVisible();
  });
});
