import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installCockpitFixture,
  recordedCalls,
  SMALL_FIXTURE,
} from "./cockpit-fixture";

const SCREENSHOTS = "../../.artifacts/dictation-screenshots";

type DictationCall = { readonly command: string; readonly locale?: unknown };

/**
 * Plays the native recognizer behind the `dictation_*` commands on top of
 * the synthetic Node: it records each command and lets the test emit the
 * events the Rust bridge would send on the Channel. No audio exists here.
 */
const installDictationFake = (page: Page) =>
  page.addInitScript(() => {
    type Internals = {
      invoke: (command: string, parameters?: unknown) => Promise<unknown>;
      transformCallback: (callback: (message: unknown) => void) => number;
      unregisterCallback?: (id: number) => void;
    };
    const internals = Reflect.get(globalThis, "__TAURI_INTERNALS__") as
      Internals | undefined;
    if (internals === undefined) return;
    const callbacks = new Map<number, (message: unknown) => void>();
    const fake = {
      calls: [] as DictationCall[],
      channel: 0,
      emit: (message: unknown) => {
        callbacks.get(fake.channel)?.({ index: fake.index, message });
        fake.index += 1;
      },
      index: 0,
      next: 1000,
      open: false,
    };
    Reflect.set(globalThis, "__DICTATION__", fake);
    const nodeInvoke = internals.invoke;
    internals.transformCallback = (callback) => {
      fake.next += 1;
      callbacks.set(fake.next, callback);
      return fake.next;
    };
    internals.unregisterCallback = (id) => {
      callbacks.delete(id);
    };
    internals.invoke = (command, parameters) => {
      if (!command.startsWith("dictation_"))
        return nodeInvoke(command, parameters);
      const fields = (parameters ?? {}) as {
        events?: { id: number };
        locale?: unknown;
      };
      fake.calls.push({ command, locale: fields.locale });
      if (command === "dictation_start") {
        fake.channel = fields.events?.id ?? 0;
        fake.index = 0;
      }
      if (command === "dictation_start") fake.open = true;
      if (command === "dictation_cancel") fake.open = false;
      return Promise.resolve(true);
    };
  });

const work = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Work" });

const open = async (
  page: Page,
  options?: { readonly dictation?: boolean; readonly sheet?: boolean },
) => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  if (options?.dictation !== false) await installDictationFake(page);
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  await page.goto("/");
  if (options?.sheet !== true)
    await expect(
      work(page).getByRole("button", { name: /^Needs attention \d+$/u }),
    ).toBeVisible();
  return errors;
};

/**
 * Sends one native event once a session is open; `late` sends it to the
 * last channel after a cancel, as a slow native callback would.
 */
const emit = async (
  page: Page,
  event: Record<string, unknown>,
  late = false,
) => {
  if (!late)
    await page.waitForFunction(
      () =>
        (Reflect.get(globalThis, "__DICTATION__") as { open: boolean }).open,
    );
  await page.evaluate((message) => {
    (
      Reflect.get(globalThis, "__DICTATION__") as {
        emit: (event: unknown) => void;
      }
    ).emit(message);
  }, event);
};

const dictationCalls = (page: Page) =>
  page.evaluate(
    () =>
      (Reflect.get(globalThis, "__DICTATION__") as { calls: DictationCall[] })
        .calls,
  );

const nodeCalls = (page: Page) => Effect.runPromise(recordedCalls(page));

const nodeMethods = async (page: Page) => {
  const calls = await nodeCalls(page);
  return calls.map((call) => call.method);
};

const taskDock = (scope: Locator | Page) =>
  scope.getByRole("region", { name: "New Session from a task" });

const mic = (dock: Locator) =>
  dock.getByRole("button", { exact: true, name: "Dictate" });

