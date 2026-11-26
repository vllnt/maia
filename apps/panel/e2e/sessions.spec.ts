import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import type { Session, SessionEvent, Turn } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "./test-node/harness.js";
import { overrideMethod, refuseMethod } from "./test-node/relay.js";
import { SEEDED } from "./test-node/seed.js";
import {
  chatSession,
  codingSession,
  completedTurn,
  heldTask,
  heldTasksResult,
  LEASE_ENDED,
  LEASE_LATER,
  receiptOf,
  runningTurn,
  SESSION_ID,
  sessionPlaceOf,
  turnEvents,
} from "./test-node/seed-sessions.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".artifacts",
  "app-s",
);

/** The transcript reads the Node again every 2 seconds; a new turn must show within 10. */
const LIVE_WITHIN = 10_000;

const TITLE = "Fix the flaky panel test";
const CHAT_TITLE = "Chat with Panel reviewer";
const CHAT_SESSION_ID = "session_panel_two";
const TASK_ONE = "task_panel_one";
const TASK_TWO = "task_panel_two";
const TASK_ONE_TITLE = "Stabilize the panel test";
const TASK_TWO_TITLE = "Read the flaky test log";
const NOT_HERE = "Tasks: not on this Node yet";
const UNAVAILABLE = "Tasks unavailable";
const BRANCH = "maia/fix-flaky-test";
const RUNNING_TURN = "turn_panel_running";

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

const goTo = async (page: Page, link: string) => {
  await openNavigation(page);
  await page.getByRole("link", { exact: true, name: link }).click();
  await expect(heading(page, link)).toBeVisible();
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

const placeOf = () => sessionPlaceOf(harnessOf().node.client, SEEDED.project);

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The protocol's `null`, which the lint forbids as a literal. */
const nil: null = JSON.parse("null");

const EVENTS_PER_PAGE = 32;

/**
 * One faked Session as the Node would keep it: the Session, its turns and the
 * events that name them. `add` records a turn and its events; `serve` answers
 * the Session's read methods at the relay from what the fake keeps at each
 * call, so a turn added later shows on the next read, as a turn the Node ran
 * would. `goal.show` answers "no goal" and `board.tasks.list` (PENDING(BRD-1h))
 * "no task held" unless a spec overrides them after `serve`.
 */
const fakeSession = (session: Session) => {
  const turns = new Map<string, Turn>();
  const events: SessionEvent[] = [];
  return {
    add: (turn: Turn) => {
      turns.set(turn.id, turn);
      events.push(...turnEvents(session.id, turn, events.length + 1));
    },
    serve: async (page: Page) => {
      await overrideMethod(page, "goal.show", () => ({
        result: {
          goal: nil,
          method: "goal.show",
          revision: nil,
          sessionId: session.id,
        },
      }));
      await overrideMethod(page, "board.tasks.list", () => ({
        result: heldTasksResult([]),
      }));
      await overrideMethod(page, "session.list", () => ({
        result: { items: [session], method: "session.list" },
      }));
      await overrideMethod(page, "session.show", () => ({
        result: { method: "session.show", session },
      }));
      await overrideMethod(page, "session.events.list", (parameters) => {
        const after = Number(field(parameters, "afterSessionCursor"));
        const later = events.filter(
          ({ sessionCursor }) => Number(sessionCursor) > after,
        );
        const items = later.slice(0, EVENTS_PER_PAGE);
        const last = items.at(-1);
        return {
          result: {
            headSessionCursor: String(events.length),
            items,
            method: "session.events.list",
            ...(later.length > items.length && last !== undefined
              ? { nextSessionCursor: last.sessionCursor }
              : {}),
            sessionId: session.id,
          },
        };
      });
      await overrideMethod(page, "turn.show", (parameters) => {
        const turn = turns.get(String(field(parameters, "turnId")));
        return turn === undefined
          ? { refusal: "resource_not_found" }
          : { result: { method: "turn.show", turn } };
      });
    },
  };
};

/** Opens the Sessions screen and the one Session in its list. */
const openSession = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
  await goTo(page, "Sessions");
  const list = page.getByRole("list", { name: "Sessions" });
  await list.getByRole("button", { name: new RegExp(TITLE, "u") }).click();
  await expect(
    page.getByRole("heading", { level: 2, name: TITLE }),
  ).toBeVisible();
};

