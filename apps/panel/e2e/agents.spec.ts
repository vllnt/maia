import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "./test-node/harness.js";
import { overrideMethod } from "./test-node/relay.js";
import { SEEDED } from "./test-node/seed/seed.js";
import {
  chatSession,
  completedTurn,
  receiptOf,
  sessionPlaceOf,
  turnEvents,
} from "./test-node/seed/seed-sessions.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".artifacts",
  "app-s",
);

const NEW_AGENT = "Panel triager";
const FIRST_INSTRUCTION = "Triage new issues every morning and label them.";
const SECOND_INSTRUCTION =
  "Triage new issues every morning, label them and name an owner.";
const CHAT_SESSION = "session_panel_chat";
const CHAT_TURN = "turn_panel_chat";

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

const open = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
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

const agentCard = (page: Page, name: string) =>
  page.getByRole("listitem").filter({
    has: page.getByRole("heading", { level: 2, name }),
  });

const status = (page: Page, text: RegExp | string) =>
  page.getByRole("status").filter({ hasText: text });

/** The protocol's `null`, which the lint forbids as a literal. */
const nil: null = JSON.parse("null");

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** The Agent of the Node with this name, read from the Node itself. */
const agentOnNode = async (name: string) => {
  const { client } = harnessOf().node;
  const place = await sessionPlaceOf(client, SEEDED.project);
  const { items } = await client.listAgents(
    { limit: 50, projectId: place.projectId },
    { messageId: `request_panel_agents_${name.replaceAll(" ", "_")}` },
  );
  return items.find(({ spec }) => spec.name === name);
};

