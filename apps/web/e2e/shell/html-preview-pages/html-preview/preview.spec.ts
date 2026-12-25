import { expect, type Page, test } from "@playwright/test";

import { expectLayoutHolds } from "../../layout/layout.ts";
import { expectQuiet, watchPage } from "../../layout/shell.ts";
import { BUSY, COUNTER, LARGE, ORIGIN } from "../html-preview-pages.ts";

import {
  boxOf,
  CAP,
  conversation,
  fenced,
  FRAME,
  FRAME_PATH,
  frameIn,
  heightOf,
  openSpoken,
  openTranscript,
  PAGE_FRAME,
  previews,
  rootUrl,
  runPreview,
  runPreviews,
} from "./shared.ts";

/** The page inside the frame of a preview's own tab. */
const frameInTab = (tab: Page) =>
  tab.frameLocator(FRAME).frameLocator(PAGE_FRAME);

test.describe("HTML an agent writes, live in the transcript", () => {
  test(
    "an html block in a tool's output starts on its source like the agent's own, and runs once the person opens it",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openTranscript(page, [
        { role: "user", text: "Fetch the page." },
        {
          role: "tool",
          text: `fetched\n${fenced(COUNTER)}`,
          toolName: "fetch_page",
        },
        { role: "assistant", text: `It says:\n${fenced(COUNTER)}` },
      ]);

      // Both show their source, and nothing of either runs.
      await expect(
        conversation(page).getByRole("radio", { checked: true }),
      ).toHaveText(["Source", "Source"]);
      await expect(previews(page).locator("pre")).toContainText([
        '<p id="out">',
        '<p id="out">',
      ]);
      await expect(conversation(page).locator(FRAME)).toHaveCount(0);
      expect(page.frames()).toHaveLength(1);

      // The person opens the agent's: it runs, and the tool's still does not.
      await runPreview(page, 1);
      await expect(frameIn(page, 1).locator("#out")).toHaveText("ran 2");
      await expect(boxOf(page, 0)).toHaveCount(0);
      expect(page.frames()).toHaveLength(3);

      // The person opens the tool's: the same sandboxed frame.
      await runPreview(page, 0);
      await expect(frameIn(page, 0).locator("#out")).toHaveText("ran 2");
      await expect(boxOf(page, 0)).toHaveAttribute("sandbox", "allow-scripts");
      await expectLayoutHolds(page);
      expectQuiet(guards);
    },
  );

  test(
    "a script-heavy page runs in the frame alone, and leaving it stops it",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openSpoken(page, fenced(BUSY));
      await runPreview(page);
      const ticks = frameIn(page).locator("#ticks");
      await expect
        .poll(async () => Number(await ticks.textContent()))
        .toBeGreaterThan(5);
      await expect(frameIn(page).locator("#frames")).not.toHaveText("0");
      const pixel = await frameIn(page)
        .locator("canvas")
        .evaluate((canvas: HTMLCanvasElement) =>
          canvas.getContext("2d")?.getImageData(10, 10, 1, 1).data.join(","),
        );
      expect(pixel).not.toBe("0,0,0,0");

      // The app's page holds nothing of it.
      expect(
        await page.evaluate(() => ({
          canvases: document.querySelectorAll("canvas").length,
          leaked: "previewTicks" in globalThis,
        })),
      ).toEqual({ canvases: 0, leaked: false });

      // The page around it still answers, and Source ends the frame.
      const preview = previews(page).first();
      await preview.getByRole("radio", { name: "Source" }).click();
      await expect(boxOf(page)).toHaveCount(0);
      await expect.poll(() => page.frames().length).toBe(1);
      expectQuiet(guards);
    },
  );

  test(
    "a short page is as tall as it is, a tall one stops at the cap, and several megabytes stay usable",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openSpoken(
        page,
        fenced(`<p id="short" style="margin:0;height:120px">short</p>`),
        fenced(`<div style="height:5000px">tall</div><p id="foot">foot</p>`),
        fenced(LARGE),
      );
      await runPreviews(page, 3);
      await expect(frameIn(page, 0).locator("#short")).toBeVisible();
      await expect.poll(() => heightOf(page, 0)).toBe(136);
      await expect.poll(() => heightOf(page, 1)).toBe(CAP);

      // The tall page scrolls inside its frame, not the transcript.
      await boxOf(page, 1).scrollIntoViewIfNeeded();
      await frameIn(page, 1)
        .locator("#foot")
        .evaluate((foot) => {
          foot.scrollIntoView();
        });
      await expect(frameIn(page, 1).locator("#foot")).toBeInViewport();
      expect(await heightOf(page, 1)).toBe(CAP);

      // A page of megabytes: it finishes, stays capped, and the app still answers.
      await expect(frameIn(page, 2).locator("#end")).toHaveText(
        /^\d{7,} bytes$/u,
        { timeout: 45_000 },
      );
      await expect.poll(() => heightOf(page, 2)).toBe(CAP);
      const large = previews(page).nth(2);
      await large.getByRole("radio", { name: "Source" }).click();
      await expect(large.locator("pre")).toContainText("megabytes");
      await expectLayoutHolds(page);
      expectQuiet(guards);
    },
  );

  test(
    "a preview opens in a tab of its own: the app's page, the same sandbox, never a blob",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openSpoken(page, fenced(ORIGIN));
      const [tab] = await Promise.all([
        page.waitForEvent("popup"),
        previews(page)
          .first()
          .getByRole("button", { name: "Open in a new tab" })
          .click(),
      ]);
      const tabGuards = watchPage(tab);
      await expect(tab).toHaveURL(/\/html-preview$/u);
      const inTab = frameInTab(tab);
      await expect(inTab.locator("#origin")).toHaveText("null");
      await expect(inTab.locator("#storage")).toHaveText("SecurityError");
      await expect(tab.locator(FRAME)).toHaveAttribute(
        "sandbox",
        "allow-scripts",
      );
      // The tab, the frame document, and the page's frame inside it.
      expect(tab.frames().map((frame) => frame.url())).toEqual([
        tab.url(),
        await rootUrl(FRAME_PATH),
        "about:srcdoc",
      ]);

      // The tab fills its window with the frame.
      const viewport = tab.viewportSize();
      const box = await tab.locator(FRAME).boundingBox();
      expect([box?.width, box?.height]).toEqual([
        viewport?.width,
        viewport?.height,
      ]);

      // A reload asks the Session's page again and gets the same HTML.
      await tab.reload();
      await expect(frameInTab(tab).locator("#origin")).toHaveText("null");
      expectQuiet(tabGuards);

      // Three megabytes cross the same hand-off and render.
      const [big] = await Promise.all([
        page.waitForEvent("popup"),
        page.evaluate(() => {
          const html = `<p>${"megabytes ".repeat(300_000)}</p><p id="end">end</p>`;
          const opened = globalThis.open("/html-preview", "_blank");
          globalThis.addEventListener("message", (event) => {
            if (event.source !== opened) return;
            opened?.postMessage(
              { html, type: "maia.html-preview.window-html" },
              globalThis.location.origin,
            );
          });
        }),
      ]);
      await expect(frameInTab(big).locator("#end")).toHaveText("end", {
        timeout: 45_000,
      });
      expectQuiet(guards);
    },
  );

  test(
    "a preview tab nothing opened shows nothing, and takes HTML from no one",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await page.goto(await rootUrl("/html-preview"));
      await expect(page.getByRole("status")).toHaveText(
        "Nothing to preview. Open a preview from a Session.",
      );
      await page.evaluate(() => {
        globalThis.postMessage(
          { html: "<p>taken</p>", type: "maia.html-preview.window-html" },
          globalThis.location.origin,
        );
      });
      await expect(page.locator("iframe")).toHaveCount(0);
      expectQuiet(guards);
    },
  );
});
