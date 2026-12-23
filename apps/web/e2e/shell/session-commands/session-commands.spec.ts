import { expect, type Page, test } from "@playwright/test";

import {
  fakeSessionCommands,
  requestedOperation,
  type SessionCommandAnswer,
  type SessionCommandCall,
} from "../../codex/faked.ts";
import type { SessionKey } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectNoSeriousViolations,
  expectQuiet,
  expectTouchTargets,
  openIn,
  ownWords,
  projectUrl,
  seededOf,
  shotOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * A Session's executor commands in the chat's composer, over a faked Node:
 * the test Node's stand-in executor reports no harness version, so it
 * declares no command. Every seeded Session runs Codex, so the fake lays
 * the list Codex CLI declares (its `/compact` runs alone), with previews
 * and confirmations, over `session.command.*`; every other request reaches
 * the Node.
 */

const AT = "2026-12-05T08:00:00.000Z";

const LIST = {
  commands: [
    { class: "mutating", name: "compact", takesArguments: false },
    { class: "mutating", name: "goal" },
    { class: "read-only", name: "review" },
    { class: "refused", name: "cd", reason: "working-directory" },
    { class: "refused", name: "logout", reason: "login" },
    { class: "refused", name: "mcp", reason: "mcp-servers" },
    { class: "refused", name: "permissions", reason: "permissions" },
  ],
  executor: "codex-cli",
  harnessVersion: "0.153.0",
  transport: "app-server",
};

type Json = Record<string, unknown>;

/** How the fake answers, which a test changes before it acts. */
type Node = {
  /** How long a preview's offer holds, in milliseconds. */
  offerFor: number;
  /** How long the Node takes to answer a preview, in milliseconds. */
  previewAfter?: number;
  /** The Node refuses the next preview with this code and message. */
  refusePreview?: { readonly code: string; readonly message: string };
};

const lineOf = (parameters: Json) =>
  parameters.arguments === undefined
    ? `/${String(parameters.command)}`
    : `/${String(parameters.command)} ${String(parameters.arguments)}`;

/** The commands that read: Codex's `/review`. */
const READS = new Set(["review"]);

const classOf = (parameters: Json) =>
  READS.has(String(parameters.command)) ? "read-only" : "mutating";

const confirmed = (parameters: Json): Json => ({
  class: classOf(parameters),
  delivery: "new",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: parameters.commandId,
    createdAt: AT,
    eventCursor: "9",
    method: "turn.send",
    receiptId: `receipt_${String(parameters.commandId)}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_command", type: "turn" },
    updatedAt: AT,
  },
  turn: {
    createdAt: AT,
    id: "turn_command",
    input: { text: lineOf(parameters), type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: parameters.sessionId,
    sessionRevision: parameters.expectedRevision,
    state: "queued",
    updatedAt: AT,
  },
});

const answerOf =
  (node: Node) =>
  async ({
    method,
    parameters,
  }: SessionCommandCall): Promise<SessionCommandAnswer> => {
    if (method === "session.command.list")
      return { result: { ...LIST, sessionId: parameters.sessionId } };
    if (method === "session.command.confirm")
      return { result: confirmed(parameters) };
    if (node.refusePreview !== undefined) return { error: node.refusePreview };
    await new Promise((resolve) => setTimeout(resolve, node.previewAfter ?? 0));
    return {
      result: {
        ...parameters,
        class: classOf(parameters),
        inputDigest: "a".repeat(64),
        proof: "b".repeat(43),
        validUntil: new Date(Date.now() + node.offerFor).toISOString(),
      },
    };
  };

/** Opens a seeded Session over the fake and waits for its list to reach the menu. */
const openSession = async (page: Page, key: SessionKey, node: Node) => {
  const fake = await fakeSessionCommands(page, answerOf(node));
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), key)}`),
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Compact context" }),
  ).toBeVisible();
  return fake;
};

const methodsOf = (calls: readonly SessionCommandCall[]) =>
  calls
    .map(({ method }) => method)
    .filter((method) => method !== "session.command.list");

/** The `turn.send` texts the page sent. */
const sentTurns = (page: Page) => {
  const texts: string[] = [];
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation?.method !== "turn.send") return;
    const input: unknown =
      typeof operation.parameters === "object" && operation.parameters !== null
        ? Reflect.get(operation.parameters, "input")
        : undefined;
    const text: unknown =
      typeof input === "object" && input !== null
        ? Reflect.get(input, "text")
        : undefined;
    if (typeof text === "string") texts.push(text);
  });
  return texts;
};

const commandBar = (page: Page, line: string) =>
  page.getByRole("group", { name: `Run ${line}` });

