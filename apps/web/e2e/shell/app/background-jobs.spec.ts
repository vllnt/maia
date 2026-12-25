import { EXECUTOR_IDS, MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { expect, type Page, type Route, test } from "@playwright/test";

import { answer, operationOf } from "../../codex/faked.ts";
import { laySession } from "../../codex/faked/lay.ts";
import { nodeClientOf } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * A working Session's background jobs, on a Session of the seeded Node.
 * The test Node runs no harness, so the page sees the jobs this file lays
 * over `session.background.list`, and the stop's preview and confirmation
 * answer here too: the Node refuses the first preview, to show its words,
 * the next one seals the stop of the watcher job. `session.list` lays the
 * Session out as working. The Session row counts its running jobs, and the
 * Session tab lists them with Stop on the one job the harness can stop.
 */
type Json = Record<string, unknown>;

const STARTED = new Date(Date.now() - 12 * 60_000).toISOString();
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const REFUSAL = "The job changed while you looked. Try again.";
const WATCH = "Watch CI for the docs build";
const CHORD = "Control+Shift+S";

const jobsOf = (stopped: boolean): Json[] => [
  ...(stopped
    ? []
    : [
        {
          id: "job_watch",
          kind: "monitor",
          label: WATCH,
          marked: true,
          startedAt: STARTED,
          state: "running",
          stoppable: true,
        },
      ]),
  {
    id: "job_server",
    kind: "shell",
    label: "pnpm dev --port 4400",
    marked: false,
    startedAt: STARTED,
    state: "running",
    stoppable: false,
  },
  {
    endedAt: STARTED,
    id: stopped ? "job_watch" : "job_lint",
    kind: stopped ? "monitor" : "task",
    label: stopped ? WATCH : "Lint the docs",
    marked: false,
    startedAt: STARTED,
    state: stopped ? "stopped" : "completed",
    stoppable: false,
  },
];

const fieldOf = (parameters: unknown, field: string): unknown =>
  typeof parameters === "object" && parameters !== null
    ? Reflect.get(parameters, field)
    : undefined;

/** What the page sent to stop a job, in order. */
type StopCall = { readonly method: string; readonly parameters: unknown };

const refuse = (route: Route, messageId: unknown) =>
  route.fulfill({
    json: {
      correlationId: messageId,
      kind: "response",
      messageId: "response_web_fake",
      payload: {
        error: { code: "storage_conflict", message: REFUSAL, retryable: false },
        ok: false,
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
    status: 409,
  });

/** The Node's jobs of `sessionId`, and its answers to a stop: the first preview refused, the rest sealed. */
const fakeJobs = async (page: Page, sessionId: string) => {
  const calls: StopCall[] = [];
  const state = { previews: 0, stopped: false };
  const receipt = (commandId: unknown) => ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: STARTED,
    eventCursor: "1",
    method: "session.background.cancel.confirm",
    receiptId: `receipt_${String(commandId)}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: sessionId, type: "session-background" },
    updatedAt: STARTED,
  });
  await page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    const { parameters } = operation ?? {};
    if (
      operation === undefined ||
      !operation.method.startsWith("session.background.") ||
      fieldOf(parameters, "sessionId") !== sessionId
    ) {
      await route.fallback();
      return;
    }
    const { messageId, method } = operation;
    if (method === "session.background.list") {
      await answer(route, messageId, {
        jobs: jobsOf(state.stopped),
        method,
        observed: true,
        observedAt: new Date().toISOString(),
        sessionId,
      });
      return;
    }
    calls.push({ method, parameters });
    const commandId = fieldOf(parameters, "commandId");
    if (method === "session.background.cancel.preview") {
      state.previews += 1;
      if (state.previews === 1) {
        await refuse(route, messageId);
        return;
      }
      await answer(route, messageId, {
        commandId,
        inputDigest: DIGEST,
        job: jobsOf(false)[0],
        jobId: "job_watch",
        method,
        proof: PROOF,
        sessionId,
        validUntil: new Date(Date.now() + 60_000).toISOString(),
      });
      return;
    }
    state.stopped = true;
    await answer(route, messageId, {
      commandId,
      delivery: "new",
      jobId: "job_watch",
      method,
      receipt: receipt(commandId),
      sessionId,
    });
  });
  return { calls: () => calls };
};

/** A Session on the seeded Node in Docs, laid out as working. */
const workingSession = async (page: Page) => {
  const key = `${test.info().project.name}_${String(Date.now())}`;
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const { session } = await client.createSession(
    {
      commandId: `command_web_jobs_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title: `Background jobs of ${key}`,
      workspaceId: stack.seeded.workspaces.docs,
    },
    { messageId: `request_web_jobs_create_${key}` },
  );
  await laySession(page, session.id, { status: "working" });
  return session;
};

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};

