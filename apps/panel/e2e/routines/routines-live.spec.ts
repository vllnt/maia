import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import type { LocalNodeClient } from "@maiaos/sdk";
import {
  expect,
  type Locator,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";

import { collectErrors } from "../test-node/harness.js";
import { SEEDED } from "../test-node/seed/seed.js";
import { type ServedNode, startServedNode } from "../test-node/served.js";

/*
 * APP-2.3 on a real Node: a Routine created in the panel fires on the Node,
 * its run shows on the Runs screen within a minute, and a pause stops the
 * fires while a resume brings them back. Nothing here fakes an operation: the
 * built Node serves the built panel, the page signs in with the code
 * `maia panel open` prints, and the test causes an event through the SDK as a
 * person would, never through the database.
 *
 * The Node refuses a cron schedule that fires more often than every 15
 * minutes, so a cron Routine cannot fire twice inside one test. The cron test
 * sets two Routines up for one slot instead: one pauses and resumes before the
 * slot and fires at it, and one stays paused through it and fires nothing. An
 * event Routine has no shortest interval, so one Routine carries the whole
 * cycle there.
 */

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".artifacts",
  "app-2-3-live",
);

/** The ledger's KPI: a run shows on the Runs screen within a minute of its slot or event. */
const VISIBLE_WITHIN = 60_000;
/** The wait beyond the KPI that lets a late run fail the KPI assertion, not the wait. */
const LATE_MARGIN = 10_000;
/** How far ahead of its setup a cron slot lies: setup takes well under it, and the wait stays short. */
const SLOT_LEAD = 120_000;
/** The setup must end this long before the slot, or a fire could miss it. */
const SETUP_MARGIN = 10_000;
/** The Runs screen reads the Node every 10 seconds; one read takes far less than this. */
const READ_WINDOW = 45_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CRON_HANG_GUARD = 8 * MINUTE;
const EVENT_HANG_GUARD = 6 * MINUTE;

/**
 * Chromium logs each 4xx or 5xx response as a console error. The Node answers a
 * refused schedule with its typed error in an HTTP 500, since the Node API maps
 * no status for that code; the refusal step expects this one error, and no other.
 */
const REFUSED =
  "Failed to load resource: the server responded with a status of 500 (Internal Server Error)";

/** The event kind the event Routines follow; the test causes it by creating an Agent. */
const EVENT_KIND = "agent.created";

const NAMES = {
  control: "Control event",
  cron: "Slot cron",
  event: "Watched event",
  held: "Held cron",
} as const;

const run: { errors: string[]; served?: ServedNode } = { errors: [] };

const servedOf = (): ServedNode => {
  if (run.served === undefined) throw new Error("The test Node did not start.");
  return run.served;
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

const goTo = async (page: Page, name: string) => {
  await openNavigation(page);
  await page.getByRole("link", { exact: true, name }).click();
  await expect(heading(page, name)).toBeVisible();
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

/** Opens the page `maia panel open` printed and waits for the signed-in panel. */
const signIn = async (page: Page) => {
  await page.goto(await servedOf().pairingPage());
  await expect(heading(page, "Agents")).toBeVisible();
};

type Schedule =
  | { readonly event: string; readonly kind: "event" }
  | { readonly expression: string; readonly kind: "cron" };

const fillRoutine = async (page: Page, name: string, schedule: Schedule) => {
  await goTo(page, "New routine");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Executor").selectOption("codex-cli");
  await page.getByLabel("Prompt").fill(`Run ${name}.`);
  if (schedule.kind === "cron") {
    await page.getByLabel("Cron expression").fill(schedule.expression);
    await page.getByLabel("Time zone").fill("UTC");
  } else {
    await page.getByRole("radio", { name: "Event" }).check();
    await page.getByLabel("Event kind").fill(schedule.event);
  }
};

/** Creates an active Routine through the form: the preview, then the confirmation. */
const createRoutine = async (page: Page, name: string, schedule: Schedule) => {
  await fillRoutine(page, name, schedule);
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: "Create routine" }).click();
  await expect(page.getByRole("status")).toHaveText(`Created ${name} (active)`);
  await page.getByRole("button", { name: "Create another" }).click();
};

const routineCard = (page: Page, name: string) =>
  page.getByRole("listitem").filter({
    has: page.getByRole("heading", { exact: true, level: 2, name }),
  });

/** The value of one labelled fact on a card or a run. */
const factOf = (row: Locator, label: string) =>
  row
    .locator("dl.meta > div")
    .filter({ has: row.page().getByText(label, { exact: true }) })
    .locator("dd");