/** An operation ID, such as `connection.login.start`: never in the words a person reads. */
const OPERATION_ID = /\b[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\b/u;

test.describe(
  "a Session's executor commands in the composer",
  { tag: "@flow:session-commands" },
  () => {
    test("on a touch screen, the header's controls and a message's More take a finger", async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === "desktop",
        "A mouse keeps the compact sizes.",
      );
      const watched = watchPage(page);
      await openSession(page, "main", { offerFor: 30_000 });
      const more = page
        .getByRole("button", { name: "More message actions" })
        .first();
      await more.focus();
      await expect(more).toBeVisible();
      await expectTouchTargets(page, [
        page.getByRole("button", { name: "Snooze" }),
        page.getByRole("button", { exact: true, name: "Archive" }),
        page.getByRole("button", { name: "Find in Session" }),
        page.getByRole("heading", { level: 1 }).getByRole("button"),
        page.getByRole("button", { name: "Compact context" }),
        page.getByRole("link", { name: /^Back to /u }),
        page
          .getByRole("button", { name: "Show the panel" })
          .or(page.getByRole("button", { name: "Show Session details" }))
          .filter({ visible: true }),
        more,
      ]);
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("the menu lists Maia's commands, then the executor's by class, with /goal once", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/");
      const menu = page.getByRole("listbox", { name: "Commands" });
      await expect(menu).toBeVisible();
      const executor = menu.getByRole("group", { name: "Codex CLI" });
      await expect(executor.getByRole("option")).toHaveText([
        /^\/compact/u,
        /^\/review/u,
        /^\/cd/u,
        /^\/logout/u,
        /^\/mcp/u,
        /^\/permissions/u,
      ]);
      await expect(
        menu.getByRole("option").filter({ hasText: /^\/goal/u }),
      ).toHaveCount(1);
      await expect(
        executor.getByRole("option").filter({ hasText: "/goal" }),
      ).toHaveCount(0);
      const logout = executor
        .getByRole("option")
        .filter({ hasText: "/logout" });
      await expect(logout).toHaveAttribute("aria-disabled", "true");
      await expect(logout).toContainText(
        "Sign in from Settings › CLIs and accounts.",
      );
      await expect(menu).not.toContainText(OPERATION_ID);
      // The check covers the conversation, where the menu and the confirmation live.
      await expectNoSeriousViolations(page, "main");
      await expectLayoutHolds(page);
      await logout.scrollIntoViewIfNeeded();
      await shotOf(page, "session-commands-menu", "light");
      expectQuiet(watched);
    });

    test("a typed mutating command asks over the composer; Esc cancels, Run sends it once", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const turns = sentTurns(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/compact keep the tests");
      await expect(
        page.getByRole("status").filter({ hasText: "Send /compact alone" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      const line = "/compact";
      await composer(page).fill(line);
      await composer(page).press("Enter");
      const bar = commandBar(page, line);
      await expect(bar).toContainText("It runs as the next turn");
      const run = bar.getByRole("button", { exact: true, name: "Run" });
      await expect(run).toBeFocused();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expectNoSeriousViolations(page, "main");
      await expectLayoutHolds(page);
      await shotOf(page, "session-commands-confirm", "light");
      await run.press("Escape");
      await expect(bar).toHaveCount(0);
      await expect(composer(page)).toHaveValue(line);
      await expect(composer(page)).toBeFocused();

      await composer(page).press("Enter");
      await commandBar(page, line)
        .getByRole("button", { exact: true, name: "Run" })
        .click();
      await expect(
        page.getByRole("status").filter({ hasText: "sent" }),
      ).toContainText(`${line} sent. It runs as the next turn.`);
      await expect(composer(page)).toHaveValue("");
      await expect(composer(page)).toBeFocused();
      const previews = fake
        .calls()
        .filter(({ method }) => method === "session.command.preview");
      const confirms = fake
        .calls()
        .filter(({ method }) => method === "session.command.confirm");
      expect(confirms).toHaveLength(1);
      expect(confirms[0]?.parameters.commandId).toBe(
        previews.at(-1)?.parameters.commandId,
      );
      expect(previews.at(-1)?.parameters).toMatchObject({
        command: "compact",
      });
      expect(previews.at(-1)?.parameters.arguments).toBeUndefined();
      expect(turns).toEqual([]);
      expectQuiet(watched);
    });

    test("a command that reads runs at once with a status line", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/review");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "/review sent." }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { exact: true, name: "Run" }),
      ).toHaveCount(0);
      await expect(composer(page)).toHaveValue("");
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.confirm",
      ]);
      expectQuiet(watched);
    });

    test("a second press while a command is on its way sends nothing", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const node: Node = { offerFor: 30_000, previewAfter: 800 };
      const fake = await openSession(page, "main", node);
      await composer(page).fill("/review the tests");
      await composer(page).press("Enter");
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await composer(page).press("Enter");
      await expect(
        page.getByRole("status").filter({ hasText: "/review the tests sent." }),
      ).toBeVisible();
      const compact = page.getByRole("button", { name: "Compact context" });
      await compact.dblclick();
      await expect(compact).toBeDisabled();
      await expect(
        commandBar(page, "/compact").getByRole("button", {
          exact: true,
          name: "Run",
        }),
      ).toBeVisible();
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.confirm",
        "session.command.preview",
      ]);
      expectQuiet(watched);
    });

    test("a refused command holds Send and says what to do instead", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/logout");
      await expect(
        page.getByRole("status").filter({ hasText: "Sign in from Settings" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await composer(page).press("Enter");
      await composer(page).press("Escape");
      await composer(page).press("Enter");
      expect(methodsOf(fake.calls())).toEqual([]);
      await expect(composer(page)).toHaveValue("/logout");
      expectQuiet(watched);
    });

    test("Compact context in the header asks the same way", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      const button = page.getByRole("button", { name: "Compact context" });
      await expect(page.getByText("Loading the transcript…")).toHaveCount(0);
      await expectLayoutHolds(page);
      await shotOf(page, "session-commands-compact-button", "light");
      await button.click();
      const bar = commandBar(page, "/compact");
      await expect(bar).toBeVisible();
      await bar.getByRole("button", { exact: true, name: "Run" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "/compact sent." }),
      ).toBeVisible();
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.confirm",
      ]);
      expectQuiet(watched);
    });
  },
);

