import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { MAX_AGENT_PAGE_SIZE } from "@maiaos/sdk";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "../test-node/harness.js";
import { overrideMethod } from "../test-node/relay.js";
import { SEEDED } from "../test-node/seed/seed.js";
import { ROUTINES_SEEDED } from "../test-node/seed/seed-routines.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".artifacts",
  "app-r",
);

/** The live Runs screen reads again on this period; a new run must show within a minute. */
const LIVE_WITHIN = 60_000;
/** The list reads the Node again every 30 seconds; a margin covers the read itself. */
const LIST_REREAD = 45_000;

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

const openNavigation = async (page: Page) => {
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
};

const goTo = async (page: Page, link: string, title = link) => {
  await openNavigation(page);
  await page.getByRole("link", { exact: true, name: link }).click();
  await expect(heading(page, title)).toBeVisible();
};

const open = async (page: Page, link: string, title = link) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
  await goTo(page, link, title);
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

const routineCard = (page: Page, name: string) =>
  page.getByRole("listitem").filter({
    has: page.getByRole("heading", { level: 2, name }),
  });

/** The value of one labelled fact on a Routine's card. */
const factOf = (card: Locator, label: string) =>
  card
    .locator("dl.meta > div")
    .filter({ has: card.page().getByText(label, { exact: true }) })
    .locator("dd");

const fire = (routineId: string, index: number) => ({
  id: `fire_${String(index).padStart(32, "0")}`,
  outcome: "started",
  recordedAt: "2026-11-24T08:00:05.000Z",
  routineId,
  scheduledAt: "2026-11-24T08:00:00.000Z",
  sessionId: "session_panel_live",
  triggerKind: "cron",
  turnId: "turn_panel_live",
  turnState: "running",
});

const routineFile = (
  id: string,
  extra: Readonly<Record<string, unknown>> = {},
) => ({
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
      host: "any",
      id,
      ["prompt_file"]: `${id}.md`,
      schedule: { times: ["07:30"], timezone: "UTC" },
      schema: "vllnt.routine/v1",
      ...extra,
    }),
  ),
  mimeType: "application/json",
  name: `${id}.json`,
});

const promptFile = (id: string) => ({
  buffer: Buffer.from("List the threads that wait on a reply.\n"),
  mimeType: "text/markdown",
  name: `${id}.md`,
});