const isPhone = () => test.info().project.name === "mobile";

/** Opens the Session tab: the chord on the desktop, the Session header's button on a phone. */
const openSessionTab = async (page: Page) => {
  await (isPhone()
    ? page.getByRole("button", { name: "Show Session details" }).click()
    : page.keyboard.press(CHORD));
  const tab = rightPanel(page).getByRole("tab", {
    exact: true,
    name: "Session",
  });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  return page.getByRole("tabpanel", { name: /^Session$/u });
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "a working Session's background jobs",
  { tag: "@flow:background-jobs" },
  () => {
    test("the row counts the running jobs, and the Session tab lists them and stops one after a confirmation", async ({
      page,
    }) => {
      test.skip(
        !["desktop", "mobile"].includes(test.info().project.name),
        "The desktop and phone widths cover the row and the tab; the tablets take the same paths.",
      );
      const guards = watchPage(page);
      const session = await workingSession(page);
      const jobs = await fakeJobs(page, session.id);

      // The Sessions list counts the two running jobs of the working Session.
      await openIn(page, await projectUrl("docs"));
      await showPanel(page);
      const row = rightPanel(page)
        .getByRole("region", { name: "Sessions" })
        .getByRole("link")
        .and(page.locator(`[href$="/s/${session.id}"]`));
      await expect(row).toContainText("Working · 2 background jobs");
      await shoot(page, `background-jobs-row-${test.info().project.name}`);

      // The Session tab lists every job, with its wait and one Stop.
      await openIn(page, await projectUrl("docs", `/s/${session.id}`));
      const panel = await openSessionTab(page);
      const section = panel.getByRole("region", { name: "Background jobs" });
      await expect(section.getByText(WATCH)).toBeVisible();
      await expect(
        section.getByText("Monitor · Running · 12 min ago"),
      ).toBeVisible();
      await expect(section.getByText("Waits")).toBeVisible();
      await expect(section.getByText("pnpm dev --port 4400")).toBeVisible();
      await expect(
        section.getByText("This harness cannot stop one job alone."),
      ).toBeVisible();
      await expect(
        section.getByText("Task · Finished · 12 min ago"),
      ).toBeVisible();
      const stop = section.getByRole("button", { name: `Stop ${WATCH}` });
      await expect(section.getByRole("button", { name: /^Stop / })).toHaveCount(
        1,
      );
      await expectLayoutHolds(page);
      await shoot(page, `background-jobs-tab-${test.info().project.name}`);

      // The Node refuses the first preview: its words show, and nothing stops.
      await stop.click();
      await expect(section.getByRole("alert")).toContainText(REFUSAL);

      // Cancel leaves the job running and confirms nothing.
      await stop.click();
      const dialog = page
        .getByRole("alertdialog", {
          name: "Stop this background job?",
        })
        .or(page.getByRole("dialog", { name: "Stop this background job?" }));
      await expect(dialog).toContainText(`Monitor job “${WATCH}”`);
      await expect(dialog).toContainText("the Session stops waiting on it");
      await shoot(page, `background-jobs-confirm-${test.info().project.name}`);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();

      // Confirmed, the stop goes to the Node under the preview's own command, and the list reads again.
      await stop.click();
      await dialog.getByRole("button", { name: "Stop job" }).click();
      await expect(section.getByRole("status")).toContainText("Stop sent.");
      await expect(
        section.getByText("Monitor · Stopped · 12 min ago"),
      ).toBeVisible();
      await expect(section.getByRole("button", { name: /^Stop / })).toHaveCount(
        0,
      );
      const calls = jobs.calls();
      expect(calls.map(({ method }) => method)).toEqual([
        "session.background.cancel.preview",
        "session.background.cancel.preview",
        "session.background.cancel.preview",
        "session.background.cancel.confirm",
      ]);
      const sealed = calls[2]?.parameters;
      expect(calls[3]?.parameters).toEqual({
        commandId: fieldOf(sealed, "commandId"),
        inputDigest: DIGEST,
        jobId: "job_watch",
        proof: PROOF,
        sessionId: session.id,
        validUntil: expect.any(String),
      });

      expect(guards.failed).toEqual(["session.background.cancel.preview 409"]);
      expect(
        guards.errors.filter(
          (error) => !/status of 409.*\/panel\/api\/operations/u.test(error),
        ),
      ).toEqual([]);
    });
  },
);
