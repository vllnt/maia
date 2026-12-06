import { expect, type Page, test } from "@playwright/test";

import { grantCodex } from "../codex.ts";
import { CODEX_DRIVER_MODELS } from "../codex-driver.ts";
import { requestedOperation } from "../faked.ts";
import { replyTo } from "../fixture.ts";
import { nodeClientOf, stopSession } from "../node.ts";
import { createRepository } from "../seed.ts";
import { workspaceUrl } from "../stack.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  isMobile,
  openIn,
  ownWords,
  stackOf,
  watchPage,
} from "./shell.ts";

/**
 * The Project chat is its manager Session's conversation, so its composer
 * carries what a Session's page carries: the goal chip first, and a picker
 * that names the model and changes it in place (`session.settings.set`).
 * Each Playwright project registers a Project of its own, so the manager
 * its first message starts leaves the seeded Projects as they are.
 */

const [LARGE = ""] = CODEX_DRIVER_MODELS;

/** The manager Sessions this file started, stopped after each test. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** A Project of this Playwright project's own, on a one-commit repository, and the address of its chat. */
const ownProject = async () => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = test.info().project.name.replaceAll("-", "_");
  const root = await createRepository(
    test.info().outputPath(),
    `composer_${key}`,
  );
  const { project } = await client.registerProject(
    {
      commandId: `command_web_composer_project_${key}`,
      expectedRevision: "0",
      name: `Composer ${key}`,
      rootPath: root,
    },
    { messageId: `request_web_composer_project_${key}` },
  );
  await grantCodex(client, project.id);
  // The shell's Workspace is the container the Node files the Project in.
  const { items } = await client.listContainerIndex(
    { limit: 100 },
    { messageId: `request_web_composer_homes_${key}` },
  );
  const home = items.find(({ projects }) =>
    projects.some(({ id }) => id === project.id),
  )?.container.id;
  if (home === undefined) throw new Error("The Project sits in no Workspace.");
  return workspaceUrl(stack, home, `/p/${project.id}`);
};

const chipsOf = (page: Page) =>
  page.getByRole("group", { name: "Session at a glance" });

const pickerOf = (page: Page) =>
  page.getByRole("button", {
    name: /Change machine, executor, model or effort/u,
  });

/** One model in the picker: the sheet's toggle on a phone, a menu item otherwise. */
const modelChoice = (page: Page, name: string) =>
  isMobile(page)
    ? page
        .getByRole("dialog", { name: "What this Session runs on" })
        .getByRole("button", { name })
    : page
        .getByRole("menu")
        .first()
        .getByRole("menuitemcheckbox", { name })
        .or(page.getByRole("menu").first().getByRole("menuitem", { name }));

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};

test.describe(
  "The Project chat's composer",
  { tag: ["@flow:session-chips", "@flow:session-picker"] },
  () => {
    test("shows the goal chip and the model, and changes the manager's model in place", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const guards = watchPage(page);
      // The Sessions each `session.settings.set` the page sent named.
      const settings: unknown[] = [];
      page.on("request", (request) => {
        const operation = requestedOperation(request);
        if (operation?.method !== "session.settings.set") return;
        settings.push(
          typeof operation.parameters === "object" &&
            operation.parameters !== null
            ? Reflect.get(operation.parameters, "sessionId")
            : undefined,
        );
      });
      await openIn(page, await ownProject());
      // Before its first message the Project has no manager Session, so no goal to set.
      await expect(chipsOf(page)).toHaveCount(0);

      const words = ownWords("Plan the release");
      await composer(page).fill(words);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(
        page.getByRole("article", { name: "Reply" }).last(),
      ).toContainText(replyTo(words), { timeout: 60_000 });
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);

      // The manager now holds the chat: its goal chip comes first, and the picker names its model.
      await expect(
        chipsOf(page).getByRole("button", { name: "Set goal" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(pickerOf(page)).toHaveAccessibleName(/Default model/u);
      await shoot(page, "project-chat-composer");

      await pickerOf(page).click();
      await modelChoice(page, LARGE).click();
      if (isMobile(page)) await page.keyboard.press("Escape");
      await expect(pickerOf(page)).toHaveAccessibleName(new RegExp(LARGE, "u"));
      await expect.poll(() => settings.length).toBe(1);
      const [sessionId] = settings;
      if (typeof sessionId !== "string")
        throw new Error("The change named no Session.");
      started.push(sessionId);
      const { session } = await client.showSession(
        { sessionId },
        { messageId: `request_web_composer_show_${sessionId}` },
      );
      expect(session.labels?.owner).toBeDefined();
      expect(session.executor?.model).toBe(LARGE);
      await expectLayoutHolds(page);
      expectQuiet(guards);
    });
  },
);