test.describe("the Routines screens on a test Node", () => {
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

  test("lists the seeded Routines with their state, schedule, Agent, target and control", async ({
    page,
  }, testInfo) => {
    await open(page, "Routines");
    const active = routineCard(page, SEEDED.routine);
    await expect(active.getByText("0 9 * * * (UTC)")).toBeVisible();
    await expect(factOf(active, "Agent")).toHaveText("None");
    await expect(factOf(active, "Target")).toHaveText("New Session per run");
    await expect(
      active.getByRole("button", { name: `Pause ${SEEDED.routine}` }),
    ).toBeVisible();
    const paused = routineCard(page, ROUTINES_SEEDED.paused);
    await expect(
      paused.getByRole("button", { name: `Resume ${ROUTINES_SEEDED.paused}` }),
    ).toBeVisible();
    const owned = routineCard(page, ROUTINES_SEEDED.agentOwned);
    await expect(factOf(owned, "Agent")).toHaveText(SEEDED.agent);
    await expect(factOf(owned, "Target")).toHaveText("New Session per run");
    await expect(factOf(owned, "Executor")).toHaveCount(0);
    await expect(factOf(paused, "Executor")).toHaveText("codex-cli");
    await expect(
      owned.getByRole("button", {
        name: `Resume ${ROUTINES_SEEDED.agentOwned}`,
      }),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "routines", testInfo.project.name);
  });

  test("shows the Agent's home Session as the target of a Routine that continues it", async ({
    page,
  }) => {
    const { client } = harnessOf().node;
    const { items } = await client.listRoutines(
      { limit: 100 },
      { messageId: "request_panel_continue_list" },
    );
    const owned = items.find(({ name }) => name === ROUTINES_SEEDED.agentOwned);
    if (owned === undefined) throw new Error("The Agent's Routine is gone.");
    const continued = {
      ...owned,
      template: { ...owned.template, mode: "continue" },
    };
    await overrideMethod(page, "routine.list", () => ({
      result: {
        items: items.map((item) => (item.id === owned.id ? continued : item)),
        method: "routine.list",
      },
    }));
    await overrideMethod(page, "routine.show", (parameters) =>
      typeof parameters === "object" &&
      parameters !== null &&
      Reflect.get(parameters, "routineId") === owned.id
        ? {
            result: { fires: [], method: "routine.show", routine: continued },
          }
        : undefined,
    );
    await open(page, "Routines");
    const card = routineCard(page, ROUTINES_SEEDED.agentOwned);
    await expect(factOf(card, "Agent")).toHaveText(SEEDED.agent);
    await expect(factOf(card, "Target")).toHaveText("Agent's home Session");
    await expectNoViolations(page);
  });

  test("names the Agent of a Routine that appears after the list opened", async ({
    page,
  }) => {
    test.setTimeout(LIST_REREAD + LIVE_WITHIN);
    const { client } = harnessOf().node;
    const { items } = await client.listRoutines(
      { limit: 100 },
      { messageId: "request_panel_new_agent_list" },
    );
    const owned = items.find(({ name }) => name === ROUTINES_SEEDED.agentOwned);
    if (owned === undefined) throw new Error("The Agent's Routine is gone.");
    const agents = await client.listAgents(
      { limit: MAX_AGENT_PAGE_SIZE, projectId: owned.template.projectId },
      { messageId: "request_panel_new_agent_agents" },
    );
    const seeded = agents.items.find(({ id }) => id === owned.template.agentId);
    if (seeded === undefined) throw new Error("The seeded Agent is gone.");
    const created = {
      ...seeded,
      id: `agent_${"d".repeat(32)}`,
      spec: { ...seeded.spec, name: "Release keeper" },
    };
    const added = {
      ...owned,
      id: `routine_${"d".repeat(32)}`,
      name: "Release check",
      template: { ...owned.template, agentId: created.id },
    };
    await overrideMethod(page, "routine.list", (_parameters, call) => ({
      result: {
        items: call === 0 ? items : [...items, added],
        method: "routine.list",
      },
    }));
    await overrideMethod(page, "routine.show", (parameters) =>
      typeof parameters === "object" &&
      parameters !== null &&
      Reflect.get(parameters, "routineId") === added.id
        ? { result: { fires: [], method: "routine.show", routine: added } }
        : undefined,
    );
    await overrideMethod(page, "agents.list", () => ({
      result: { items: [...agents.items, created], method: "agents.list" },
    }));
    await open(page, "Routines");
    await expect(
      factOf(routineCard(page, ROUTINES_SEEDED.agentOwned), "Agent"),
    ).toHaveText(SEEDED.agent);
    await expect(
      factOf(routineCard(page, "Release check"), "Agent"),
    ).toHaveText("Release keeper", { timeout: LIST_REREAD });
  });

  test("pauses and resumes a Routine on the Node, then keeps the state after a reload", async ({
    page,
  }) => {
    await open(page, "Routines");
    const card = routineCard(page, SEEDED.routine);
    await card.getByRole("button", { name: `Pause ${SEEDED.routine}` }).click();
    await expect(card.getByRole("status")).toHaveText("Paused.");
    await card
      .getByRole("button", { name: `Resume ${SEEDED.routine}` })
      .click();
    await expect(card.getByRole("status")).toHaveText("Resumed.");
    await card.getByRole("button", { name: `Pause ${SEEDED.routine}` }).click();
    await expect(card.getByRole("status")).toHaveText("Paused.");
    await page.reload();
    await expect(heading(page, "Routines")).toBeVisible();
    const reloaded = routineCard(page, SEEDED.routine);
    await reloaded
      .getByRole("button", { name: `Resume ${SEEDED.routine}` })
      .click();
    await expect(reloaded.getByRole("status")).toHaveText("Resumed.");
    await expect(
      reloaded.getByRole("button", { name: `Pause ${SEEDED.routine}` }),
    ).toBeVisible();
    await expectNoViolations(page);
  });

  test("says so when the Routine changed on the Node after the list read it", async ({
    page,
  }) => {
    await open(page, "Routines");
    const card = routineCard(page, SEEDED.routine);
    await expect(card.getByText("No runs yet.")).toBeVisible();
    await expect(
      card.getByRole("button", { name: `Pause ${SEEDED.routine}` }),
    ).toBeVisible();
    const { client } = harnessOf().node;
    const { items } = await client.listRoutines(
      { limit: 10 },
      { messageId: "request_panel_conflict_list" },
    );
    const routine = items.find(({ name }) => name === SEEDED.routine);
    if (routine === undefined) throw new Error("The seeded Routine is gone.");
    const paused = await client.pauseRoutine(
      {
        commandId: "command_panel_conflict_pause",
        expectedRevision: routine.revision,
        routineId: routine.id,
      },
      { messageId: "request_panel_conflict_pause" },
    );
    try {
      await card
        .getByRole("button", { name: `Pause ${SEEDED.routine}` })
        .click();
      await expect(card.getByRole("status")).toHaveText(
        "Changed on the Node; reload and try again.",
      );
    } finally {
      await client.resumeRoutine(
        {
          commandId: "command_panel_conflict_resume",
          expectedRevision: paused.routine.revision,
          routineId: routine.id,
        },
        { messageId: "request_panel_conflict_resume" },
      );
    }
  });

  test("shows a new run on the Runs screen within a minute", async ({
    page,
  }, testInfo) => {
    const { items } = await harnessOf().node.client.listRoutines(
      { limit: 10 },
      { messageId: "request_panel_runs_routines" },
    );
    const routine = items.find(({ name }) => name === SEEDED.routine);
    if (routine === undefined) throw new Error("The seeded Routine is gone.");
    await overrideMethod(page, "routine.runs", (_parameters, call) => ({
      result: {
        items: call === 0 ? [] : [fire(routine.id, 1)],
        method: "routine.runs",
      },
    }));
    await open(page, "Runs");
    await expect(page.getByText("No runs yet.")).toBeVisible();
    const started = Date.now();
    const runs = page.locator("li.run");
    await expect(runs).toHaveCount(1, { timeout: LIVE_WITHIN });
    expect(Date.now() - started).toBeLessThan(LIVE_WITHIN);
    await expect(runs.getByText(SEEDED.routine)).toBeVisible();
    await expect(runs.getByText("started")).toBeVisible();
    await expect(runs.getByText("running")).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "runs", testInfo.project.name);
  });

  test("names the request a Node without routine.runs must serve", async ({
    page,
  }) => {
    await overrideMethod(page, "routine.runs", () => ({
      refusal: "unsupported_method",
    }));
    await open(page, "Runs");
    await expect(page.getByText("Not on this Node yet")).toBeVisible();
    await expect(
      page.getByText("The Node must serve routine.runs."),
    ).toBeVisible();
  });

  test("names the request when the Node rejects the routine.runs frame", async ({
    page,
  }) => {
    await overrideMethod(page, "routine.runs", () => ({
      refusal: "frame_invalid",
    }));
    await open(page, "Runs");
    await expect(page.getByText("Not on this Node yet")).toBeVisible();
    await expect(
      page.getByText("The Node must serve routine.runs."),
    ).toBeVisible();
  });

  test("creates a paused cron Routine after its preview and lists it", async ({
    page,
  }, testInfo) => {
    await open(page, "New routine");
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByText("Enter a name.")).toBeVisible();
    await page.getByLabel("Name").fill("Nightly check");
    await page.getByLabel("Executor").selectOption("codex-cli");
    await page.getByLabel("Prompt").fill("Check the nightly build.");
    await page.getByLabel("Cron expression").fill("0 2 * * *");
    await page.getByLabel("Time zone").fill("UTC");
    await page.getByLabel("Create paused").check();
    await expectNoViolations(page);
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("list", { name: "Next fires" })).toBeVisible();
    await expect(page.locator("#routine-preview-title")).toBeFocused();
    await expectNoViolations(page);
    await screenshot(page, "create-preview", testInfo.project.name);
    await page.getByRole("button", { name: "Create routine" }).click();
    await expect(page.getByRole("status")).toHaveText(
      "Created Nightly check (paused)",
    );
    await expect(
      page.getByRole("button", { name: "Create another" }),
    ).toBeFocused();
    await goTo(page, "Routines");
    await expect(
      routineCard(page, "Nightly check").getByRole("button", {
        name: "Resume Nightly check",
      }),
    ).toBeVisible();
  });

  test("creates a Routine owned by the seeded Agent with a new Session per run", async ({
    page,
  }) => {
    await open(page, "New routine");
    await page.getByLabel("Owning Agent").selectOption({ label: SEEDED.agent });
    await expect(page.getByLabel("Executor")).toHaveCount(0);
    await expect(
      page.getByRole("radio", { name: "New Session per run" }),
    ).toBeChecked();
    await expectNoViolations(page);
    await page.getByLabel("Name").fill("Agent nightly");
    await page.getByLabel("Prompt").fill("Check in on the nightly build.");
    await page.getByLabel("Cron expression").fill("0 4 * * *");
    await page.getByLabel("Time zone").fill("UTC");
    await page.getByLabel("Create paused").check();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("list", { name: "Next fires" })).toBeVisible();
    await page.getByRole("button", { name: "Create routine" }).click();
    await expect(page.getByRole("status")).toHaveText(
      "Created Agent nightly (paused)",
    );
    await goTo(page, "Routines");
    const card = routineCard(page, "Agent nightly");
    await expect(factOf(card, "Agent")).toHaveText(SEEDED.agent);
    await expect(factOf(card, "Target")).toHaveText("New Session per run");
    await expect(factOf(card, "Executor")).toHaveCount(0);
  });

  test("previews an event Routine with no next fires", async ({ page }) => {
    await overrideMethod(page, "routine.create.preview", (parameters) => ({
      result: {
        ...(typeof parameters === "object" ? parameters : {}),
        actorId: "actor_local_user",
        expiresAt: "2099-01-01T00:05:00.000Z",
        inputDigest: `sha256:${"a".repeat(64)}`,
        issuedAt: "2099-01-01T00:00:00.000Z",
        method: "routine.create.preview",
        nextFires: [],
        proof: "b".repeat(43),
        routineId: `routine_${"c".repeat(32)}`,
      },
    }));
    await open(page, "New routine");
    await page.getByLabel("Name").fill("On stop");
    await page.getByLabel("Prompt").fill("Write the stop summary.");
    await page.getByRole("radio", { name: "Event" }).check();
    await page.getByLabel("Event kind").fill("session.stopped");
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(
      page.getByText("Fires on each session.stopped event"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to edit" }).click();
    await expect(page.getByLabel("Event kind")).toHaveValue("session.stopped");
  });

  test("keeps focus in the preview when the Node does not answer the confirmation", async ({
    page,
  }) => {
    await overrideMethod(page, "routine.create.confirm", () => ({
      silence: true,
    }));
    await open(page, "New routine");
    await page.getByLabel("Name").fill("Refused check");
    await page.getByLabel("Executor").selectOption("codex-cli");
    await page.getByLabel("Prompt").fill("Check the build.");
    await page.getByLabel("Cron expression").fill("0 3 * * *");
    await page.getByLabel("Time zone").fill("UTC");
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.locator("#routine-preview-title")).toBeFocused();
    await page.getByRole("button", { name: "Create routine" }).click();
    await expect(page.getByRole("status")).toHaveText(
      "The Node did not answer, so the Routine may already exist. Try again to find out.",
    );
    await expect(page.locator("#routine-preview-title")).toBeFocused();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    run.errors = run.errors.filter((text) => !text.includes("net::ERR_FAILED"));
  });

  test("imports a portable routine file and refuses one Maia cannot run", async ({
    page,
  }, testInfo) => {
    await open(page, "Import", "Import routines");
    await page
      .getByLabel("Routine files")
      .setInputFiles([
        routineFile("inbox-sweep"),
        promptFile("inbox-sweep"),
        routineFile("tool-heavy", { tools: { agent: ["browser"] } }),
        promptFile("tool-heavy"),
      ]);
    const plan = page.getByRole("list", { name: "Import plan" });
    await expect(
      plan.getByText(/Cannot import \(tools_unsupported\)/u),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "import-plan", testInfo.project.name);
    await page.getByRole("button", { name: "Import inbox-sweep" }).click();
    const confirm = page.getByRole("button", {
      name: "Confirm import of inbox-sweep",
    });
    await expect(confirm).toBeFocused();
    await confirm.click();
    await expect(plan.getByText("Imported inbox-sweep (paused)")).toBeVisible();
    await goTo(page, "Routines");
    await expect(
      routineCard(page, "inbox-sweep").getByRole("button", {
        name: "Resume inbox-sweep",
      }),
    ).toBeVisible();
    await goTo(page, "Import", "Import routines");
    await page
      .getByLabel("Routine files")
      .setInputFiles([routineFile("inbox-sweep"), promptFile("inbox-sweep")]);
    await expect(
      plan.getByText("Already on this Node (unchanged)"),
    ).toBeVisible();
    await page.getByLabel("Routine files").setInputFiles([
      routineFile("inbox-sweep", {
        schedule: { times: ["09:00"], timezone: "UTC" },
      }),
      promptFile("inbox-sweep"),
    ]);
    await expect(
      plan.getByText(
        "A different Routine named inbox-sweep is on this Node; disable it, then import again.",
      ),
    ).toBeVisible();
  });

  test("drops a held preview when the person selects the files again", async ({
    page,
  }) => {
    await open(page, "Import", "Import routines");
    const files = page.getByLabel("Routine files");
    await files.setInputFiles([
      routineFile("night-sweep"),
      promptFile("night-sweep"),
    ]);
    await page.getByRole("button", { name: "Import night-sweep" }).click();
    await expect(
      page.getByRole("button", { name: "Confirm import of night-sweep" }),
    ).toBeVisible();
    await files.setInputFiles([
      routineFile("night-sweep", {
        schedule: { times: ["22:15"], timezone: "UTC" },
      }),
      promptFile("night-sweep"),
    ]);
    const plan = page.getByRole("list", { name: "Import plan" });
    await expect(plan.getByText("15 22 * * * (UTC)")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Confirm import of night-sweep" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Import night-sweep" }),
    ).toBeVisible();
  });
});