/** Pauses or resumes a Routine from the Routines screen and waits for the Node's answer. */
const change = async (page: Page, name: string, action: "Pause" | "Resume") => {
  await goTo(page, "Routines");
  const card = routineCard(page, name);
  await card.getByRole("button", { name: `${action} ${name}` }).click();
  await expect(card.getByRole("status")).toHaveText(
    action === "Pause" ? "Paused." : "Resumed.",
  );
  return card;
};

/** A time as the panel shows it: to the minute, in UTC. */
const minuteOf = (time: Date) =>
  `${time.toISOString().slice(0, 16).replace("T", " ")} UTC`;

const runsOf = (page: Page, name: string) =>
  page.locator("li.run").filter({ has: page.getByText(name, { exact: true }) });

/** What the Runs screen showed of a Routine's newest run, and how long after its slot it showed. */
type SeenRun = {
  readonly delay: number;
  readonly outcome: string;
  readonly reason: string;
  readonly scheduledAt: string;
  readonly trigger: string;
};

const textOf = async (locator: Locator) => (await locator.textContent()) ?? "";

/**
 * Waits for the Routine to show `count` runs, then reads the newest. The delay
 * is from the run's slot (the cron slot, or when the Node journaled the event)
 * to the moment the screen showed the run; `patience` bounds the wait.
 */
const seeRun = async (
  page: Page,
  wanted: { count: number; name: string; patience: number },
): Promise<SeenRun> => {
  const runs = runsOf(page, wanted.name);
  await expect(runs).toHaveCount(wanted.count, { timeout: wanted.patience });
  const seenAt = Date.now();
  const newest = runs.first();
  const scheduledAt =
    (await factOf(newest, "Scheduled")
      .locator("time")
      .getAttribute("datetime")) ?? "";
  return {
    delay: seenAt - Date.parse(scheduledAt),
    outcome: await textOf(factOf(newest, "Outcome")),
    reason: await textOf(factOf(newest, "Reason")),
    scheduledAt,
    trigger: await textOf(factOf(newest, "Trigger")),
  };
};

/** Waits until the Runs screen has read the Node once more than it had. */
const nextRead = async (page: Page) => {
  const status = page.locator(".runs-status");
  const before = await textOf(status);
  await expect(status).not.toHaveText(before, { timeout: READ_WINDOW });
};

/** A window in which the Node had two more chances to fire: two reads of the Runs screen. */
const quietWindow = async (page: Page) => {
  await nextRead(page);
  await nextRead(page);
};

/** Causes one `agent.created` event on the Node, as a person does: the preview of a new Agent, then its confirmation. */
const causeEvent = async (client: LocalNodeClient, index: number) => {
  const { items } = await client.listRoutines(
    { limit: 100 },
    { messageId: `request_live_cause_${String(index)}_routines` },
  );
  const seeded = items.find(({ name }) => name === SEEDED.routine);
  if (seeded === undefined) throw new Error("The seeded Routine is gone.");
  const agent = {
    change: {
      kind: "create",
      projectId: seeded.template.projectId,
      spec: {
        accountableActorId: "actor_local_user",
        harness: "claude-code",
        instruction: "Wait for a request.",
        name: `Event cause ${String(index)}`,
        placement: "local",
      },
    },
    commandId: `command_live_cause_${String(index)}`,
  } as const;
  const preview = await client.previewAgentChange(agent, {
    messageId: `request_live_cause_${String(index)}_preview`,
  });
  await client.confirmAgentChange(
    { ...agent, inputDigest: preview.inputDigest, proof: preview.proof },
    { messageId: `request_live_cause_${String(index)}_confirm` },
  );
};

const expectShownInTime = (seen: SeenRun, trigger: "cron" | "event") => {
  expect(seen.trigger).toBe(trigger);
  expect(["failed", "launching", "skipped", "started"]).toContain(seen.outcome);
  expect(
    seen.delay,
    "ms from the slot to the run on screen",
  ).toBeLessThanOrEqual(VISIBLE_WITHIN);
};

/** Notes the measured delay and the run's outcome on the test, for the reporters. */
const report = (info: TestInfo, label: string, seen: SeenRun) => {
  info.annotations.push({
    description: `${String(seen.delay)} ms after ${seen.scheduledAt}; outcome ${seen.outcome}${seen.reason === "" ? "" : ` (${seen.reason})`}`,
    type: label,
  });
};

