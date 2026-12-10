import { expect, type Page, test } from "@playwright/test";

import {
  CODEX_DRIVER_MODEL_NAMES,
  CODEX_DRIVER_MODELS,
} from "../codex-driver.ts";
import { replyTo } from "../fixture.ts";
import { nodeClientOf, stopSession } from "../node.ts";

import {
  closePicker,
  expectSelected,
  optionIn,
  pickerOf,
  pickerPanelOf,
} from "./picker.ts";
import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "./shell.ts";

const [LARGE = "", SMALL = ""] = CODEX_DRIVER_MODELS;
const [LARGE_NAME = "", SMALL_NAME = "", FIXED_NAME = ""] =
  CODEX_DRIVER_MODEL_NAMES;

const choicesOf = pickerPanelOf;
const defaultEffort: null = JSON.parse("null");

/** One model by name in the picker's model list. */
const choiceOf = (page: Page, name: RegExp | string) =>
  optionIn(page, "Model", name);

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
    test("a new Session lists the Codex models after Default, starts on the picked one, and a pick on the started Session takes its next turn to another", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      await expectSelected(page, "Model", /^Default/u);
      await expect(choiceOf(page, /^(?:Default|Stand-in)/u)).toContainText([
        "Default",
        LARGE_NAME,
        SMALL_NAME,
        FIXED_NAME,
      ]);
      await choiceOf(page, SMALL_NAME).click();
      await closePicker(page);
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${SMALL_NAME} · Low`, "u"),
      );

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
      await choiceOf(page, LARGE_NAME).click();
      await closePicker(page);
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(LARGE_NAME, "u"),
      );
      await expect(page).toHaveURL(new RegExp(sessionId, "u"));
      await sendAndHear(page, ownWords("Hello on the large model"), LARGE);
      expect(await recordedModel(sessionId)).toBe(LARGE);

      await pickerOf(page).click();
      await optionIn(page, "Effort", /^High/u).click();
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${LARGE_NAME} · High`, "u"),
      );

      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      const { session } = await client.showSession(
        { sessionId },
        { messageId: `request_web_models_current_${sessionId}` },
      );

      await expect(
        client.call(
          "session.settings.set",
          {
            commandId: `command_web_models_unlisted_${sessionId}`,
            effort: defaultEffort,
            expectedRevision: session.revision,
            model: "unlisted-model",
            sessionId,
          },
          { messageId: `request_web_models_unlisted_${sessionId}` },
        ),
      ).rejects.toThrow(/did not list the model's default effort/u);

      await pickerOf(page).click();
      const title = ownWords("Retitled while the picker is open");
      const renamed = await client.call(
        "session.rename",
        {
          commandId: `command_web_models_rename_${sessionId}`,
          expectedRevision: session.revision,
          sessionId,
          title,
        },
        { messageId: `request_web_models_rename_${sessionId}` },
      );
      await expect(page.getByRole("region", { name: title })).toBeVisible();
      await expect(choicesOf(page)).toBeVisible();
      const level = optionIn(page, "Effort", /^High/u);
      await level.scrollIntoViewIfNeeded();
      const point = await level.boundingBox();
      if (point === null) throw new Error("The effort option must be visible.");
      await page.mouse.move(
        point.x + point.width / 2,
        point.y + point.height / 2,
      );
      await page.mouse.down();
      const external = await client.call(
        "session.settings.set",
        {
          commandId: `command_web_models_refresh_${sessionId}`,
          effort: "low",
          expectedRevision: renamed.session.revision,
          model: SMALL,
          sessionId,
        },
        { messageId: `request_web_models_refresh_${sessionId}` },
      );
      try {
        await expect(choicesOf(page)).toBeHidden();
      } finally {
        await page.mouse.up();
      }
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${SMALL_NAME} · Low`, "u"),
      );
      await client.call(
        "session.settings.set",
        {
          commandId: `command_web_models_external_${sessionId}`,
          effort: "medium",
          expectedRevision: external.session.revision,
          model: LARGE,
          sessionId,
        },
        { messageId: `request_web_models_external_${sessionId}` },
      );
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${LARGE_NAME} · Medium`, "u"),
      );

      await pickerOf(page).click();
      await optionIn(page, "Effort", /^High/u).click();
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${LARGE_NAME} · High`, "u"),
      );
      await pickerOf(page).click();
      await optionIn(page, "Effort", "Use model default").click();
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${LARGE_NAME} · Medium`, "u"),
      );
      const cleared = await client.showSession(
        { sessionId },
        { messageId: `request_web_models_default_${sessionId}` },
      );
      expect(cleared.session.executor?.effort).toBeUndefined();
      await pickerOf(page).click();
      await optionIn(page, "Effort", /^High/u).click();
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${LARGE_NAME} · High`, "u"),
      );
      await pickerOf(page).click();
      await choiceOf(page, SMALL_NAME).click();
      await closePicker(page);
      await expect(pickerOf(page)).toHaveAccessibleName(
        new RegExp(`^${SMALL_NAME} · Low`, "u"),
      );
      const updated = await client.showSession(
        { sessionId },
        { messageId: `request_web_models_cleared_${sessionId}` },
      );
      expect(updated.session.executor?.effort).toBeUndefined();
      expectQuiet(watched);
    });

    test("a Session on the account's default model can clear an explicit effort", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      await choiceOf(page, /^Default/u).click();
      await optionIn(page, "Effort", /^High/u).click();
      const words = ownWords("Start on the account default");
      await sendAndHear(page, words);
      const sessionId = await sessionIdOf(page);
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      const settings = () =>
        client.showSession(
          { sessionId },
          { messageId: `request_web_models_implicit_${sessionId}` },
        );
      const before = await settings();
      expect(before.session.executor?.model).toBeUndefined();
      expect(before.session.executor?.effort).toBe("high");

      await pickerOf(page).click();
      await optionIn(page, "Effort", "Use model default").click();
      await expect(pickerOf(page)).toHaveAccessibleName(
        /^Default model · Default effort/u,
      );
      const after = await settings();
      expect(after.session.executor?.effort).toBeUndefined();
      await sendAndHear(page, ownWords("Keep the account default"));
      expectQuiet(watched);
    });

    test("Other model takes a typed id, and a model the provider does not serve fails the turn with the model's name", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      await choicesOf(page).getByText("Other model", { exact: true }).click();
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
      // Every project runs it at 390 px wide, where the picker is a sheet,
      // and short, as a phone with its browser bars showing: the sheet's
      // choices run longer than the space under its top.
      await page.setViewportSize({ height: 600, width: 390 });
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      const search = choicesOf(page).getByRole("combobox", {
        name: "Search models",
      });
      const done = choicesOf(page).getByRole("button", { name: "Done" });
      await expect(search).toBeInViewport({ ratio: 1 });
      await expect(done).toBeInViewport({ ratio: 1 });
      await done.click();
      await expect(choicesOf(page)).toBeHidden();
    });
  },
);