const sessionRow = (page: Page, title: string) =>
  page
    .getByRole("list", { name: "Sessions" })
    .getByRole("listitem")
    .filter({ hasText: title });

/**
 * Serves the faked coding Session with one finished turn, and a chat Session
 * beside it in the list. A spec then answers `board.tasks.list` as it needs.
 */
const serveCodingAndChat = async (page: Page) => {
  const place = await placeOf();
  const node = fakeSession(codingSession(place));
  node.add(
    completedTurn(SESSION_ID, "turn_panel_one", {
      responseText: "It reads before the Node has answered.",
      text: "Why does the panel test flake?",
    }),
  );
  await node.serve(page);
  await overrideMethod(page, "session.list", () => ({
    result: {
      items: [codingSession(place), chatSession(place, CHAT_SESSION_ID)],
      method: "session.list",
    },
  }));
  return place;
};

/** Opens the Sessions screen on a Node whose list and detail the spec fakes. */
const openSessions = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
  await goTo(page, "Sessions");
};

/** The Sessions list and a Session's detail when the Node refuses `board.tasks.list` as `code`: both stay, and say `words` where the tasks would be. */
const expectKeptWhenTasksRefused = async (
  page: Page,
  project: string,
  { code, words }: { readonly code: string; readonly words: string },
) => {
  await serveCodingAndChat(page);
  await refuseMethod(page, "board.tasks.list", code);
  await openSessions(page);

  const coding = sessionRow(page, TITLE);
  await expect(coding).toBeVisible();
  await expect(coding).toContainText(words);
  await expect(coding).not.toContainText("No tasks held");
  await expect(coding.locator("code", { hasText: BRANCH })).toBeVisible();
  await expect(sessionRow(page, CHAT_TITLE)).toContainText(words);
  await expectNoViolations(page);
  await screenshot(page, `sessions-tasks-${code}`, project);

  await coding.getByRole("button").click();
  const detail = page.getByRole("region", { exact: true, name: "Session" });
  await expect(
    detail.getByRole("heading", { level: 2, name: TITLE }),
  ).toBeVisible();
  await expect(
    detail.getByRole("heading", { level: 2, name: "Held tasks" }),
  ).toBeVisible();
  await expect(
    detail.getByRole("status").filter({ hasText: words }),
  ).toBeVisible();
  await expect(
    detail.getByRole("heading", { level: 2, name: "Goal" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("log", { name: "Transcript" })
      .getByText("Why does the panel test flake?"),
  ).toBeVisible();
  await expect(detail.getByLabel("Message", { exact: true })).toBeVisible();
  await expectNoViolations(page);
};

const steerPreview = (parameters: unknown, call: number) => ({
  ...(typeof parameters === "object" ? parameters : {}),
  inputDigest: String(call).repeat(64),
  method: "turn.steer.preview",
  path: call === 0 ? "interrupt-restart" : "native",
  proof: `${"p".repeat(42)}${String(call)}`,
  validUntil: "2099-01-01T00:05:00.000Z",
});

const STEER_TEXT = "Stop retrying the request and read the Node's answer.";

/** Serves a faked running Session with its one running turn to the page. */
const serveRunningSession = async (page: Page) => {
  const node = fakeSession(codingSession(await placeOf(), "7"));
  node.add(runningTurn(SESSION_ID, RUNNING_TURN, "Fix the flaky panel test."));
  await node.serve(page);
};

/** A Session's goal as the Node holds it. */
type HeldGoal = {
  readonly revision: string;
  readonly setAt: string;
  readonly text: string;
};

type GoalCall = {
  readonly method: string;
  readonly parameters: unknown;
};

/**
 * The goal operations of row C on a faked Node, in one closure: the goal it
 * keeps and the calls the page made. The Node refuses a set while a goal
 * exists, and an update or clear at any other revision than the kept one, as
 * `storage_conflict`. `changeElsewhere` is another client's update, which the
 * page has not read.
 */
const fakeGoal = async (page: Page) => {
  const held: { goal?: HeldGoal; revisions: number } = { revisions: 0 };
  const calls: GoalCall[] = [];
  const take = (text: string): HeldGoal => {
    held.revisions += 1;
    return {
      revision: String(held.revisions),
      setAt: "2026-11-23T08:30:00.000Z",
      text,
    };
  };
  const full = (goal: HeldGoal) => ({
    ...goal,
    budget: nil,
    digest: `sha256:${"c".repeat(64)}`,
    dod: [],
    sessionId: SESSION_ID,
    state: "active",
  });
  const receipt = (method: string, parameters: unknown) => {
    const commandId = String(field(parameters, "commandId"));
    return {
      commandId,
      receipt: {
        ...receiptOf(method, commandId, {
          id: SESSION_ID,
          type: "session-goal",
        }),
        aggregateRevision: String(held.revisions),
      },
    };
  };
  const changed = (method: string, parameters: unknown) => ({
    result: {
      ...receipt(method, parameters),
      delivery: "new",
      expectedRevision: field(parameters, "expectedRevision"),
      method,
      ...(held.goal === undefined
        ? { revision: String(held.revisions), sessionId: SESSION_ID }
        : { goal: full(held.goal) }),
    },
  });
  const conflict = {
    message: "The goal changed.",
    refusal: "storage_conflict",
  };
  const stale = (parameters: unknown) =>
    held.goal === undefined ||
    field(parameters, "expectedRevision") !== held.goal.revision;
  await overrideMethod(page, "goal.show", () => ({
    result: {
      goal: held.goal === undefined ? nil : full(held.goal),
      method: "goal.show",
      revision: held.revisions === 0 ? nil : String(held.revisions),
      sessionId: SESSION_ID,
    },
  }));
  await overrideMethod(page, "goal.set", (parameters) => {
    calls.push({ method: "goal.set", parameters });
    if (held.goal !== undefined) return conflict;
    held.goal = take(String(field(parameters, "text")));
    return changed("goal.set", parameters);
  });
  await overrideMethod(page, "goal.update", (parameters) => {
    calls.push({ method: "goal.update", parameters });
    if (stale(parameters)) return conflict;
    held.goal = take(String(field(parameters, "text")));
    return changed("goal.update", parameters);
  });
  await overrideMethod(page, "goal.clear", (parameters) => {
    calls.push({ method: "goal.clear", parameters });
    if (stale(parameters)) return conflict;
    delete held.goal;
    held.revisions += 1;
    return changed("goal.clear", parameters);
  });
  return {
    calls,
    changeElsewhere: (text: string) => {
      held.goal = take(text);
    },
  };
};

const typeSteer = async (page: Page) => {
  await page.getByLabel("Steer the running turn").fill(STEER_TEXT);
  await page.getByRole("button", { name: "Preview steer" }).click();
};

const steerStatus = (page: Page, text: RegExp | string) =>
  page.getByRole("status").filter({ hasText: text });

test.describe("the Sessions screen on a test Node", () => {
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

  test("lists a Session, shows its branch and base, reads its transcript and follows a new turn live", async ({
    page,
  }, testInfo) => {
    const node = fakeSession(codingSession(await placeOf()));
    node.add(
      completedTurn(SESSION_ID, "turn_panel_one", {
        responseText: "It reads before the Node has answered.",
        text: "Why does the panel test flake?",
      }),
    );
    await node.serve(page);
    await page.goto(harnessOf().site.origin);
    await expect(heading(page, "Agents")).toBeVisible();
    await goTo(page, "Sessions");
    const list = page.getByRole("list", { name: "Sessions" });
    await expect(list.getByText(TITLE)).toBeVisible();
    await expect(list.getByText("running", { exact: true })).toBeVisible();
    await expect(list.locator("code", { hasText: BRANCH })).toBeVisible();
    await list.getByRole("button", { name: new RegExp(TITLE, "u") }).click();

    const detail = page.getByRole("region", { exact: true, name: "Session" });
    await expect(
      detail.getByRole("heading", { level: 2, name: TITLE }),
    ).toBeVisible();
    await expect(detail.getByText("Branch", { exact: true })).toBeVisible();
    await expect(detail.locator("code", { hasText: BRANCH })).toBeVisible();
    await expect(detail.getByText("Base", { exact: true })).toBeVisible();
    await expect(
      detail.locator("code", { hasText: "main @ aaaaaaa" }),
    ).toBeVisible();
    await expect(detail.getByText("Worktree", { exact: true })).toBeVisible();

    const transcript = page.getByRole("log", { name: "Transcript" });
    await expect(
      transcript.getByText("Why does the panel test flake?"),
    ).toBeVisible();
    await expect(
      transcript.getByText("It reads before the Node has answered."),
    ).toBeVisible();
    await expect(transcript.getByRole("listitem")).toHaveCount(1);
    await expectNoViolations(page);
    await screenshot(page, "session", testInfo.project.name);

    await page.evaluate(() => Reflect.set(window, "panelStayed", true));
    node.add(
      completedTurn(SESSION_ID, "turn_panel_two", {
        responseText: "Yes, it waits for the Node's answer.",
        text: "Is it fixed now?",
      }),
    );
    const started = Date.now();
    await expect(
      transcript.getByText("Yes, it waits for the Node's answer."),
    ).toBeVisible({ timeout: LIVE_WITHIN });
    expect(Date.now() - started).toBeLessThan(LIVE_WITHIN);
    await expect(transcript.getByText("Is it fixed now?")).toBeVisible();
    await expect(transcript.getByRole("listitem")).toHaveCount(2);
    expect(await page.evaluate(() => Reflect.has(window, "panelStayed"))).toBe(
      true,
    );
    await expectNoViolations(page);
    await screenshot(page, "session-live", testInfo.project.name);
  });

  test("sends a message at the Session's revision and shows the new turn live", async ({
    page,
  }) => {
    const node = fakeSession(codingSession(await placeOf(), "7"));
    node.add(
      completedTurn(SESSION_ID, "turn_panel_one", {
        responseText: "The test now waits for the Node.",
        text: "Fix the flaky panel test.",
      }),
    );
    await node.serve(page);
    const sends: unknown[] = [];
    await overrideMethod(page, "turn.send", (parameters) => {
      sends.push(parameters);
      const turn = completedTurn(SESSION_ID, "turn_panel_two", {
        responseText: "Added the regression test.",
        text: String(field(field(parameters, "input"), "text")),
      });
      node.add(turn);
      return {
        result: {
          delivery: "new",
          method: "turn.send",
          receipt: receiptOf(
            "turn.send",
            String(field(parameters, "commandId")),
            { id: turn.id, type: "turn" },
          ),
          turn,
        },
      };
    });
    await openSession(page);
    const message = page.getByLabel("Message", { exact: true });
    await message.fill("Add a regression test.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Sent." }),
    ).toBeVisible();
    await expect(message).toHaveValue("");
    const transcript = page.getByRole("log", { name: "Transcript" });
    await expect(transcript.getByText("Add a regression test.")).toBeVisible({
      timeout: LIVE_WITHIN,
    });
    await expect(
      transcript.getByText("Added the regression test."),
    ).toBeVisible({ timeout: LIVE_WITHIN });
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      expectedRevision: "7",
      input: { text: "Add a regression test.", type: "text" },
      sessionId: SESSION_ID,
    });
  });

  test("steers the running turn: warns before a restart, then confirms what the preview bound", async ({
    page,
  }, testInfo) => {
    await serveRunningSession(page);
    const previews: unknown[] = [];
    const confirms: unknown[] = [];
    await overrideMethod(page, "turn.steer.preview", (parameters, call) => {
      previews.push(parameters);
      return { result: steerPreview(parameters, call) };
    });
    await overrideMethod(page, "turn.steer.confirm", (parameters) => {
      confirms.push(parameters);
      return {
        result: {
          delivery: "new",
          method: "turn.steer.confirm",
          path: "native",
          receipt: receiptOf(
            "turn.steer.confirm",
            String(field(parameters, "commandId")),
            { id: RUNNING_TURN, type: "turn" },
          ),
          source: runningTurn(SESSION_ID, RUNNING_TURN, "Fix the flaky test."),
          turn: runningTurn(SESSION_ID, RUNNING_TURN, STEER_TEXT),
        },
      };
    });
    await openSession(page);
    await expect(
      page.getByText(
        "A turn is running. A message you send waits behind it; steer changes the running turn now.",
      ),
    ).toBeVisible();

    await typeSteer(page);
    const preview = page.getByRole("region", { name: "Steer preview" });
    await expect(preview).toBeVisible();
    await expect(
      preview.getByText(
        /Warning: this executor cannot take input mid-turn.*in-flight work is discarded/u,
      ),
    ).toBeVisible();
    await expect(preview.getByText(STEER_TEXT)).toBeVisible();
    await expect(
      steerStatus(
        page,
        "Preview ready. Read the path, then confirm the steer.",
      ),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "steer-warning", testInfo.project.name);

    await preview.getByRole("button", { name: "Edit steer" }).click();
    await expect(page.getByLabel("Steer the running turn")).toHaveValue(
      STEER_TEXT,
    );
    await page.getByRole("button", { name: "Preview steer" }).click();
    await expect(
      preview.getByText("Delivered into the running turn."),
    ).toBeVisible();
    await expect(preview.getByText(/in-flight work is discarded/u)).toHaveCount(
      0,
    );
    await preview.getByRole("button", { name: "Confirm steer" }).click();
    await expect(
      steerStatus(page, "Delivered into the running turn."),
    ).toBeVisible();
    await expect(page.getByText("Delivery", { exact: true })).toBeVisible();
    await expect(page.locator("dt:text-is('Delivery') + dd")).toHaveText("New");
    await expectNoViolations(page);
    await screenshot(page, "steer-delivered", testInfo.project.name);

    expect(previews).toHaveLength(2);
    expect(confirms).toHaveLength(1);
    expect(previews[1]).toMatchObject({
      expectedRevision: "7",
      input: { text: STEER_TEXT, type: "text" },
      turnId: RUNNING_TURN,
    });
    expect(confirms[0]).toMatchObject({
      commandId: field(previews[1], "commandId"),
      expectedRevision: "7",
      input: { text: STEER_TEXT, type: "text" },
      inputDigest: "1".repeat(64),
      proof: `${"p".repeat(42)}1`,
      turnId: RUNNING_TURN,
      validUntil: "2099-01-01T00:05:00.000Z",
    });
  });

  test("says in words that the Node refused a steer of a turn that finished", async ({
    page,
  }, testInfo) => {
    await serveRunningSession(page);
    await overrideMethod(page, "turn.steer.preview", (parameters, call) =>
      call === 0
        ? { result: { ...steerPreview(parameters, 1) } }
        : { message: "The turn is not running.", refusal: "storage_conflict" },
    );
    await overrideMethod(page, "turn.steer.confirm", () => ({
      message: "The turn is not running.",
      refusal: "storage_conflict",
    }));
    await openSession(page);

    await typeSteer(page);
    await page.getByRole("button", { name: "Confirm steer" }).click();
    const confirmRefused = steerStatus(
      page,
      "The steer was not sent: the preview expired, the turn is no longer running, or the Session changed. Preview again.",
    );
    await expect(confirmRefused).toBeVisible();
    await expect(page.getByText("Delivery", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Confirm steer" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Steer the running turn")).toHaveValue(
      STEER_TEXT,
    );
    await expectNoViolations(page);
    await screenshot(page, "steer-refused", testInfo.project.name);

    await page.getByRole("button", { name: "Preview steer" }).click();
    await expect(
      steerStatus(
        page,
        "The turn is no longer running, or the Session changed since this page read it. Wait for the Session to update, then preview again.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Steer the running turn")).toHaveValue(
      STEER_TEXT,
    );
  });

  test("sets, updates and clears a goal at the revision shown, and says when it changed elsewhere", async ({
    page,
  }, testInfo) => {
    const node = fakeSession(codingSession(await placeOf()));
    node.add(
      completedTurn(SESSION_ID, "turn_panel_one", {
        responseText: "Done.",
        text: "Fix the flaky panel test.",
      }),
    );
    await node.serve(page);
    const goalNode = await fakeGoal(page);
    await openSession(page);
    const goal = page.locator("section.goal");
    const status = (text: string) =>
      goal.getByRole("status").filter({ hasText: text });
    const goalField = goal.getByLabel("Goal", { exact: true });

    await expect(goal.getByText("No goal", { exact: true })).toBeVisible();
    await goal.getByRole("button", { name: "Set goal" }).click();
    await expect(goal.getByRole("alert")).toHaveText("Enter the goal text.");
    expect(goalNode.calls).toEqual([]);
    await goalField.fill("Make the panel tests pass on a clean checkout.");
    await goal.getByRole("button", { name: "Set goal" }).click();
    await expect(status("Goal set.")).toBeVisible();
    await expect(
      goal.getByText("Make the panel tests pass on a clean checkout."),
    ).toBeVisible();
    await expect(goal.locator("dt:text-is('Revision') + dd")).toHaveText("1");
    expect(goalNode.calls).toHaveLength(1);
    expect(goalNode.calls[0]).toMatchObject({
      method: "goal.set",
      parameters: {
        sessionId: SESSION_ID,
        text: "Make the panel tests pass on a clean checkout.",
      },
    });
    await expectNoViolations(page);
    await screenshot(page, "goal-set", testInfo.project.name);

    const shown = await goal
      .locator("dt:text-is('Revision') + dd")
      .textContent();
    await goal.getByRole("button", { name: "Edit goal" }).click();
    await expect(goalField).toHaveValue(
      "Make the panel tests pass on a clean checkout.",
    );
    await expectNoViolations(page);
    await goalField.fill(
      "Make every panel test pass, then open the pull request.",
    );
    await goal.getByRole("button", { name: "Update goal" }).click();
    await expect(status("Goal updated.")).toBeVisible();
    await expect(
      goal.getByText("Make every panel test pass, then open the pull request."),
    ).toBeVisible();
    await expect(goal.locator("dt:text-is('Revision') + dd")).toHaveText("2");
    expect(goalNode.calls).toHaveLength(2);
    expect(goalNode.calls[1]).toMatchObject({
      method: "goal.update",
      parameters: {
        expectedRevision: shown,
        sessionId: SESSION_ID,
        text: "Make every panel test pass, then open the pull request.",
      },
    });
    expect(shown).toBe("1");

    await goal.getByRole("button", { name: "Clear goal" }).click();
    await goal.getByRole("button", { name: "Confirm clear" }).click();
    await expect(status("Goal cleared.")).toBeVisible();
    await expect(goal.getByText("No goal", { exact: true })).toBeVisible();
    expect(goalNode.calls[2]).toMatchObject({
      method: "goal.clear",
      parameters: { expectedRevision: "2", sessionId: SESSION_ID },
    });

    await goalField.fill("Ship the Sessions screen.");
    await goal.getByRole("button", { name: "Set goal" }).click();
    await expect(status("Goal set.")).toBeVisible();
    await goal.getByRole("button", { name: "Edit goal" }).click();
    await goalField.fill("Ship the Sessions and Agents screens.");
    goalNode.changeElsewhere("Someone else changed the goal.");
    await goal.getByRole("button", { name: "Update goal" }).click();
    await expect(
      status("The goal changed elsewhere. Reload it, then try again."),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "goal-conflict", testInfo.project.name);
    await goal.getByRole("button", { name: "Reload goal" }).click();
    await expect(
      goal.getByText("Someone else changed the goal."),
    ).toBeVisible();
    await expect(goal.locator("dt:text-is('Revision') + dd")).toHaveText("5");
  });

  test("shows the board tasks each Session holds in its list row and in its detail", async ({
    page,
  }, testInfo) => {
    const asked: unknown[] = [];
    const place = await serveCodingAndChat(page);
    await overrideMethod(page, "board.tasks.list", (parameters) => {
      asked.push(parameters);
      return {
        result: heldTasksResult([
          heldTask(SESSION_ID, {
            id: TASK_ONE,
            leaseExpiresAt: LEASE_LATER,
            state: "claimed",
            title: TASK_ONE_TITLE,
          }),
          heldTask(SESSION_ID, {
            id: TASK_TWO,
            leaseExpiresAt: LEASE_ENDED,
            state: "blocked",
            title: TASK_TWO_TITLE,
          }),
        ]),
      };
    });
    await openSessions(page);

    const coding = sessionRow(page, TITLE);
    await expect(coding).toContainText("2 tasks held");
    await expect(coding).toContainText(TASK_ONE_TITLE);
    await expect(coding).toContainText(TASK_TWO_TITLE);
    await expect(coding.getByText("claimed", { exact: true })).toBeVisible();
    await expect(coding.getByText("blocked", { exact: true })).toBeVisible();
    await expect(coding.locator("code", { hasText: BRANCH })).toBeVisible();
    const chat = sessionRow(page, CHAT_TITLE);
    await expect(chat).toContainText("No tasks held");
    await expect(chat).not.toContainText(TASK_ONE_TITLE);
    expect(asked[0]).toEqual({ held: true, projectId: place.projectId });
    await expectNoViolations(page);
    await screenshot(page, "sessions-tasks", testInfo.project.name);

    await coding.getByRole("button").click();
    const detail = page.getByRole("region", { exact: true, name: "Session" });
    await expect(
      detail.getByRole("heading", { level: 2, name: TITLE }),
    ).toBeVisible();
    await expect(
      detail.getByRole("heading", { level: 2, name: "Held tasks" }),
    ).toBeVisible();
    const tasks = detail.getByRole("list", { name: "Held tasks" });
    await expect(tasks.getByRole("listitem")).toHaveCount(2);
    const first = tasks.getByRole("listitem").filter({ hasText: TASK_ONE });
    await expect(first.locator("code", { hasText: TASK_ONE })).toBeVisible();
    await expect(first).toContainText(TASK_ONE_TITLE);
    await expect(first.getByText("claimed", { exact: true })).toBeVisible();
    await expect(first).toContainText("Lease until");
    await expect(first.locator("time")).toHaveText("2099-01-01 00:05 UTC");
    await expect(first).not.toContainText("Lease expired");
    const second = tasks.getByRole("listitem").filter({ hasText: TASK_TWO });
    await expect(second.locator("code", { hasText: TASK_TWO })).toBeVisible();
    await expect(second).toContainText(TASK_TWO_TITLE);
    await expect(second.getByText("blocked", { exact: true })).toBeVisible();
    await expect(second).toContainText("Lease expired");
    await expect(second).not.toContainText("Lease until");
    await expect(
      page
        .getByRole("log", { name: "Transcript" })
        .getByText("Why does the panel test flake?"),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "session-tasks", testInfo.project.name);
  });

  test("names three tasks in a row that holds more, and counts the rest", async ({
    page,
  }) => {
    const held = ["a", "b", "c", "d", "e"].map((name) =>
      heldTask(SESSION_ID, {
        id: `task_panel_${name}`,
        leaseExpiresAt: LEASE_LATER,
        state: "ready",
        title: `Held task ${name}`,
      }),
    );
    await serveCodingAndChat(page);
    await overrideMethod(page, "board.tasks.list", () => ({
      result: heldTasksResult(held),
    }));
    await openSessions(page);
    const coding = sessionRow(page, TITLE);
    await expect(coding).toContainText("5 tasks held");
    await expect(coding).toContainText("Held task c");
    await expect(coding).not.toContainText("Held task d");
    await expect(coding).toContainText("+2 more");
    await expectNoViolations(page);
    await coding.getByRole("button").click();
    const tasks = page.getByRole("list", { name: "Held tasks" });
    await expect(tasks.getByRole("listitem")).toHaveCount(5);
    await expect(tasks).toContainText("Held task e");
  });

  test("keeps the Sessions and the detail when the Node refuses board.tasks.list as unsupported_method", async ({
    page,
  }, testInfo) => {
    await expectKeptWhenTasksRefused(page, testInfo.project.name, {
      code: "unsupported_method",
      words: NOT_HERE,
    });
  });

  test("keeps the Sessions and the detail when the Node refuses board.tasks.list as frame_invalid, the refusal of a Node that lacks the method", async ({
    page,
  }, testInfo) => {
    await expectKeptWhenTasksRefused(page, testInfo.project.name, {
      code: "frame_invalid",
      words: NOT_HERE,
    });
  });

  test("keeps the Sessions and the detail when the Node refuses board.tasks.list for any other reason", async ({
    page,
  }, testInfo) => {
    await expectKeptWhenTasksRefused(page, testInfo.project.name, {
      code: "internal_error",
      words: UNAVAILABLE,
    });
  });
});