test.describe(
  "a Session command the Node does not run",
  { tag: "@flow:session-commands" },
  () => {
    test("a refused preview says so in plain words", async ({ page }) => {
      const failed = watchPage(page);
      const node: Node = {
        offerFor: 30_000,
        refusePreview: {
          code: "session_command_refused",
          message:
            "The command /compact is refused: use connection.login.start.",
        },
      };
      await openSession(page, "main", node);
      await page.getByRole("button", { name: "Compact context" }).click();
      const alert = page
        .getByRole("alert")
        .filter({ hasText: "/compact did not run." });
      await expect(alert).toContainText(
        "This Session's executor does not take that command now.",
      );
      await expect(alert).not.toContainText(OPERATION_ID);
      await expectLayoutHolds(page);
      // The refusal is the Node's answer under test: the browser logs the
      // refused request, the page itself logs nothing and nothing else fails.
      expect(
        failed.errors.filter(
          (error) => !error.includes("Failed to load resource"),
        ),
      ).toEqual([]);
      expect(failed.failed).toEqual(["session.command.preview 409"]);
    });

    test("an offer that ran out sends nothing and asks again", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const node: Node = { offerFor: 1500 };
      const fake = await openSession(page, "main", node);
      await page.getByRole("button", { name: "Compact context" }).click();
      const bar = commandBar(page, "/compact");
      await expect(
        bar.getByRole("button", { exact: true, name: "Run" }),
      ).toBeVisible();
      // The offer holds 1.5 s: wait it out before Run.
      await page.waitForTimeout(2000);
      await bar.getByRole("button", { exact: true, name: "Run" }).click();
      await expect(bar).toContainText("ran out");
      expect(methodsOf(fake.calls())).toEqual(["session.command.preview"]);
      node.offerFor = 30_000;
      await bar.getByRole("button", { name: "Ask again" }).click();
      await commandBar(page, "/compact")
        .getByRole("button", { exact: true, name: "Run" })
        .click();
      await expect(
        page.getByRole("status").filter({ hasText: "/compact sent." }),
      ).toBeVisible();
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.preview",
        "session.command.confirm",
      ]);
      expectQuiet(watched);
    });
  },
);

/** The methods of the Node requests the page sent, in order. */
const sentMethods = (page: Page) => {
  const methods: string[] = [];
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation !== undefined) methods.push(operation.method);
  });
  return methods;
};

test.describe(
  "Maia's /task and /goal in a chat",
  { tag: "@flow:session-commands" },
  () => {
    test("/goal opens the Session's goal sheet with its text and never adds a task", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const methods = sentMethods(page);
      await openSession(page, "main", { offerFor: 30_000 });
      const goal = [
        "Ship the release notes for the board rename, with every link checked",
        "and each page that names the Tasks page read once more by a person,",
        "then hand the draft to the reviewer before the end of the day.",
      ].join("\n");
      await composer(page).fill(`/goal ${goal}`);
      await page.getByRole("button", { name: "Send message" }).click();
      const sheet = page.getByRole("form", { name: /^(Set|Edit) the goal$/u });
      await expect(sheet.getByRole("textbox", { name: "Goal" })).toHaveValue(
        goal,
      );
      await expect(sheet.getByRole("textbox", { name: "Goal" })).toBeFocused();
      await expect(composer(page)).toHaveValue("");
      await expectLayoutHolds(page);
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await expect(sheet).toHaveCount(0);
      expect(methods).not.toContain("board.task.create");
      expect(methods).not.toContain("goal.set");
      expectQuiet(watched);
    });

    test("/task adds a task to the Project's board and opens the Tasks page", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const methods = sentMethods(page);
      const { projects } = await seededOf();
      await openIn(page, await projectUrl("docs"));
      const title = ownWords("Proofread the Tasks page");
      await composer(page).fill(`/task ${title}`);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/tasks\\?project=${projects.docs}$`, "u"),
      );
      await expect(
        page.getByRole("link").filter({ hasText: title }),
      ).toHaveCount(1, { timeout: 15_000 });
      expect(methods).toContain("board.task.create");
      expectQuiet(watched);
    });
  },
);