test("@desktop the task dock dictates at the caret and sends through New Session", async ({
  page,
}) => {
  const errors = await open(page);
  const dock = taskDock(work(page));
  const field = dock.getByRole("textbox", {
    name: "Describe a task for a new Session",
  });
  const send = dock.getByRole("button", {
    name: "Start a New Session with this task",
  });
  await field.fill("Fix");
  await expect(mic(dock)).toHaveAttribute("aria-pressed", "false");
  await mic(dock).click();
  await expect(
    work(page).getByText("Listening in system language… Escape cancels."),
  ).toBeVisible();
  await expect(mic(dock)).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveAttribute("readonly", "");
  await expect(field).toBeFocused();
  await expect(send).toBeDisabled();
  await emit(page, { kind: "level", level: 0.8 });
  const ring = dock.getByTestId("dictation-level");
  await expect(ring).toBeVisible();
  // The ring hugs the 44 px microphone: 3 px outside it, grown with the level.
  const box = await ring.boundingBox();
  expect(box?.width).toBeGreaterThan(48);
  expect(box?.width).toBeLessThan(60);
  await emit(page, { kind: "partial", text: "the login" });
  await emit(page, { kind: "partial", text: "the login bug" });
  await expect(field).toHaveValue("Fix the login bug");
  const axe = await new AxeBuilder({ page })
    .include('[aria-label="New Session from a task"]')
    .analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-task-listening.png` });
  await mic(dock).click();
  await expect(work(page).getByText("Transcribing…")).toBeVisible();
  await expect(mic(dock)).toBeDisabled();
  await emit(page, { kind: "final", text: "the login bug." });
  await expect(field).toHaveValue("Fix the login bug.");
  await expect(field).not.toHaveAttribute("readonly", "");
  await expect(work(page).getByText("Transcribing…")).toHaveCount(0);
  expect(await dictationCalls(page)).toEqual([
    { command: "dictation_start", locale: "auto" },
    { command: "dictation_finish" },
  ]);
  // Dictation reached no Node; the dock's own send opens the creation sheet.
  expect(await nodeMethods(page)).not.toContain("session.create");
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-task-dictated.png` });
  await send.click();
  const sheet = page.getByRole("dialog", { name: "New Session" });
  await expect(
    sheet.getByRole("textbox", { name: "First message (optional)" }),
  ).toHaveValue("Fix the login bug.");
  expect(errors).toEqual([]);
});

test("@desktop the shortcut starts dictation, Escape cancels and keeps the draft", async ({
  page,
}) => {
  const errors = await open(page);
  const dock = taskDock(work(page));
  const field = dock.getByRole("textbox", {
    name: "Describe a task for a new Session",
  });
  await field.fill("Keep this");
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await expect(mic(dock)).toHaveAttribute("aria-pressed", "true");
  await emit(page, { kind: "partial", text: "noise" });
  await expect(field).toHaveValue("Keep this noise");
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("Keep this");
  await expect(field).not.toHaveAttribute("readonly", "");
  await expect(mic(dock)).toHaveAttribute("aria-pressed", "false");
  // A late native event after cancel changes nothing.
  await emit(page, { kind: "final", text: "late" }, true);
  await expect(field).toHaveValue("Keep this");
  const commands = await dictationCalls(page);
  expect(commands.map((call) => call.command)).toEqual([
    "dictation_start",
    "dictation_cancel",
  ]);
  // With nothing to cancel, Escape keeps its usual meaning.
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("Keep this");
  expect(errors).toEqual([]);
});

test("@desktop the language toggle picks the next session's language", async ({
  page,
}) => {
  const errors = await open(page);
  const dock = taskDock(work(page));
  await dock
    .getByRole("button", { name: "Dictation language: system language" })
    .click();
  const english = dock.getByRole("button", {
    name: "Dictation language: English",
  });
  await expect(english).toHaveText("EN");
  await english.click();
  await expect(
    dock.getByRole("button", { name: "Dictation language: French" }),
  ).toHaveText("FR");
  await mic(dock).click();
  await expect(
    work(page).getByText("Listening in French… Escape cancels."),
  ).toBeVisible();
  await expect(
    dock.getByRole("button", { name: "Dictation language: French" }),
  ).toBeDisabled();
  await expect
    .poll(() => dictationCalls(page))
    .toEqual([{ command: "dictation_start", locale: "fr-FR" }]);
  expect(errors).toEqual([]);
});

