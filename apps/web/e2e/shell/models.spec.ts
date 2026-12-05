import { expect, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_MODELS } from "../codex-driver.ts";
import { replyTo } from "../fixture.ts";
import { nodeClientOf, stopSession } from "../node.ts";

import {
  composer,
  isMobile,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
} from "./shell.ts";

const [LARGE = "", SMALL = ""] = CODEX_DRIVER_MODELS;

/** The chip that opens the picker under the composer. */
const pickerOf = (page: Page) =>
  page
    .getByRole("button", {
      name: /Change machine, executor, model or effort/u,
    })
    .first();

/** The picker's choices: a menu on a wide screen, a sheet on a phone. */
const choicesOf = (page: Page) =>
  isMobile(page)
    ? page.getByRole("dialog", { name: "What this Session runs on" })
    : page.getByRole("menu").first();

/** One choice by name: the sheet's toggle on a phone, a menu item otherwise. */
const choiceOf = (page: Page, name: RegExp | string) =>
  isMobile(page)
    ? choicesOf(page).getByRole("button", { name })
    : choicesOf(page)
        .getByRole("menuitemcheckbox", { name })
        .or(choicesOf(page).getByRole("menuitem", { name }));

/** Whether a choice shows as the one picked. */
const expectPicked = async (page: Page, name: string) => {
  await (isMobile(page)
    ? expect(choiceOf(page, name)).toHaveAttribute("aria-pressed", "true")
    : expect(choiceOf(page, name)).toBeChecked());
};

/** Closes the sheet a phone keeps open after a pick; a menu closes itself. */
const closeChoices = async (page: Page) => {
  if (isMobile(page)) await page.keyboard.press("Escape");
};

/** The Sessions this file started, stopped after each test. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** The Session id in the page's address. */
const sessionIdOf = async (page: Page) => {
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  started.push(id);
  return id;
};

/** Sends `words` and waits for the stand-in's reply, which names the model it runs. */
const sendAndHear = async (page: Page, words: string, model?: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    page.getByRole("article", { name: "Reply" }).last(),
  ).toContainText(
    `${replyTo(words)}${model === undefined ? "" : ` [model: ${model}]`}`,
    { timeout: 60_000 },
  );
};

/** The model the Node recorded for a Session, as another client reads it. */
const recordedModel = async (sessionId: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const { session } = await client.showSession(
    { sessionId },
    { messageId: `request_web_models_show_${sessionId}` },
  );
  return session.executor?.model;
};

test.describe(
  "a vendor executor's models in the picker",
  { tag: ["@flow:session-picker", "@flow:session-fork-switch"] },
  () => {
    test("a new Session lists the Codex models after Default, starts on the picked one, and a switch moves the conversation to another", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      await expectPicked(page, "Default");
      await expect(choiceOf(page, /^(?:✓)?(?:Default|gpt-)/u)).toContainText([
        "Default",
        LARGE,
        SMALL,
      ]);
      await choiceOf(page, SMALL).click();
      await closeChoices(page);
      await expect(pickerOf(page)).toHaveAccessibleName(new RegExp(SMALL, "u"));

      const first = ownWords("Hello on the small model");
      await composer(page).fill(first);
      await page.getByRole("button", { name: "Send message" }).click();
      const sessionId = await sessionIdOf(page);
      await expect(
        page.getByRole("article", { name: "Reply" }).last(),
      ).toContainText(`${replyTo(first)} [model: ${SMALL}]`, {
        timeout: 60_000,
      });
      expect(await recordedModel(sessionId)).toBe(SMALL);

      await pickerOf(page).click();
      await choiceOf(page, LARGE).click();
      const dialog = page.getByRole("dialog", { name: "Switch this Session" });
      await dialog.getByRole("button", { name: "Switch Session" }).click();
      await dialog
        .getByRole("button", { name: "Open the new Session" })
        .click();
      await expect(page).not.toHaveURL(new RegExp(sessionId, "u"));
      const successor = await sessionIdOf(page);
      await sendAndHear(page, ownWords("Hello on the large model"), LARGE);
      expect(await recordedModel(successor)).toBe(LARGE);
    });

    test("Other model takes a typed id, and a model the provider does not serve fails the turn with the model's name", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      const field = choicesOf(page).getByRole("textbox", {
        name: "Other model…",
      });
      await field.fill("two words");
      await expect(choicesOf(page).getByRole("alert")).toContainText(
        "A model id is 1 to 256",
      );
      await field.fill("unserved-model-1");
      await page.keyboard.press("Escape");
      const words = ownWords("Hello on a model nobody serves");
      await composer(page).fill(words);
      await page.getByRole("button", { name: "Send message" }).click();
      const sessionId = await sessionIdOf(page);
      await expect(
        page.getByRole("alert").filter({ hasText: "the provider" }),
      ).toContainText(
        "Failed: the provider does not serve model 'unserved-model-1'",
        { timeout: 60_000 },
      );
      expect(await recordedModel(sessionId)).toBe("unserved-model-1");
    });

    test("on a phone the sheet fits the screen, so Done is in view and closes it", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "A wide screen shows the picker as a menu.");
      // 390 px wide and short, as a phone with its browser bars showing:
      // the sheet's choices run longer than the space under its top.
      await page.setViewportSize({ height: 600, width: 390 });
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      const title = choicesOf(page).getByRole("heading", {
        name: "What this Session runs on",
      });
      const done = choicesOf(page).getByRole("button", { name: "Done" });
      await expect(title).toBeInViewport({ ratio: 1 });
      await expect(done).toBeInViewport({ ratio: 1 });
      await done.click();
      await expect(choicesOf(page)).toBeHidden();
    });
  },
);
