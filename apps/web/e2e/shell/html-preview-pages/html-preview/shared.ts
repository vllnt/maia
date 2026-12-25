import { expect, type Page } from "@playwright/test";

import { speak, type SpokenMessage } from "../../../codex/faked.ts";
import { idOf } from "../../../seed/seed.ts";
import { openIn, projectUrl, seededOf, urlOf } from "../../layout/shell.ts";

/**
 * HTML an agent writes in a fenced block shows in the transcript as its
 * source, and runs once a person opens it, in a sandboxed frame with an
 * opaque origin. These tests are the escape suite of that frame: a page
 * inside it reaches nothing of the app, of the Node or of the window around
 * it, at every width, and WebRTC, which no policy rule holds, waits for the
 * person. Each test writes its transcript
 * (`speak`), since the words an agent might write are the input.
 */
export const FRAME_PATH = "/html-preview/frame.html";

export const CAP = 480;
export const FRAME = 'iframe[title="HTML preview"]';
/** The frame document keeps the page in a frame of its own. */
export const PAGE_FRAME = 'iframe[title="Page"]';

export const fenced = (html: string) => `\`\`\`html\n${html}\n\`\`\``;

export const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

export const previews = (page: Page) =>
  conversation(page).getByRole("region", { name: "HTML preview" });

/** Runs the page of the page's nth preview, as a person does: every preview starts on its source. */
export const runPreview = async (page: Page, index = 0) => {
  await previews(page)
    .nth(index)
    .getByRole("radio", { name: "Rendered" })
    .click();
};

/** Runs the pages of the page's first `count` previews, one after another. */
export const runPreviews = (page: Page, count: number) =>
  Array.from({ length: count }, (_, index) => index).reduce<Promise<void>>(
    (ready, index) => ready.then(() => runPreview(page, index)),
    Promise.resolve(),
  );

/** The page inside the frame of the page's nth preview. */
export const frameIn = (page: Page, index = 0) =>
  previews(page).nth(index).frameLocator(FRAME).frameLocator(PAGE_FRAME);

/** The frame element of the page's nth preview. */
export const boxOf = (page: Page, index = 0) =>
  previews(page).nth(index).locator(FRAME);

export const heightOf = async (page: Page, index = 0) => {
  const box = await boxOf(page, index).boundingBox();
  return box?.height;
};

/** Opens a seeded Session whose transcript is these messages. */
export const openTranscript = async (
  page: Page,
  messages: readonly SpokenMessage[],
) => {
  await speak(page, messages);
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
  );
  await expect(previews(page).first()).toBeVisible();
};

/** Opens a seeded Session whose transcript is these assistant messages. */
export const openSpoken = (page: Page, ...blocks: readonly string[]) =>
  openTranscript(page, [
    { role: "user", text: "Show me the page." },
    ...blocks.map((text) => ({ role: "assistant" as const, text })),
  ]);

/** An address at the root of the app's origin, outside the Workspace pages: the preview's tab and its frame. */
export const rootUrl = async (path: string) =>
  new URL(path, await urlOf()).href;
