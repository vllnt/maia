/**
 * TEST INFRASTRUCTURE. The identical cycle of the web memory run
 * (`web.ts`): what a person does in the shell, step by step, and what the
 * run notes when the page needs a second try.
 */
import { expect as expectNow, type Page } from "@playwright/test";

import { idOf } from "../seed/seed.ts";
import { sessionWhen } from "../seed/seed-sessions.ts";
import { type Stack, workspaceUrl } from "../stack/stack.ts";

/** The host runs other work and is often loaded: a check waits up to 30 seconds. */
export const expect = expectNow.configure({ timeout: 30_000 });

/** The addresses one cycle visits. */
export type Places = {
  readonly docs: string;
  /** The Session the run started, which streams one turn each cycle. */
  readonly live: string;
  readonly main: string;
  readonly newSession: string;
  readonly review: string;
  readonly web: string;
};

/** What a cycle notes when the page needs a second try, by cycle number. */
export type Notes = {
  /** A sent message reached neither the Node nor the page, so the run sent it again. */
  readonly lost: number[];
  /** The Node refused a turn at a stale revision, so the run pressed Retry as a person does. */
  readonly retried: number[];
};

/** What a cycle runs on. */
export type CycleInput = {
  readonly notes: Notes;
  readonly page: Page;
  readonly places: Places;
  readonly stack: Stack;
};

export const placesOf = (stack: Stack): Omit<Places, "live"> => {
  const { homes, projects } = stack.seeded;
  const inWeb = (path: string) =>
    workspaceUrl(stack, homes.web, `/p/${projects.web}${path}`);
  return {
    docs: workspaceUrl(stack, homes.docs, `/p/${projects.docs}`),
    main: inWeb(`/s/${idOf(stack.seeded, "main")}`),
    newSession: inWeb("/s/new"),
    review: inWeb(`/s/${idOf(stack.seeded, "review")}`),
    web: inWeb(""),
  };
};

/** Moves inside the shell as its own links do: the History API, which Next's router follows. */
const move = async (page: Page, url: string) => {
  const { pathname, search } = new URL(url);
  await page.evaluate((href) => {
    globalThis.history.pushState(undefined, "", href);
  }, `${pathname}${search}`);
};

export const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

export const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/**
 * Types `words` and sends them. The field may render again as the Session
 * settles after a turn and drop the text, so the run types again until the
 * Send button takes it.
 */
const send = async (page: Page, words: string) => {
  const message = page
    .getByRole("combobox", { name: "Message" })
    .or(page.getByRole("textbox", { name: "Message" }));
  const button = page.getByRole("button", { name: "Send message" });
  await expect(async () => {
    await message.fill(words);
    await expect(button).toBeEnabled({ timeout: 1000 });
    await button.click({ timeout: 1000 });
  }).toPass();
};

/** The id at the end of a Session's address. */
export const sessionIdOf = (url: string): string =>
  new URL(url).pathname.split("/").at(-1) ?? "";

/** Waits until the Node holds the Session idle, so a message starts a turn and steers none. */
const whenIdle = ({ places, stack }: CycleInput, key: string) =>
  sessionWhen(
    { client: stack.node.client, id: sessionIdOf(places.live), key },
    ({ state, status }) => state === "running" && status !== "working",
  );

/** Starts the Session the run streams turns on, from the web Project's New Session page. */
export const startLiveSession = async (page: Page, newSession: string) => {
  await page.goto(newSession);
  await send(page, "Count the open pull requests for the memory run");
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 60_000 });
  await expect(
    conversation(page).getByText("Heard: Count the open pull requests"),
  ).toBeVisible({ timeout: 60_000 });
  return page.url();
};

/** Opens a Project, switches its panel's tabs, and opens and closes the launcher. */
const browseProject = async ({ page, places }: CycleInput) => {
  await move(page, places.web);
  await expect(heading(page, "Web fixture")).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Right panel tabs" });
  await tabs.getByRole("tab", { name: /Settings/u }).click();
  await tabs.getByRole("tab", { exact: true, name: "Home" }).click();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Launcher" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Launcher" })).toBeHidden();
};

/** Opens the long transcript and a second Session, then the other Project. */
const browseSessions = async ({ page, places }: CycleInput) => {
  await move(page, places.main);
  await expect(heading(page, "Web app thread")).toBeVisible();
  await expect(
    conversation(page).getByRole("article", { name: "You" }).first(),
  ).toBeVisible();
  await move(page, places.review);
  await expect(conversation(page)).toBeVisible();
  await move(page, places.docs);
  await expect(heading(page, "Docs fixture")).toBeVisible();
};

/** Sends one turn that streams for 20 seconds and waits for its reply. */
const streamTurn = async (input: CycleInput, index: number) => {
  const { notes, page, places } = input;
  const words = `Wait: memory run cycle ${String(index)}`;
  const key = `memory_${String(index)}`;
  const reply = conversation(page).getByText(`Heard: ${words}`);
  const retry = page.getByRole("button", { exact: true, name: "Retry" });
  await move(page, places.live);
  await whenIdle(input, key);
  await send(page, words);
  const answered = await reply
    .or(retry)
    .waitFor({ timeout: 45_000 })
    .then(() => true)
    .catch(() => false);
  if (!answered) {
    notes.lost.push(index);
    await whenIdle(input, `${key}_again`);
    await send(page, words);
    await expect(reply.or(retry)).toBeVisible({ timeout: 60_000 });
  }
  if (await retry.isVisible()) {
    notes.retried.push(index);
    await retry.click();
  }
  await expect(reply).toBeVisible({ timeout: 60_000 });
};

/** One identical cycle; it ends on the web Project's page. */
export const cycle = async (input: CycleInput, index: number) => {
  await browseProject(input);
  await browseSessions(input);
  await streamTurn(input, index);
  await move(input.page, input.places.web);
  await expect(heading(input.page, "Web fixture")).toBeVisible();
};