test("@desktop a denied permission is a muted status and typing goes on", async ({
  page,
}) => {
  const errors = await open(page);
  const dock = taskDock(work(page));
  const field = dock.getByRole("textbox", {
    name: "Describe a task for a new Session",
  });
  await field.fill("Draft");
  await mic(dock).click();
  await emit(page, { kind: "partial", text: "half" });
  await emit(page, { kind: "error", reason: "permission_denied" });
  const status = work(page).getByText(
    /Dictation needs Speech Recognition and Microphone access for Maia/u,
  );
  await expect(status).toBeVisible();
  await expect(field).toHaveValue("Draft");
  await expect(field).not.toHaveAttribute("readonly", "");
  await page.screenshot({
    path: `${SCREENSHOTS}/desktop-permission-denied.png`,
  });
  await field.fill("Draft typed");
  await expect(status).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop without the native recognizer the mic reports it and nothing breaks", async ({
  page,
}) => {
  // The synthetic Node refuses every command it does not know, as a host
  // without the dictation commands would.
  const errors = await open(page, { dictation: false });
  const dock = taskDock(work(page));
  await mic(dock).click();
  await expect(
    work(page).getByText(
      "On-device dictation isn’t available here. You can keep typing.",
    ),
  ).toBeVisible();
  await dock
    .getByRole("textbox", { name: "Describe a task for a new Session" })
    .fill("Typed instead");
  expect(errors).toEqual([]);
});

test("@desktop the Session composer sends dictated text only after the final transcript", async ({
  page,
}) => {
  const errors = await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Launcher" })
    .getByRole("textbox")
    .fill("session_1_0");
  await page.keyboard.press("Enter");
  const detail = page.getByRole("region", { name: "Session session_1_0" });
  await expect(detail.getByText("Seed reply 2")).toBeVisible();
  const composer = detail.getByRole("textbox", {
    name: "Message this Session",
  });
  const dock = detail.getByRole("region", { name: "Message composer" });
  await composer.click();
  await mic(dock).click();
  await expect(composer).toHaveAttribute("placeholder", "Listening…");
  await page.screenshot({
    path: `${SCREENSHOTS}/desktop-composer-listening.png`,
  });
  await emit(page, { kind: "partial", text: "Ship the" });
  await page.keyboard.press("ControlOrMeta+Enter");
  await emit(page, { kind: "ended", reason: "silence" });
  await expect(detail.getByText("Transcribing…")).toBeVisible();
  await emit(page, { kind: "final", text: "Ship the fix" });
  await expect(composer).toHaveValue("Ship the fix");
  expect(await nodeMethods(page)).not.toContain("turn.send");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(
    detail.getByText("Sent. The Node queued the turn."),
  ).toBeVisible();
  const recorded = await nodeCalls(page);
  const sends = recorded.filter((call) => call.method === "turn.send");
  expect(sends).toHaveLength(1);
  expect(JSON.stringify(sends[0]?.parameters)).toContain("Ship the fix");
  expect(errors).toEqual([]);
});

test("@desktop under reduced motion the level ring stays still", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors = await open(page);
  const dock = taskDock(work(page));
  await mic(dock).click();
  await emit(page, { kind: "level", level: 1 });
  const ring = dock.getByTestId("dictation-level");
  await expect(ring).toBeVisible();
  const still = await ring.evaluate((node) => ({
    opacity: getComputedStyle(node).opacity,
    transform: getComputedStyle(node).transform,
  }));
  expect(still.opacity).toBe("1");
  expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(still.transform);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.reload();
  await mic(taskDock(work(page))).click();
  await emit(page, { kind: "level", level: 1 });
  await expect
    .poll(() =>
      taskDock(work(page))
        .getByTestId("dictation-level")
        .evaluate((node) => getComputedStyle(node).transform),
    )
    .toMatch(/^matrix\(1\.12, 0, 0, 1\.12/u);
  expect(errors).toEqual([]);
});

test("@mobile the dock dictates by touch at a phone width", async ({
  page,
}) => {
  const errors = await open(page, { sheet: true });
  await page.getByRole("button", { exact: true, name: "Work" }).click();
  const sheet = page.getByRole("dialog", { name: "Work" });
  const dock = taskDock(sheet);
  const field = dock.getByRole("textbox", {
    name: "Describe a task for a new Session",
  });
  await mic(dock).tap();
  await expect(field).toHaveAttribute("placeholder", "Listening…");
  await emit(page, { kind: "level", level: 0.6 });
  await emit(page, { kind: "partial", text: "Review the release notes" });
  await expect(field).toHaveValue("Review the release notes");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-task-listening.png` });
  await mic(dock).tap();
  await emit(page, { kind: "final", text: "Review the release notes." });
  await expect(field).toHaveValue("Review the release notes.");
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-task-dictated.png` });
  expect(errors).toEqual([]);
});
