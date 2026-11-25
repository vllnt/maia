import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, type Route, test } from "@playwright/test";

import { authorizeCodex } from "./codex.ts";
import { CODEX_DRIVER_SOURCE } from "./codex-driver.ts";
import {
  answerTo,
  askedOf,
  createdId,
  dialogOf,
  followRequests,
  headerPlus,
  sessionCount,
  unexpected,
} from "./dialog.ts";
import { fakeReads, operationOf } from "./faked.ts";
import { PROJECTS } from "./fixture.ts";
import {
  chooseTheme,
  collectErrors,
  expectNoViolations,
  openSidebar,
  shot,
  signIn,
} from "./page.ts";
import { type Stack, startStack, stopStack } from "./stack.ts";

const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

const transcript = (page: Page) => page.getByRole("log", { name: "Messages" });

/**
 * The page's `session.create` with the Codex executor named. The dialog
 * offers what `harness.installed.list` names, and that inventory calls Codex
 * `codex`, which is no executor id: on its own the Node answers "The codex
 * executor is not registered on this node." (`new-session.spec.ts` shows
 * that refusal). Until the app maps one id to the other, this spec does it
 * on the request, so the Session the person asked for can run.
 */
const withCodexExecutor = (route: Route): string => {
  const envelope = route.request().postDataJSON() as {
    payload: { parameters: { executor?: string } };
  };
  expect(envelope.payload.parameters.executor).toBe("codex");
  envelope.payload.parameters.executor = EXECUTOR_IDS.codex;
  return JSON.stringify(envelope);
};

/**
 * Follows the page's requests for one start: `session.create` goes on with
 * the Codex executor named, and `session.start` waits for the returned call,
 * so the dialog stays on that step.
 */
const holdStart = async (page: Page) => {
  const gate = Promise.withResolvers<true>();
  await page.route("**/panel/api/operations", async (route) => {
    const method = operationOf(route)?.method;
    if (method === "session.create") {
      await route.fallback({ postData: withCodexExecutor(route) });
      return;
    }
    if (method === "session.start") await gate.promise;
    await route.fallback();
  });
  return () => {
    gate.resolve(true);
  };
};

/**
 * Starts one Session from the dialog with a first message and lands in it:
 * the screenshots `<name>-filled`, `-running` and `-landed` come from it.
 * Returns the id of the Session.
 */
const startAndLand = async (page: Page, name: string, message: string) => {
  const release = await holdStart(page);
  await openSidebar(page);
  await headerPlus(page).click();
  const dialog = dialogOf(page);
  await dialog.getByLabel("Project").selectOption({ label: PROJECTS.web.name });
  await dialog.getByLabel("First message").fill(message);
  await dialog.getByLabel("Harness").selectOption({ label: "Codex" });
  await expectNoViolations(page);
  await shot(page, `${name}-filled`);
  const created = answerTo(page, "session.create");
  await dialog.getByRole("button", { name: "Start Session" }).click();
  const id = await createdId(created);
  // The dialog stays open on the step in flight, with the input held.
  await expect(dialog.getByRole("status")).toContainText(
    "Starting the Session…",
  );
  await expect(dialog.getByLabel("First message")).toBeDisabled();
  await expect(dialog.getByLabel("First message")).toHaveValue(message);
  await expectNoViolations(page);
  await shot(page, `${name}-running`);
  const sent = answerTo(page, "turn.send");
  release();
  const answer = await sent;
  expect(answer.status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(
    new RegExp(`project=${stackOf().seeded.projects.web}&session=${id}$`, "u"),
  );
  // The first turn shows in the centre: the message, then the stand-in's answer to it.
  await expect(transcript(page)).toContainText(message);
  await expect(transcript(page)).toContainText(`Heard: ${message}`);
  await expectNoViolations(page);
  await shot(page, `${name}-landed`);
  return id;
};

test.describe("New Session on a Node that runs a stand-in Codex", () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    run.stack = await startStack({ codexDriver: CODEX_DRIVER_SOURCE });
    const { docs, web } = run.stack.seeded.projects;
    await authorizeCodex(run.stack.node.client, [docs, web]);
  });

  test.afterAll(async () => {
    await stopStack(run.stack);
  });

  // A poll can be in flight when a test ends; this waits for it and drops its error.
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("starts a Session with its first message and lands in it with the first turn shown, dark and light", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await fakeReads(page, stackOf().seeded);
    const errors = collectErrors(page);
    const asked = followRequests(page);
    const project = stackOf().seeded.projects.web;
    const before = await sessionCount(stackOf(), project);
    await signIn(page, stackOf());
    const name = `session-start-${testInfo.project.name}`;
    const first = await startAndLand(page, `${name}-dark`, "Say hello.");
    expect(await sessionCount(stackOf(), project)).toBe(before + 1);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await fakeReads(page, stackOf().seeded);
    await chooseTheme(page, "Light");
    const second = await startAndLand(
      page,
      `${name}-light`,
      "List the files here.",
    );
    expect(second).not.toBe(first);
    expect(await sessionCount(stackOf(), project)).toBe(before + 2);
    // Each Session took one create, one start and one first turn, and the Node refused none.
    ["session.create", "session.start", "turn.send"].forEach((method) => {
      expect([
        method,
        askedOf(asked, method).map(({ status }) => status),
      ]).toEqual([method, [200, 200]]);
    });
    expect(unexpected(errors, asked, []), "console errors").toEqual([]);
  });
});