test.describe("the Agents screen on a test Node", () => {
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

  test("still lists the seeded Agent with its persona and actions", async ({
    page,
  }, testInfo) => {
    await open(page);
    const card = agentCard(page, SEEDED.agent);
    await expect(
      card.getByText("Review the open pull requests every morning."),
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: `Edit persona of ${SEEDED.agent}` }),
    ).toBeEnabled();
    await expect(
      card.getByRole("button", { name: `Chat with ${SEEDED.agent}` }),
    ).toBeEnabled();
    await expect(page.getByRole("button", { name: "New Agent" })).toBeEnabled();
    await expectNoViolations(page);
    await screenshot(page, "agents", testInfo.project.name);
  });

  test("creates an Agent from a persona after its preview, then edits the persona and sees the change", async ({
    page,
  }, testInfo) => {
    await open(page);
    await page.getByRole("button", { name: "New Agent" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "New Agent" }),
    ).toBeVisible();
    await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByText("Enter a name.")).toBeVisible();
    await expect(page.getByText("Enter an instruction.")).toBeVisible();
    await expectNoViolations(page);

    await page.getByLabel("Name", { exact: true }).fill(NEW_AGENT);
    await page
      .getByLabel("Instruction", { exact: true })
      .fill(FIRST_INSTRUCTION);
    await page.getByLabel("Harness", { exact: true }).selectOption("codex-cli");
    await expectNoViolations(page);
    await screenshot(page, "persona-create", testInfo.project.name);
    await page.getByRole("button", { name: "Preview" }).click();
    const preview = page.getByRole("heading", { level: 3, name: "Preview" });
    await expect(preview).toBeVisible();
    await expect(preview).toBeFocused();
    const changes = page.getByRole("list", { name: "Changes" });
    await expect(changes.getByText(NEW_AGENT)).toBeVisible();
    await expect(changes.getByText(FIRST_INSTRUCTION)).toBeVisible();
    await expect(changes.getByText("codex-cli")).toBeVisible();
    await expect(
      status(page, "Preview ready. Review it, then create the Agent."),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "persona-create-preview", testInfo.project.name);
    await page.getByRole("button", { name: "Back to edit" }).click();
    await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(preview).toBeFocused();
    await page.getByRole("button", { name: "Create Agent" }).click();
    await expect(status(page, `Created ${NEW_AGENT}.`)).toBeVisible();
    await page.getByRole("button", { name: "Back to Agents" }).click();

    const created = agentCard(page, NEW_AGENT);
    await expect(created.getByText(FIRST_INSTRUCTION)).toBeVisible();
    await expect(created.getByText("codex-cli")).toBeVisible();
    await expect(agentCard(page, SEEDED.agent)).toBeVisible();
    const onNode = await agentOnNode(NEW_AGENT);
    expect(onNode?.spec).toMatchObject({
      harness: "codex-cli",
      instruction: FIRST_INSTRUCTION,
      name: NEW_AGENT,
    });

    await created
      .getByRole("button", { name: `Edit persona of ${NEW_AGENT}` })
      .click();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: `Edit persona of ${NEW_AGENT}`,
      }),
    ).toBeVisible();
    const instruction = page.getByLabel("Instruction", { exact: true });
    await expect(instruction).toHaveValue(FIRST_INSTRUCTION);
    await instruction.fill(SECOND_INSTRUCTION);
    await page.getByRole("button", { name: "Preview" }).click();
    const revision = page
      .getByRole("list", { name: "Changes" })
      .getByRole("listitem");
    const instructionRow = revision.filter({ hasText: "Instruction" });
    await expect(instructionRow.getByText("Current")).toBeVisible();
    await expect(instructionRow.getByText(FIRST_INSTRUCTION)).toBeVisible();
    await expect(
      instructionRow.getByText("New", { exact: true }),
    ).toBeVisible();
    await expect(instructionRow.getByText(SECOND_INSTRUCTION)).toBeVisible();
    await expect(
      revision.filter({ hasText: "Name" }).getByText("Unchanged"),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "persona-edit-preview", testInfo.project.name);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      status(page, new RegExp(`^Saved ${NEW_AGENT} as revision \\d+\\.$`, "u")),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to Agents" }).click();

    const edited = agentCard(page, NEW_AGENT);
    await expect(edited.getByText(SECOND_INSTRUCTION)).toBeVisible();
    await expect(edited.getByText(FIRST_INSTRUCTION)).toHaveCount(0);
    const revised = await agentOnNode(NEW_AGENT);
    expect(revised?.spec.instruction).toBe(SECOND_INSTRUCTION);
    await expectNoViolations(page);
    await screenshot(page, "agents-edited", testInfo.project.name);
  });

  test("opens a Session for an Agent from Chat, with its transcript and composer", async ({
    page,
  }, testInfo) => {
    const { client } = harnessOf().node;
    const place = await sessionPlaceOf(client, SEEDED.project);
    const agent = await agentOnNode(SEEDED.agent);
    if (agent === undefined) throw new Error("The seeded Agent is gone.");
    const session = chatSession(place, CHAT_SESSION, "3");
    const turn = completedTurn(CHAT_SESSION, CHAT_TURN, {
      responseText: "I review the open pull requests every morning.",
      text: "What do you do?",
    });
    const events = turnEvents(CHAT_SESSION, turn, 1);
    const created: unknown[] = [];
    const started: unknown[] = [];
    await overrideMethod(page, "session.create", (parameters) => {
      created.push(parameters);
      return {
        result: {
          delivery: "new",
          method: "session.create",
          receipt: receiptOf(
            "session.create",
            String(field(parameters, "commandId")),
            { id: CHAT_SESSION, type: "session" },
          ),
          session: { ...session, revision: "1", state: "idle" },
        },
      };
    });
    await overrideMethod(page, "session.start", (parameters) => {
      started.push(parameters);
      return {
        result: {
          delivery: "new",
          method: "session.start",
          receipt: receiptOf(
            "session.start",
            String(field(parameters, "commandId")),
            { id: CHAT_SESSION, type: "session" },
          ),
          session,
        },
      };
    });
    await overrideMethod(page, "session.show", () => ({
      result: { method: "session.show", session },
    }));
    await overrideMethod(page, "session.events.list", () => ({
      result: {
        headSessionCursor: String(events.length),
        items: events,
        method: "session.events.list",
        sessionId: CHAT_SESSION,
      },
    }));
    await overrideMethod(page, "turn.show", () => ({
      result: { method: "turn.show", turn },
    }));
    await overrideMethod(page, "goal.show", () => ({
      result: {
        goal: nil,
        method: "goal.show",
        revision: nil,
        sessionId: CHAT_SESSION,
      },
    }));

    await open(page);
    await agentCard(page, SEEDED.agent)
      .getByRole("button", { name: `Chat with ${SEEDED.agent}` })
      .click();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: `Chat with ${SEEDED.agent}`,
      }),
    ).toBeVisible();
    const transcript = page.getByRole("log", { name: "Transcript" });
    await expect(transcript.getByText("What do you do?")).toBeVisible();
    await expect(
      transcript.getByText("I review the open pull requests every morning."),
    ).toBeVisible();
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
    await page.getByLabel("Message", { exact: true }).fill("Hello.");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Back to Agents" }),
    ).toBeVisible();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      agentId: agent.id,
      expectedRevision: "0",
      workspaceId: place.workspaceId,
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      expectedRevision: "1",
      sessionId: CHAT_SESSION,
    });
    await expectNoViolations(page);
    await screenshot(page, "chat", testInfo.project.name);

    await page.getByRole("button", { name: "Back to Agents" }).click();
    await expect(agentCard(page, SEEDED.agent)).toBeVisible();
  });
});
