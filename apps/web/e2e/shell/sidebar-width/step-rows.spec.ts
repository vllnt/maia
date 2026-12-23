import { expect, type Locator, type Page, test } from "@playwright/test";

import { speak, type SpokenMessage } from "../../codex/faked.ts";
import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  projectUrl,
  seededOf,
  shotOf,
  THEMES,
  watchPage,
} from "../layout/shell.ts";

/**
 * The tools a turn ran, as the transcript shows them: each call one 26 px
 * line with no box, an icon, a verb and its target; three or more calls
 * that succeeded in one turn fold into "N steps"; a failed call stays its
 * own line. Opening a line shows its output in one `<pre>`, 22 px in.
 */
const ran = (command: string, output: string): SpokenMessage => ({
  role: "tool",
  text: `${command}\n${output}`,
  toolName: "command",
  toolOutcome: "succeeded",
  turnId: "turn_steps",
});

const TRANSCRIPT: readonly SpokenMessage[] = [
  { role: "user", text: "Check the tree.", turnId: "turn_steps" },
  ran("git status", "nothing to commit"),
  ran("git log -1", "commit 1"),
  ran("ls", "README.md"),
  ran("pnpm lint", "no problems"),
  {
    role: "tool",
    text: "pnpm test\n1 failed",
    toolName: "command",
    toolOutcome: "failed",
    turnId: "turn_steps",
  },
  { role: "assistant", text: "One test fails.", turnId: "turn_steps" },
];

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/** The console warnings of the page, which `watchPage` leaves out. */
const watchWarnings = (page: Page) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  return warnings;
};

/** A step line is 26 px tall and draws no border or shadow. */
const expectQuietLine = async (row: Locator) => {
  const line = await row.locator("[data-step-line]").boundingBox();
  expect(line?.height).toBeCloseTo(26, 0);
  const style = await row.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { border: computed.borderTopWidth, shadow: computed.boxShadow };
  });
  expect(style).toEqual({ border: "0px", shadow: "none" });
};

THEMES.map((theme) => {
  test(
    `tool steps read as quiet lines and fold by turn, in the ${theme} theme`,
    { tag: "@flow:session-transcript" },
    async ({ page }) => {
      const watched = watchPage(page);
      const warnings = watchWarnings(page);
      await speak(page, TRANSCRIPT);
      await openIn(
        page,
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
        { theme },
      );
      const log = conversation(page);
      const group = log.locator("[data-step-group]");
      await expect(group).toHaveCount(1);
      const fold = group.locator("[data-step-row]").first();
      await expect(fold).toContainText("4 steps");
      await expect(fold).toContainText("Ran pnpm lint");
      const failed = log.locator(
        '[data-step-outcome="failed"] [data-step-row]',
      );
      await expect(failed).toContainText("Ran (failed)");
      await expect(failed).toContainText("pnpm test");
      await expectQuietLine(fold);
      await expectQuietLine(failed);
      await shotOf(page, "step-rows-folded", theme);

      await fold.click();
      const inner = group.locator("[data-step-outcome] [data-step-row]");
      await expect(inner).toHaveCount(4);
      await inner.first().click();
      const detail = group.locator("[data-step-detail]");
      await expect(detail).toBeVisible();
      await expect(detail).toContainText("nothing to commit");
      expect(
        await detail.evaluate(
          (element) => getComputedStyle(element).marginLeft,
        ),
      ).toBe("22px");
      await shotOf(page, "step-rows-open", theme);
      await expectLayoutHolds(page);
      expectQuiet(watched);
      expect(warnings, "console warnings").toEqual([]);
    },
  );
});