test.describe("Routines that fire on a real Node", () => {
  test.skip(
    ({ isMobile }) => isMobile,
    "The timing proof runs at desktop width.",
  );

  test.beforeAll(async () => {
    run.served = await startServedNode();
  });

  test.afterAll(async () => {
    await run.served?.stop();
  });

  test.beforeEach(({ page }) => {
    run.errors = collectErrors(page);
  });

  test.afterEach(() => {
    expect(run.errors, "console errors").toEqual([]);
  });

  test("fires a cron Routine at its slot, shows the run within a minute, and keeps a paused Routine quiet", async ({
    page,
  }, testInfo) => {
    test.setTimeout(CRON_HANG_GUARD);
    await signIn(page);

    // The Node's own limit: nothing fires every minute.
    await fillRoutine(page, "Every minute", {
      expression: "* * * * *",
      kind: "cron",
    });
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("status")).toHaveText(
      "The schedule fires more often than every 5 minutes. Choose a longer interval.",
    );
    await expect
      .poll(() => run.errors, { message: "the Node's refusal" })
      .toEqual([REFUSED]);
    run.errors.splice(0);

    // Two Routines share one slot a couple of minutes ahead.
    const slot = new Date(
      Math.ceil((Date.now() + SLOT_LEAD) / MINUTE) * MINUTE,
    );
    const schedule = {
      expression: `${String(slot.getUTCMinutes())} ${String(slot.getUTCHours())} * * *`,
      kind: "cron",
    } as const;
    await createRoutine(page, NAMES.cron, schedule);
    await change(page, NAMES.cron, "Pause");
    const resumed = await change(page, NAMES.cron, "Resume");
    await expect(factOf(resumed, "Next fire")).toHaveText(minuteOf(slot));
    await createRoutine(page, NAMES.held, schedule);
    const held = await change(page, NAMES.held, "Pause");
    await expect(factOf(held, "Next fire")).toHaveCount(0);
    await expectNoViolations(page);
    expect(
      slot.getTime() - Date.now(),
      "ms left to the slot when the setup ended",
    ).toBeGreaterThan(SETUP_MARGIN);

    // The slot comes: the resumed Routine fires and shows, the paused one does not.
    await goTo(page, "Runs");
    const seen = await seeRun(page, {
      count: 1,
      name: NAMES.cron,
      patience: slot.getTime() - Date.now() + VISIBLE_WITHIN + LATE_MARGIN,
    });
    report(testInfo, "cron slot to run on screen", seen);
    expect(seen.scheduledAt).toBe(slot.toISOString());
    expectShownInTime(seen, "cron");
    await quietWindow(page);
    await expect(runsOf(page, NAMES.held)).toHaveCount(0);
    await expect(runsOf(page, NAMES.cron)).toHaveCount(1);
    await expectNoViolations(page);
    await page.screenshot({
      fullPage: true,
      path: join(SHOTS, "cron-runs.png"),
    });

    // A resume after the slot waits for the next one and does not replay it.
    const later = await change(page, NAMES.held, "Resume");
    await expect(factOf(later, "Next fire")).toHaveText(
      minuteOf(new Date(slot.getTime() + DAY)),
    );
    await goTo(page, "Runs");
    await quietWindow(page);
    await expect(runsOf(page, NAMES.held)).toHaveCount(0);
  });

  test("fires an event Routine on each event, shows each run within a minute, and honours pause and resume", async ({
    page,
  }, testInfo) => {
    test.setTimeout(EVENT_HANG_GUARD);
    const { client } = servedOf().node;
    const seeEvent = (name: string, count: number) =>
      seeRun(page, { count, name, patience: VISIBLE_WITHIN + LATE_MARGIN });
    await signIn(page);
    const event = { event: EVENT_KIND, kind: "event" } as const;
    await createRoutine(page, NAMES.event, event);
    await createRoutine(page, NAMES.control, event);
    await goTo(page, "Routines");
    await expect(factOf(routineCard(page, NAMES.event), "Schedule")).toHaveText(
      `On event ${EVENT_KIND}`,
    );

    // An event fires both Routines.
    await goTo(page, "Runs");
    await causeEvent(client, 1);
    const first = await seeEvent(NAMES.event, 1);
    report(testInfo, "event to run on screen", first);
    expectShownInTime(first, "event");
    expectShownInTime(await seeEvent(NAMES.control, 1), "event");
    await expectNoViolations(page);
    await page.screenshot({
      fullPage: true,
      path: join(SHOTS, "event-runs.png"),
    });

    // While paused, the Routine sees an event pass and fires nothing; the control fires.
    await change(page, NAMES.event, "Pause");
    await goTo(page, "Runs");
    await causeEvent(client, 2);
    expectShownInTime(await seeEvent(NAMES.control, 2), "event");
    await quietWindow(page);
    await expect(runsOf(page, NAMES.event)).toHaveCount(1);

    // After a resume it fires on the next event, and does not replay the one it missed.
    await change(page, NAMES.event, "Resume");
    await goTo(page, "Runs");
    await causeEvent(client, 3);
    const again = await seeEvent(NAMES.event, 2);
    report(testInfo, "event after resume to run on screen", again);
    expectShownInTime(again, "event");
    expectShownInTime(await seeEvent(NAMES.control, 3), "event");
    await expectNoViolations(page);
  });
});
